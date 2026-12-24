// MediaRecorder starts a little late, so the file is shorter than the wall clock.
export const RECORDER_START_MARGIN_SECONDS = 0.3;

export function recordingCountdown(elapsedSeconds: number, minSeconds: number) {
  const target = minSeconds + RECORDER_START_MARGIN_SECONDS;
  const done = elapsedSeconds >= target;
  // Rounded to milliseconds first so float error cannot add a whole second.
  const left = Math.ceil(Math.round((target - elapsedSeconds) * 1000) / 1000);
  const remaining = done ? 0 : Math.min(minSeconds, left);
  return {
    done,
    percent: Math.min(100, (elapsedSeconds / target) * 100),
    label: done
      ? 'Lang genug – Sie können loslassen'
      : `Noch ${remaining} ${remaining === 1 ? 'Sekunde' : 'Sekunden'}`,
  };
}
