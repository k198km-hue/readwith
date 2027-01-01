/**
 * Gentle, local quality checks on a finished recording, before anything is
 * sent to the coach. They only catch recordings that clearly cannot be read:
 *  - too_short: the button was tapped by accident;
 *  - silent: no voice reached the microphone;
 *  - unclear: steady loud noise or heavy distortion drowned the voice out.
 *
 * The thresholds are deliberately forgiving: anything that might be a real
 * voice is sent to Gemini, and the server's own answer decides the rest.
 */
export type AttemptFailure = 'silent' | 'too_short' | 'unclear';
export type AttemptVerdict = 'ok' | AttemptFailure;

export interface AudioMetrics {
  durationSeconds: number;
  peak: number;
  rms: number;
  /** 10th percentile of 20 ms frame RMS — roughly the room's background level. */
  noiseFloor: number;
  /** 90th percentile of 20 ms frame RMS — roughly the loudest speech. */
  speechLevel: number;
  /** Share of 20 ms frames at or above ACTIVE_FRAME_RMS. */
  activeRatio: number;
  /** Share of samples sitting at the clipping ceiling. */
  clippingRatio: number;
}

export const MIN_SPEECH_SECONDS = 1.0;
export const SILENCE_PEAK = 0.012;
export const ACTIVE_FRAME_RMS = 0.008;
export const MIN_ACTIVE_RATIO = 0.02;
/** Steady background louder than this, with almost no rise and fall, is noise. */
export const NOISE_FLOOR_LEVEL = 0.03;
export const NOISE_DYNAMIC_RANGE = 1.8;
export const NOISE_ACTIVE_RATIO = 0.9;
export const CLIPPING_RATIO = 0.2;
export const CLIP_LEVEL = 0.985;

const EMPTY_METRICS: AudioMetrics = {
  durationSeconds: 0,
  peak: 0,
  rms: 0,
  noiseFloor: 0,
  speechLevel: 0,
  activeRatio: 0,
  clippingRatio: 0,
};

function percentileFromSorted(sorted: Float32Array, fraction: number): number {
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.round((sorted.length - 1) * fraction)));
  return sorted[index] ?? 0;
}

/** Compute simple level statistics over mono float samples. */
export function analyzeAudio(samples: Float32Array, sampleRate = 16_000): AudioMetrics {
  const length = samples.length;
  if (length === 0) return { ...EMPTY_METRICS };
  const durationSeconds = sampleRate > 0 ? length / sampleRate : 0;

  let peak = 0;
  let sumSquares = 0;
  let clipped = 0;
  for (let i = 0; i < length; i++) {
    const value = samples[i] ?? 0;
    const magnitude = Math.abs(value);
    if (magnitude > peak) peak = magnitude;
    sumSquares += value * value;
    if (magnitude >= CLIP_LEVEL) clipped += 1;
  }

  const frameSize = Math.max(1, Math.round(sampleRate * 0.02));
  const frameCount = Math.max(1, Math.floor(length / frameSize));
  const frameRms = new Float32Array(frameCount);
  let activeFrames = 0;
  for (let f = 0; f < frameCount; f++) {
    const start = f * frameSize;
    const end = Math.min(length, start + frameSize);
    let sum = 0;
    for (let i = start; i < end; i++) {
      const value = samples[i] ?? 0;
      sum += value * value;
    }
    const rms = Math.sqrt(sum / Math.max(1, end - start));
    frameRms[f] = rms;
    if (rms >= ACTIVE_FRAME_RMS) activeFrames += 1;
  }

  const sorted = Float32Array.from(frameRms).sort();
  return {
    durationSeconds,
    peak,
    rms: Math.sqrt(sumSquares / length),
    noiseFloor: percentileFromSorted(sorted, 0.1),
    speechLevel: percentileFromSorted(sorted, 0.9),
    activeRatio: activeFrames / frameCount,
    clippingRatio: clipped / length,
  };
}

/** Decide whether a finished recording is usable, or which gentle retry it needs. */
export function classifyAttempt(metrics: AudioMetrics): AttemptVerdict {
  if (metrics.durationSeconds < MIN_SPEECH_SECONDS) return 'too_short';
  if (metrics.peak < SILENCE_PEAK || metrics.activeRatio < MIN_ACTIVE_RATIO) return 'silent';
  if (metrics.clippingRatio > CLIPPING_RATIO) return 'unclear';
  const steadyNoise =
    metrics.noiseFloor >= NOISE_FLOOR_LEVEL &&
    metrics.speechLevel < metrics.noiseFloor * NOISE_DYNAMIC_RANGE &&
    metrics.activeRatio >= NOISE_ACTIVE_RATIO;
  if (steadyNoise) return 'unclear';
  return 'ok';
}
