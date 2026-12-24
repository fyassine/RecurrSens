import { describe, it, expect } from 'vitest';
import { displayHeight, nextEnvelope, waveformScale } from './waveform';

const drawnPeak = (peak: number) => {
  const frame = Float32Array.of(0, peak, -peak / 2);
  return Math.abs(frame[1]) * waveformScale(nextEnvelope(0, frame));
};

describe('waveform display', () => {
  it('makes normal speech clearly visible', () => {
    expect(drawnPeak(0.05)).toBeGreaterThanOrEqual(0.4);
    expect(drawnPeak(0.1)).toBeGreaterThanOrEqual(0.5);
  });

  it('keeps background noise nearly flat', () => {
    expect(drawnPeak(0.003)).toBeLessThan(0.12);
  });

  it('never exceeds the drawable area', () => {
    for (const peak of [0.5, 1, 1.5]) expect(drawnPeak(peak)).toBeLessThanOrEqual(1 + 1e-6);
  });

  it('draws louder signals higher', () => {
    const heights = [0.001, 0.01, 0.05, 0.1, 0.3, 0.6, 1].map(displayHeight);
    heights.slice(1).forEach((h, i) => expect(h).toBeGreaterThan(heights[i]));
  });

  it('stays finite for digital silence', () => {
    expect(nextEnvelope(0, new Float32Array(8))).toBe(0);
    expect(waveformScale(0)).toBe(0);
  });

  it('follows a louder frame at once and releases slowly', () => {
    expect(nextEnvelope(0.1, Float32Array.of(-0.5))).toBe(0.5);
    expect(nextEnvelope(0.5, Float32Array.of(0.1))).toBeCloseTo(0.45);
  });
});
