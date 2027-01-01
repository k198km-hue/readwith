import { describe, expect, it } from 'vitest';
import {
  encodeWav,
  limitSamples,
  mixToMono,
  resampleTo16k,
  uint8ToBase64,
  wavByteLength,
  MAX_CLIENT_WAV_BYTES,
  MAX_RECORD_SECONDS,
  MAX_SAMPLES,
  TARGET_SAMPLE_RATE,
  WAV_HEADER_BYTES,
  type AudioBufferLike,
} from '../src/audio/wav';

function sine(frequency: number, seconds: number, sampleRate: number, amplitude = 0.5): Float32Array {
  const out = new Float32Array(Math.round(seconds * sampleRate));
  for (let i = 0; i < out.length; i++) {
    out[i] = amplitude * Math.sin((2 * Math.PI * frequency * i) / sampleRate);
  }
  return out;
}

function ascii(view: DataView, offset: number, length: number): string {
  let text = '';
  for (let i = 0; i < length; i++) text += String.fromCharCode(view.getUint8(offset + i));
  return text;
}

function fakeBuffer(channels: Float32Array[], sampleRate: number): AudioBufferLike {
  return {
    numberOfChannels: channels.length,
    length: channels[0]?.length ?? 0,
    sampleRate,
    getChannelData: (channel: number) => channels[channel] ?? new Float32Array(0),
  };
}

describe('encodeWav — 16 kHz mono 16-bit PCM', () => {
  it('writes a valid RIFF/WAVE header with the size the Worker expects', () => {
    const samples = new Float32Array([0, 0.5, -0.5, 1, -1]);
    const wav = encodeWav(samples);
    expect(wav.byteLength).toBe(WAV_HEADER_BYTES + samples.length * 2);
    expect(wav.byteLength).toBe(wavByteLength(samples.length));
    expect(wav.byteLength).toBeLessThan(MAX_CLIENT_WAV_BYTES);
    const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
    expect(ascii(view, 0, 4)).toBe('RIFF');
    expect(view.getUint32(4, true)).toBe(36 + samples.length * 2);
    expect(ascii(view, 8, 4)).toBe('WAVE');
    expect(ascii(view, 12, 4)).toBe('fmt ');
    expect(view.getUint32(16, true)).toBe(16);
    expect(view.getUint16(20, true)).toBe(1); // PCM
    expect(view.getUint16(22, true)).toBe(1); // mono
    expect(view.getUint32(24, true)).toBe(TARGET_SAMPLE_RATE);
    expect(view.getUint32(28, true)).toBe(TARGET_SAMPLE_RATE * 2); // byte rate
    expect(view.getUint16(32, true)).toBe(2); // block align
    expect(view.getUint16(34, true)).toBe(16); // bits
    expect(ascii(view, 36, 4)).toBe('data');
    expect(view.getUint32(40, true)).toBe(samples.length * 2);
  });

  it('rounds float samples to signed 16-bit little-endian and clamps out-of-range values', () => {
    const samples = new Float32Array([0, 0.5, -0.5, 1, -1, 1.7, -2.3]);
    const wav = encodeWav(samples);
    const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
    const values = Array.from(samples, (_, i) => view.getInt16(WAV_HEADER_BYTES + i * 2, true));
    expect(values).toEqual([0, Math.round(0.5 * 0x7fff), Math.round(-0.5 * 0x8000), 0x7fff, -0x8000, 0x7fff, -0x8000]);
  });

  it('produces a 1-second 16 kHz mono WAV of 32,044 bytes', () => {
    const wav = encodeWav(new Float32Array(TARGET_SAMPLE_RATE));
    expect(wav.byteLength).toBe(44 + 32_000);
    const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
    expect(view.getUint32(40, true)).toBe(32_000);
    expect(view.getUint32(24, true)).toBe(16_000);
  });
});

describe('mixToMono', () => {
  it('averages stereo channels and copies mono input', () => {
    const left = new Float32Array([1, 0, -1, 0.5]);
    const right = new Float32Array([0, 0, 1, 0.5]);
    const mono = mixToMono(fakeBuffer([left, right], 48_000));
    expect(Array.from(mono)).toEqual([0.5, 0, 0, 0.5]);

    const original = new Float32Array([0.1, 0.2]);
    const copied = mixToMono(fakeBuffer([original], 16_000));
    expect(copied.length).toBe(2);
    expect(copied[0]).toBeCloseTo(0.1, 5);
    expect(copied[1]).toBeCloseTo(0.2, 5);
    expect(copied).not.toBe(original);
  });
});

describe('resampleTo16k', () => {
  it('downsamples 48 kHz audio to exactly one third of the samples', () => {
    const input = sine(440, 1, 48_000);
    const out = resampleTo16k(input, 48_000);
    expect(out.length).toBe(16_000);
    // Check several points against a clean 440 Hz sine at 16 kHz.
    for (const index of [10, 100, 1234, 8000, 15_000]) {
      const expected = 0.5 * Math.sin((2 * Math.PI * 440 * index) / 16_000);
      expect(Math.abs((out[index] ?? 0) - expected)).toBeLessThan(0.02);
    }
  });

  it('handles 44.1 kHz and 24 kHz inputs', () => {
    expect(resampleTo16k(new Float32Array(44_100), 44_100).length).toBe(16_000);
    expect(resampleTo16k(new Float32Array(24_000), 24_000).length).toBe(16_000);
  });

  it('keeps a 16 kHz input intact and upsamples 8 kHz inputs by linear interpolation', () => {
    const input = new Float32Array([0, 1, 0, -1]);
    const same = resampleTo16k(input, 16_000);
    expect(Array.from(same)).toEqual([0, 1, 0, -1]);
    expect(same).not.toBe(input);

    const lowRate = new Float32Array([0, 1, 0, -1]);
    const up = resampleTo16k(lowRate, 8_000);
    expect(up.length).toBe(8);
    expect(up[0]).toBeCloseTo(0, 5);
    expect(up[1]).toBeCloseTo(0.5, 5);
    expect(up[2]).toBeCloseTo(1, 5);
  });

  it('returns an empty array for empty or invalid input', () => {
    expect(resampleTo16k(new Float32Array(0), 48_000).length).toBe(0);
    expect(resampleTo16k(new Float32Array(10), 0).length).toBe(0);
  });
});

describe('limitSamples — 40 s and 1.5 MB safety limits', () => {
  it('allows exactly 40 seconds and leaves the WAV under 1.5 MB', () => {
    expect(MAX_SAMPLES).toBe(MAX_RECORD_SECONDS * TARGET_SAMPLE_RATE);
    const exactly = new Float32Array(MAX_RECORD_SECONDS * TARGET_SAMPLE_RATE);
    const kept = limitSamples(exactly);
    expect(kept.truncated).toBe(false);
    expect(kept.samples.length).toBe(640_000);
    const wav = encodeWav(kept.samples);
    expect(wav.byteLength).toBe(1_280_044);
    expect(wav.byteLength).toBeLessThanOrEqual(MAX_CLIENT_WAV_BYTES);
  });

  it('truncates anything longer than 40 seconds', () => {
    const tooLong = new Float32Array(41 * TARGET_SAMPLE_RATE);
    const kept = limitSamples(tooLong);
    expect(kept.truncated).toBe(true);
    expect(kept.samples.length).toBe(640_000);
    expect(kept.samples.length / TARGET_SAMPLE_RATE).toBe(40);
    expect(encodeWav(kept.samples).byteLength).toBeLessThanOrEqual(MAX_CLIENT_WAV_BYTES);
  });

  it('keeps the 1.5 MB byte ceiling for higher sample rates', () => {
    const kept = limitSamples(new Float32Array(22_050 * 60), 22_050);
    expect(kept.truncated).toBe(true);
    expect(44 + kept.samples.length * 2).toBeLessThanOrEqual(MAX_CLIENT_WAV_BYTES);
    expect(kept.samples.length).toBeLessThan(22_050 * 60);
  });
});

describe('uint8ToBase64', () => {
  it('matches standard base64 and survives a full 40-second WAV', () => {
    expect(uint8ToBase64(new Uint8Array([82, 73, 70, 70]))).toBe('UklGRg==');
    const wav = encodeWav(new Float32Array(TARGET_SAMPLE_RATE));
    const base64 = uint8ToBase64(wav);
    expect(base64.length).toBe(Math.ceil(wav.byteLength / 3) * 4);
    expect(base64.startsWith('UklGR')).toBe(true);
    expect(Buffer.from(base64, 'base64').byteLength).toBe(wav.byteLength);

    const max = encodeWav(new Float32Array(MAX_SAMPLES));
    const maxBase64 = uint8ToBase64(max);
    expect(maxBase64.length).toBe(Math.ceil(max.byteLength / 3) * 4);
    // Base64 grows by 4/3; the JSON body must stay under the Worker's 2.4 MB cap.
    expect(maxBase64.length).toBeLessThan(2_400_000 - 1000);
  });
});
