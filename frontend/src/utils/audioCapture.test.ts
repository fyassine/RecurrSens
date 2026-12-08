import { describe, it, expect } from 'vitest';
import { analyzeRecording, qualityError, QUALITY_LIMITS, RECORDING_MESSAGES } from './audioCapture';

const SR = 48000;

// Deterministic pseudo-random noise, so results never flake.
function noise(seconds: number, levelDbfs: number, seed = 1): Float32Array {
  let x = seed;
  const amp = 10 ** (levelDbfs / 20) * Math.sqrt(3); // uniform RMS = amp / sqrt(3)
  return Float32Array.from({ length: Math.round(seconds * SR) }, () => {
    x = (x * 1103515245 + 12345) % 2147483648;
    return amp * (2 * (x / 2147483648) - 1);
  });
}

function tone(seconds: number, levelDbfs: number): Float32Array {
  const amp = 10 ** (levelDbfs / 20) * Math.SQRT2; // sine RMS = amp / sqrt(2)
  return Float32Array.from({ length: Math.round(seconds * SR) }, (_, i) =>
    amp * Math.sin((2 * Math.PI * 160 * i) / SR),
  );
}

function mix(a: Float32Array, b: Float32Array): Float32Array {
  return a.map((v, i) => v + (b[i] ?? 0));
}

function concat(...parts: Float32Array[]): Float32Array {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

// Nine 220 ms syllables with 250 ms pauses, as in a spoken phrase.
function phrase(levelDbfs: number, quietDbfs = -100): Float32Array {
  const parts: Float32Array[] = [noise(0.6, quietDbfs, 7)];
  for (let i = 0; i < 9; i++) parts.push(tone(0.22, levelDbfs), noise(0.25, quietDbfs, i + 2));
  parts.push(noise(0.8, quietDbfs, 99));
  return concat(...parts);
}

const vowel = (levelDbfs: number, quietDbfs = -100) =>
  concat(noise(0.3, quietDbfs, 3), tone(3, levelDbfs), noise(0.3, quietDbfs, 4));

const check = (samples: Float32Array, minSeconds = 2) =>
  qualityError(analyzeRecording(samples, SR), minSeconds);

describe('analyzeRecording', () => {
  it('measures a sustained vowel at its own level', () => {
    expect(analyzeRecording(vowel(-24, -70), SR).speech_dbfs).toBeCloseTo(-24, 0);
  });

  it('measures a phrase with pauses at the same level as a vowel of the same voice', () => {
    const v = analyzeRecording(vowel(-27, -70), SR).speech_dbfs;
    const p = analyzeRecording(phrase(-27, -70), SR).speech_dbfs;
    expect(Math.abs(v - p)).toBeLessThan(1);
  });

  it('measures the noise floor and the voice-to-noise gap', () => {
    const q = analyzeRecording(phrase(-25, -60), SR);
    expect(q.noise_dbfs).toBeCloseTo(-60, 0);
    expect(q.snr_db).toBeCloseTo(35, 0);
  });

  it('is not pulled down by loud background noise in the pauses', () => {
    // Noise suppression is off, so pauses can be fairly loud; the speech
    // gate follows the measured noise instead of a fixed floor.
    const q = analyzeRecording(phrase(-25, -48), SR);
    expect(q.speech_dbfs).toBeGreaterThan(-26.5);
  });

  it('reports the gap as unmeasurable for a held vowel with no pauses', () => {
    const q = analyzeRecording(tone(3, -25), SR);
    expect(q.snr_db).toBeNull();
    expect(q.speech_dbfs).toBeCloseTo(-25, 0);
  });

  it('counts clipped samples', () => {
    expect(analyzeRecording(tone(3, 0), SR).clipped_ratio).toBeGreaterThan(0.01);
    expect(analyzeRecording(tone(3, -12), SR).clipped_ratio).toBe(0);
  });
});

describe('qualityError', () => {
  it('accepts a soft phrase with pauses (rejected by the old whole-clip average)', () => {
    expect(check(phrase(-27, -70))).toBeNull();
  });

  it('accepts a quiet but clean recording now that gain control is off', () => {
    expect(check(phrase(-38, -75))).toBeNull();
  });

  it('accepts a held vowel without pauses', () => {
    expect(check(tone(3, -30))).toBeNull();
  });

  it('rejects a dead or far-away microphone as too quiet', () => {
    expect(check(phrase(-52, -90))).toBe(RECORDING_MESSAGES.tooQuiet);
  });

  it('rejects silence and too little speech as too quiet', () => {
    expect(check(new Float32Array(SR * 3))).toBe(RECORDING_MESSAGES.tooQuiet);
    expect(check(concat(noise(2, -90), tone(0.1, -20), noise(1, -90)))).toBe(RECORDING_MESSAGES.tooQuiet);
  });

  it('rejects voice that is not clearly above the background noise', () => {
    const noisy = mix(phrase(-30, -100), noise(phrase(-30).length / SR, -40, 5));
    const q = analyzeRecording(noisy, SR);
    expect(q.snr_db).not.toBeNull();
    expect(q.snr_db!).toBeLessThan(QUALITY_LIMITS.MIN_SNR_DB);
    expect(qualityError(q, 2)).toBe(RECORDING_MESSAGES.tooNoisy);
  });

  it('rejects a clipped recording as too loud', () => {
    expect(check(concat(noise(0.3, -70), tone(3, 0), noise(0.3, -70)))).toBe(RECORDING_MESSAGES.tooLoud);
  });

  it('rejects a recording shorter than the exercise needs', () => {
    expect(check(concat(noise(0.2, -70), tone(1, -25), noise(0.2, -70)))).toMatch(/zu kurz \(1\.4s\)/);
  });
});
