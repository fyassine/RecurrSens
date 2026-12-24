// Display maths for the live waveform; the recorded audio is never touched.

// With auto gain control off, normal speech peaks at only 0.02-0.3 of full
// scale, so heights are shown on a log curve.
const LOG_GAIN = 200;
// Instant attack, gentle release: the shape does not pump between frames.
const ENVELOPE_RELEASE = 0.9;

export function nextEnvelope(envelope: number, samples: Float32Array): number {
  let peak = 0;
  for (let i = 0; i < samples.length; i++) peak = Math.max(peak, Math.abs(samples[i]));
  return Math.max(peak, envelope * ENVELOPE_RELEASE);
}

// Share of the drawable half height that a signal of this peak fills.
export function displayHeight(peak: number): number {
  return Math.min(1, Math.log1p(LOG_GAIN * peak) / Math.log1p(LOG_GAIN));
}

// One factor for the whole frame keeps the shape, and cannot clip while the
// envelope is at least the frame's peak.
export function waveformScale(envelope: number): number {
  return envelope > 0 ? displayHeight(envelope) / envelope : 0;
}
