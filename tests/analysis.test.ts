import { describe, expect, it } from 'vitest';
import {
  analyzeAudio,
  classifyAttempt,
  ACTIVE_FRAME_RMS,
  MIN_SPEECH_SECONDS,
} from '../src/audio/analysis';

const RATE = 16_000;

/** Deterministic pseudo-random noise in [-1, 1] (LCG so tests never flake). */
function noise(seconds: number, amplitude: number, seed = 12345): Float32Array {
  const out = new Float32Array(Math.round(seconds * RATE));
  let state = seed >>> 0;
  for (let i = 0; i < out.length; i++) {
    state = (state * 1664525 + 1013904223) >>> 0;
    const unit = state / 0xffffffff; // 0..1
    out[i] = (unit * 2 - 1) * amplitude;
  }
  return out;
}

/** Speech-like: voiced bursts with natural pauses, over a quiet room tone. */
function speechLike(seconds: number, amplitude = 0.25): Float32Array {
  const out = noise(seconds, 0.002, 777);
  const burst = 0.22; // seconds
  const gap = 0.13;
  let cursor = 0.1;
  while (cursor + burst < seconds) {
    const start = Math.round(cursor * RATE);
    const end = Math.min(out.length, Math.round((cursor + burst) * RATE));
    for (let i = start; i < end; i++) {
      const t = (i - start) / RATE;
      const envelope = Math.sin((Math.PI * (i - start)) / (end - start));
      const voiced =
        Math.sin(2 * Math.PI * 180 * t) * 0.6 + Math.sin(2 * Math.PI * 620 * t) * 0.25 + Math.sin(2 * Math.PI * 1100 * t) * 0.1;
      out[i] = (out[i] ?? 0) + voiced * envelope * amplitude;
    }
    cursor += burst + gap;
  }
  return out;
}

describe('analyzeAudio', () => {
  it('returns zero metrics for an empty recording', () => {
    const metrics = analyzeAudio(new Float32Array(0), RATE);
    expect(metrics.durationSeconds).toBe(0);
    expect(metrics.peak).toBe(0);
    expect(metrics.activeRatio).toBe(0);
  });

  it('measures duration, peak and the active frame ratio of speech-like audio', () => {
    const metrics = analyzeAudio(speechLike(3), RATE);
    expect(metrics.durationSeconds).toBeCloseTo(3, 5);
    expect(metrics.peak).toBeGreaterThan(0.1);
    expect(metrics.peak).toBeLessThanOrEqual(1);
    expect(metrics.activeRatio).toBeGreaterThan(0.3);
    expect(metrics.activeRatio).toBeLessThan(0.95);
    expect(metrics.speechLevel).toBeGreaterThan(metrics.noiseFloor * 3);
  });

  it('measures clipping when samples sit at the ceiling', () => {
    const clipped = new Float32Array(RATE * 2).fill(0.995);
    const metrics = analyzeAudio(clipped, RATE);
    expect(metrics.clippingRatio).toBe(1);
  });
});

describe('classifyAttempt — the three gentle retries', () => {
  it('accepts normal speech-like audio', () => {
    expect(classifyAttempt(analyzeAudio(speechLike(3), RATE))).toBe('ok');
    expect(classifyAttempt(analyzeAudio(speechLike(2, 0.05), RATE))).toBe('ok');
  });

  it('too_short: less than one second, even if loud', () => {
    const short = speechLike(0.6);
    expect(analyzeAudio(short, RATE).durationSeconds).toBeLessThan(MIN_SPEECH_SECONDS);
    expect(classifyAttempt(analyzeAudio(short, RATE))).toBe('too_short');
    expect(classifyAttempt(analyzeAudio(new Float32Array(0), RATE))).toBe('too_short');
    // A short click of silence is still "too short" first.
    expect(classifyAttempt(analyzeAudio(new Float32Array(RATE / 4), RATE))).toBe('too_short');
  });

  it('silent: digital silence or a very quiet room with no voice', () => {
    const zeros = new Float32Array(RATE * 3);
    expect(classifyAttempt(analyzeAudio(zeros, RATE))).toBe('silent');

    const roomTone = noise(3, 0.004, 42); // peaks around 0.004, well below SILENCE_PEAK
    const metrics = analyzeAudio(roomTone, RATE);
    expect(metrics.peak).toBeLessThan(0.012);
    expect(classifyAttempt(metrics)).toBe('silent');

    // Active ratio collapses even if one tiny click pushed the peak up.
    const tinyClick = new Float32Array(RATE * 3);
    tinyClick[100] = 0.2;
    expect(classifyAttempt(analyzeAudio(tinyClick, RATE))).toBe('silent');
  });

  it('unclear: steady loud background noise with no speech shape', () => {
    const loudNoise = noise(3, 0.4, 99);
    const metrics = analyzeAudio(loudNoise, RATE);
    expect(metrics.noiseFloor).toBeGreaterThanOrEqual(0.03);
    expect(metrics.activeRatio).toBeGreaterThanOrEqual(0.9);
    expect(classifyAttempt(metrics)).toBe('unclear');
  });

  it('unclear: heavily distorted / clipped audio', () => {
    const clipped = new Float32Array(RATE * 2).fill(0.995);
    expect(classifyAttempt(analyzeAudio(clipped, RATE))).toBe('unclear');
  });

  it('lets borderline audio through to the coach instead of blocking it', () => {
    // Quiet room hum at 0.01 with speech on top is fine; even quiet steady sound
    // below the noise floor threshold is sent on to Gemini rather than refused.
    const quietHum = noise(3, 0.015, 5);
    const metrics = analyzeAudio(quietHum, RATE);
    expect(metrics.noiseFloor).toBeLessThan(0.03);
    expect(classifyAttempt(metrics)).toBe('ok');

    // Speech over a louder room still has dynamic range, so it is not "unclear".
    const noisyRoom = noise(3, 0.06, 7);
    const speech = speechLike(3, 0.35);
    for (let i = 0; i < noisyRoom.length; i++) noisyRoom[i] = (noisyRoom[i] ?? 0) + (speech[i] ?? 0);
    const mixed = analyzeAudio(noisyRoom, RATE);
    expect(mixed.speechLevel).toBeGreaterThan(mixed.noiseFloor * 1.8);
    expect(classifyAttempt(mixed)).toBe('ok');
    expect(ACTIVE_FRAME_RMS).toBeGreaterThan(0);
  });
});
