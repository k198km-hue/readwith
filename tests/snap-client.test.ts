import { describe, expect, it } from 'vitest';
import { SNAP_MAX_EDGE } from '../shared/types';
import { fitWithin, SNAP_ALLOWED_TYPES, SNAP_MAX_BYTES, SNAP_MAX_SOURCE_BYTES } from '../src/snap';

describe('snap photo resize (fitWithin)', () => {
  it('scales the longest edge down to 1024 px', () => {
    expect(fitWithin(4000, 3000)).toEqual({ width: 1024, height: 768 });
    expect(fitWithin(3000, 4000)).toEqual({ width: 768, height: 1024 });
    expect(fitWithin(2048, 2048)).toEqual({ width: 1024, height: 1024 });
    expect(fitWithin(1000, 1350)).toEqual({ width: 759, height: 1024 });
  });

  it('never enlarges a photo that is already small', () => {
    expect(fitWithin(640, 480)).toEqual({ width: 640, height: 480 });
    expect(fitWithin(120, 90)).toEqual({ width: 120, height: 90 });
    expect(fitWithin(1024, 600)).toEqual({ width: 1024, height: 600 });
  });

  it('keeps at least one pixel on very thin photos', () => {
    expect(fitWithin(4000, 1)).toEqual({ width: 1024, height: 1 });
    expect(fitWithin(1, 4000)).toEqual({ width: 1, height: 1024 });
  });

  it('respects a custom edge limit', () => {
    expect(fitWithin(1000, 500, 500)).toEqual({ width: 500, height: 250 });
    expect(fitWithin(1000, 500, SNAP_MAX_EDGE)).toEqual({ width: 1000, height: 500 });
  });

  it('returns 0×0 for missing or invalid dimensions', () => {
    expect(fitWithin(0, 0)).toEqual({ width: 0, height: 0 });
    expect(fitWithin(-10, 20)).toEqual({ width: 0, height: 0 });
    expect(fitWithin(Number.NaN, 100)).toEqual({ width: 0, height: 0 });
    expect(fitWithin(Number.POSITIVE_INFINITY, 100)).toEqual({ width: 0, height: 0 });
  });

  it('pins the limits promised by the endpoint', () => {
    expect(SNAP_ALLOWED_TYPES).toEqual(['image/jpeg', 'image/png', 'image/webp']);
    expect(SNAP_MAX_BYTES).toBe(1_500_000);
    expect(SNAP_MAX_SOURCE_BYTES).toBe(20_000_000);
    expect(SNAP_MAX_EDGE).toBe(1024);
  });
});
