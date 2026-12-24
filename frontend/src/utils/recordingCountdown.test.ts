import { describe, it, expect } from 'vitest';
import { recordingCountdown } from './recordingCountdown';

describe('recordingCountdown', () => {
  it('counts down in whole seconds, never above the minimum', () => {
    expect(recordingCountdown(0, 2).label).toBe('Noch 2 Sekunden');
    expect(recordingCountdown(1.3, 2).label).toBe('Noch 1 Sekunde');
    expect(recordingCountdown(0, 6).label).toBe('Noch 6 Sekunden');
  });

  it('is long enough only after the recorder start margin', () => {
    expect(recordingCountdown(2.2, 2)).toMatchObject({ done: false, label: 'Noch 1 Sekunde' });
    expect(recordingCountdown(2.3, 2)).toMatchObject({
      done: true,
      percent: 100,
      label: 'Lang genug – Sie können loslassen',
    });
  });

  it('fills the progress bar up to 100 %', () => {
    expect(recordingCountdown(0, 2).percent).toBe(0);
    expect(recordingCountdown(1.15, 2).percent).toBeCloseTo(50);
    expect(recordingCountdown(10, 2).percent).toBe(100);
  });
});
