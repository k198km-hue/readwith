/**
 * Pure audio helpers for the browser recording loop.
 *
 * Everything here is deterministic and DOM-free so it can be unit-tested in
 * Node: mono mix-down, resampling to 16 kHz, safe length/size limiting, and a
 * plain 16-bit PCM WAV encoder. No audio ever leaves the device from this file.
 */
import { MAX_AUDIO_BYTES } from '../../shared/types';

export const TARGET_SAMPLE_RATE = 16_000;
export const MAX_RECORD_SECONDS = 40;
export const WAV_HEADER_BYTES = 44;
/** Same ceiling the Worker enforces on decoded audio (1.5 MB). */
export const MAX_CLIENT_WAV_BYTES = MAX_AUDIO_BYTES;

/** Seconds allowed by the 40 s product limit and by the 1.5 MB payload ceiling. */
export const MAX_SAMPLES = Math.min(
  Math.floor(MAX_RECORD_SECONDS * TARGET_SAMPLE_RATE),
  Math.floor((MAX_CLIENT_WAV_BYTES - WAV_HEADER_BYTES) / 2),
);

/** Structural view of a decoded AudioBuffer (keeps this module testable in Node). */
export interface AudioBufferLike {
  numberOfChannels: number;
  length: number;
  sampleRate: number;
  getChannelData(channel: number): Float32Array;
}

export interface LimitedSamples {
  samples: Float32Array;
  truncated: boolean;
}

/** Mix every channel down to one mono track by averaging (1 channel is copied). */
export function mixToMono(buffer: AudioBufferLike): Float32Array {
  const channels = Math.max(1, buffer.numberOfChannels);
  const length = buffer.length;
  if (channels === 1) return buffer.getChannelData(0).slice();
  const out = new Float32Array(length);
  for (let c = 0; c < channels; c++) {
    const data = buffer.getChannelData(c);
    const end = Math.min(length, data.length);
    for (let i = 0; i < end; i++) out[i] = (out[i] ?? 0) + (data[i] ?? 0);
  }
  for (let i = 0; i < length; i++) out[i] = (out[i] ?? 0) / channels;
  return out;
}

/**
 * Resample mono float samples to 16 kHz.
 *  - downsampling: box-average each output window (simple anti-aliasing);
 *  - upsampling: linear interpolation;
 *  - already 16 kHz: unchanged copy.
 */
export function resampleTo16k(input: Float32Array, inputRate: number, targetRate = TARGET_SAMPLE_RATE): Float32Array {
  if (input.length === 0 || !(inputRate > 0) || !(targetRate > 0)) return new Float32Array(0);
  if (inputRate === targetRate) return input.slice();
  const ratio = inputRate / targetRate;
  if (ratio > 1) {
    const outLength = Math.max(1, Math.floor(input.length / ratio));
    const out = new Float32Array(outLength);
    const half = ratio / 2;
    for (let i = 0; i < outLength; i++) {
      // Box-average the input window centred on output sample i (keeps phase aligned).
      const center = i * ratio;
      let start = Math.round(center - half);
      let end = Math.round(center + half);
      if (end <= start) end = start + 1;
      start = Math.max(0, start);
      end = Math.min(input.length, end);
      let sum = 0;
      const count = Math.max(1, end - start);
      for (let j = start; j < end; j++) sum += input[j] ?? 0;
      out[i] = sum / count;
    }
    return out;
  }
  const outLength = Math.max(1, Math.floor(input.length / ratio));
  const out = new Float32Array(outLength);
  for (let i = 0; i < outLength; i++) {
    const pos = i * ratio;
    const index = Math.min(input.length - 1, Math.floor(pos));
    const frac = pos - index;
    const a = input[index] ?? 0;
    const b = input[Math.min(input.length - 1, index + 1)] ?? a;
    out[i] = a + (b - a) * frac;
  }
  return out;
}

/**
 * Trim to the lower of the 40-second limit and the 1.5 MB WAV ceiling.
 * Returns the truncated flag so the caller can tell the learner if needed.
 */
export function limitSamples(samples: Float32Array, sampleRate = TARGET_SAMPLE_RATE): LimitedSamples {
  const maxSamples = Math.min(
    Math.floor(MAX_RECORD_SECONDS * sampleRate),
    Math.floor((MAX_CLIENT_WAV_BYTES - WAV_HEADER_BYTES) / 2),
  );
  if (samples.length <= maxSamples) return { samples, truncated: false };
  return { samples: samples.slice(0, maxSamples), truncated: true };
}

/** Size in bytes of the WAV file that `encodeWav` will produce for N samples. */
export function wavByteLength(sampleCount: number): number {
  return WAV_HEADER_BYTES + sampleCount * 2;
}

function writeAscii(view: DataView, offset: number, text: string): void {
  for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
}

/** Encode mono float samples [-1, 1] as a 16-bit PCM WAV file (44-byte header). */
export function encodeWav(samples: Float32Array, sampleRate = TARGET_SAMPLE_RATE): Uint8Array {
  const dataBytes = samples.length * 2;
  const buffer = new ArrayBuffer(WAV_HEADER_BYTES + dataBytes);
  const view = new DataView(buffer);
  writeAscii(view, 0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeAscii(view, 8, 'WAVE');
  writeAscii(view, 12, 'fmt ');
  view.setUint32(16, 16, true); // fmt chunk size
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // byte rate (mono, 16-bit)
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  writeAscii(view, 36, 'data');
  view.setUint32(40, dataBytes, true);
  let offset = WAV_HEADER_BYTES;
  for (let i = 0; i < samples.length; i++) {
    const raw = samples[i] ?? 0;
    const clamped = raw > 1 ? 1 : raw < -1 ? -1 : raw;
    const int = clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);
    view.setInt16(offset, int, true);
    offset += 2;
  }
  return new Uint8Array(buffer);
}

/** Base64 for a byte array; chunked so long recordings never overflow the call stack. */
export function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    const part = bytes.subarray(i, Math.min(bytes.length, i + chunk));
    binary += String.fromCharCode(...part);
  }
  return btoa(binary);
}
