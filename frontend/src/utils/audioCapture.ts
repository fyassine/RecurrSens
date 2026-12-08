// Microphone capture and recording-quality messages shared by the patient
// wizard and the live demo.

// Ask the browser for the rawest signal it will give: no automatic gain
// control, no noise suppression, no echo cancellation. AGC shifts the level
// between exercises, and noise suppression can attenuate a steady sustained
// vowel as if it were background noise. These are "ideal" (not "exact")
// values, so a browser that cannot turn a stage off still returns a stream.
export const RAW_AUDIO_CONSTRAINTS: MediaTrackConstraints = {
  autoGainControl: false,
  noiseSuppression: false,
  echoCancellation: false,
  channelCount: 1,
};

export function getMicStream(): Promise<MediaStream> {
  return navigator.mediaDevices.getUserMedia({ audio: RAW_AUDIO_CONSTRAINTS });
}

// A press shorter than this that produced no audio data is reported as
// "too short" rather than as a microphone problem.
export const MIN_PRESS_SECONDS = 1;

// Stable codes for why a recording was not kept. Stored with the upload or
// skip (see RecordingAttempts) and must match RECORDING_ATTEMPT_REASONS in
// backend/patients/services.py.
export type RejectReason =
  | 'too_quiet'
  | 'too_loud'
  | 'too_noisy'
  | 'too_short'
  | 'too_short_press'
  | 'no_audio'
  | 'decode_failed'
  | 'mic_error'
  // A usable recording the patient chose to record again.
  | 'discarded';

export const RECORDING_MESSAGES = {
  tooQuiet: 'Die Aufnahme ist zu leise. Bitte sprechen Sie lauter oder näher am Mikrofon.',
  tooLoud: 'Die Aufnahme ist zu laut und übersteuert. Bitte etwas mehr Abstand zum Mikrofon.',
  tooNoisy:
    'Zu viele Hintergrundgeräusche. Bitte nehmen Sie in einer ruhigeren Umgebung auf.',
  tooShortPress:
    'Die Aufnahme ist zu kurz. Bitte halten Sie die Taste gedrückt, solange Sie sprechen.',
  noAudio:
    'Es wurde kein Ton aufgenommen. Bitte prüfen Sie das Mikrofon und versuchen Sie es erneut.',
  decodeFailed:
    'Die Aufnahme konnte nicht verarbeitet werden. Bitte nehmen Sie erneut auf. Falls das Problem bleibt, verwenden Sie einen anderen Browser.',
  tooShort: (duration: number, minSec: number) =>
    `Die Aufnahme ist zu kurz (${duration.toFixed(1)}s). Bitte mindestens ${minSec} Sekunden aufnehmen.`,
} as const;

// Quality limits. The voice is judged against the background noise of the
// same recording rather than against a fixed loudness: with automatic gain
// control off, a healthy recording on a phone mic can be 10-20 dB quieter
// than before, but what the analysis needs is voice clearly above the noise.
export const QUALITY_LIMITS = {
  // Speech below this is a dead, muted or far-away microphone.
  MIN_SPEECH_DBFS: -45,
  // Speech must stand at least this far above the background noise.
  MIN_SNR_DB: 15,
  // More than this share of samples at full scale means audible distortion.
  MAX_CLIPPED_RATIO: 0.001,
  CLIP_LEVEL: 0.99,
};

const FRAME_SECONDS = 0.03;
// The noise floor is the level of the quietest frames (the pauses).
const NOISE_PERCENTILE = 0.05;
// A frame counts as speech when it is this far above the noise floor...
const SPEECH_ABOVE_NOISE_DB = 10;
// ...or within this range of the loudest frame, whichever is higher.
const SPEECH_RANGE_BELOW_PEAK_DB = 30;
// A clip without pauses (one long held vowel) gives no separate noise
// reading; its frames sit within this range of the peak and count as speech.
const STEADY_SPEECH_BELOW_PEAK_DB = 6;
// Speech within this many dB of the noise reading means the clip had no
// real pauses, so the signal-to-noise ratio cannot be measured from it.
const UNMEASURABLE_SNR_DB = 6;
// Less speech than this is not a usable recording, however loud it is.
const MIN_SPEECH_SECONDS = 0.3;
// Digital silence is floored here so the numbers stay finite.
const SILENCE_DBFS = -100;

export interface RecordingQuality {
  speech_dbfs: number;
  noise_dbfs: number;
  // null when the clip had no pauses to measure the noise in.
  snr_db: number | null;
  speech_seconds: number;
  clipped_ratio: number;
  duration_seconds: number;
}

function toDb(meanSquare: number): number {
  return meanSquare > 0 ? Math.max(SILENCE_DBFS, 10 * Math.log10(meanSquare)) : SILENCE_DBFS;
}

const round1 = (x: number) => Math.round(x * 10) / 10;

export function analyzeRecording(samples: Float32Array, sampleRate: number): RecordingQuality {
  const frameLength = Math.max(1, Math.round(FRAME_SECONDS * sampleRate));
  const frameCount = Math.floor(samples.length / frameLength);
  const durationSeconds = samples.length / sampleRate;

  let clipped = 0;
  for (let i = 0; i < samples.length; i++) if (Math.abs(samples[i]) >= QUALITY_LIMITS.CLIP_LEVEL) clipped++;
  const clippedRatio = samples.length ? clipped / samples.length : 0;

  if (frameCount === 0) {
    return {
      speech_dbfs: SILENCE_DBFS, noise_dbfs: SILENCE_DBFS, snr_db: null,
      speech_seconds: 0, clipped_ratio: clippedRatio, duration_seconds: durationSeconds,
    };
  }

  const frameMeanSquares = new Float64Array(frameCount);
  const frameDb = new Float64Array(frameCount);
  for (let f = 0; f < frameCount; f++) {
    let sum = 0;
    for (let i = f * frameLength; i < (f + 1) * frameLength; i++) sum += samples[i] * samples[i];
    frameMeanSquares[f] = sum / frameLength;
    frameDb[f] = toDb(frameMeanSquares[f]);
  }

  const sortedDb = Float64Array.from(frameDb).sort();
  const noiseDb = sortedDb[Math.floor(NOISE_PERCENTILE * (frameCount - 1))];
  const peakDb = sortedDb[frameCount - 1];

  const gateDb = Math.min(
    Math.max(noiseDb + SPEECH_ABOVE_NOISE_DB, peakDb - SPEECH_RANGE_BELOW_PEAK_DB),
    peakDb - STEADY_SPEECH_BELOW_PEAK_DB,
  );

  let speechSum = 0;
  let speechFrames = 0;
  for (let f = 0; f < frameCount; f++) {
    if (frameDb[f] >= gateDb) {
      speechSum += frameMeanSquares[f];
      speechFrames++;
    }
  }
  const speechDb = speechFrames ? toDb(speechSum / speechFrames) : SILENCE_DBFS;
  const snr = speechDb - noiseDb;

  return {
    speech_dbfs: round1(speechDb),
    noise_dbfs: round1(noiseDb),
    snr_db: snr < UNMEASURABLE_SNR_DB ? null : round1(snr),
    speech_seconds: round1(speechFrames * (frameLength / sampleRate)),
    clipped_ratio: Math.round(clippedRatio * 1e5) / 1e5,
    duration_seconds: round1(durationSeconds),
  };
}

// Returns why the recording fails the quality checks, or null when usable.
export function qualityReason(q: RecordingQuality, minSeconds: number): RejectReason | null {
  if (q.clipped_ratio > QUALITY_LIMITS.MAX_CLIPPED_RATIO) return 'too_loud';
  if (q.speech_seconds < MIN_SPEECH_SECONDS || q.speech_dbfs < QUALITY_LIMITS.MIN_SPEECH_DBFS) {
    return 'too_quiet';
  }
  if (q.snr_db !== null && q.snr_db < QUALITY_LIMITS.MIN_SNR_DB) return 'too_noisy';
  if (q.duration_seconds < minSeconds) return 'too_short';
  return null;
}

function messageFor(reason: RejectReason, q: RecordingQuality | null, minSeconds: number): string {
  switch (reason) {
    case 'too_loud': return RECORDING_MESSAGES.tooLoud;
    case 'too_noisy': return RECORDING_MESSAGES.tooNoisy;
    case 'too_short': return RECORDING_MESSAGES.tooShort(q?.duration_seconds ?? 0, minSeconds);
    case 'too_short_press': return RECORDING_MESSAGES.tooShortPress;
    case 'no_audio': return RECORDING_MESSAGES.noAudio;
    case 'decode_failed': return RECORDING_MESSAGES.decodeFailed;
    default: return RECORDING_MESSAGES.tooQuiet;
  }
}

// Returns the message to show for a failed check, or null when usable.
export function qualityError(q: RecordingQuality, minSeconds: number): string | null {
  const reason = qualityReason(q, minSeconds);
  return reason ? messageFor(reason, q, minSeconds) : null;
}

async function decodeAudio(blob: Blob): Promise<AudioBuffer> {
  const arrayBuffer = await blob.arrayBuffer();
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const ctx = new AudioCtx();
  try {
    return await ctx.decodeAudioData(arrayBuffer);
  } finally {
    // Close even when decoding fails, so failed attempts do not leak contexts.
    void ctx.close();
  }
}

export interface RecordingCheck {
  // Message to show the user, or null when the recording is usable.
  error: string | null;
  reason: RejectReason | null;
  // Measured values; null when the file could not be read.
  quality: RecordingQuality | null;
}

// Each failure gets its own message: an unreadable file is not "too quiet".
export async function validateRecording(blob: Blob, minSeconds: number): Promise<RecordingCheck> {
  const fail = (reason: RejectReason, quality: RecordingQuality | null = null): RecordingCheck => ({
    error: messageFor(reason, quality, minSeconds),
    reason,
    quality,
  });

  if (blob.size === 0) return fail('no_audio');

  let buffer: AudioBuffer;
  try {
    buffer = await decodeAudio(blob);
  } catch (err) {
    console.warn('Recording could not be decoded', { type: blob.type, size: blob.size, err });
    return fail('decode_failed');
  }
  if (buffer.length === 0) return fail('no_audio');

  const quality = analyzeRecording(buffer.getChannelData(0), buffer.sampleRate);
  const reason = qualityReason(quality, minSeconds);
  if (!reason) return { error: null, reason: null, quality };
  console.info('Recording rejected', reason, quality);
  return fail(reason, quality);
}

// One exercise's history in the wizard, sent with its upload or skip.
export interface RejectedAttempt {
  reason: RejectReason;
  at: string;
  quality?: RecordingQuality;
}

export interface RecordingAttempts {
  // Every recording made for the exercise, including the one kept.
  attempt_count: number;
  rejected_attempts: RejectedAttempt[];
}
