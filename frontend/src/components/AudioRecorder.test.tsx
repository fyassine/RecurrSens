import { describe, it, expect, vi, afterEach } from 'vitest';
import { act, fireEvent, screen } from '@testing-library/react';
import { renderWithProviders } from '../test/render';
import { installFakeMedia } from '../test/fakeMedia';
import AudioRecorder from './AudioRecorder';

vi.mock('./AudioVisualizer', () => ({ default: () => null }));
vi.mock('../utils', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../utils')>()),
  getAudioDuration: vi.fn().mockResolvedValue(2.5),
}));

// Advancing inside act lets the async getUserMedia and the timers settle.
const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

async function press() {
  const button = screen.getByRole('button');
  fireEvent.pointerDown(button, { pointerId: 1 });
  await advance(0);
  return button;
}

describe('AudioRecorder', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it.each([
    ['its own stream', false],
    ['an external stream', true],
  ])('passes the microphone details with the recording, using %s', async (_, external) => {
    vi.useFakeTimers();
    const { stream, track, getUserMedia } = installFakeMedia();
    const onComplete = vi.fn();
    renderWithProviders(
      <AudioRecorder
        minSeconds={2}
        micStream={external ? stream : null}
        onRecordingComplete={onComplete}
      />,
    );

    const button = await press();
    fireEvent.pointerUp(button, { pointerId: 1 });
    await advance(0);

    expect(onComplete).toHaveBeenCalledTimes(1);
    const [blob, deviceInfo] = onComplete.mock.calls[0];
    expect(deviceInfo.microphone).toMatchObject({ label: 'Testmikrofon', sample_rate: 48000 });
    expect(deviceInfo.audio_format.mime_type).toBe(blob.type);
    expect(blob.type).toBe('audio/mp4');
    expect(getUserMedia).toHaveBeenCalledTimes(external ? 0 : 1);
    expect(track.stop).toHaveBeenCalledTimes(external ? 0 : 1);
  });

  it('counts down and then says the recording is long enough', async () => {
    vi.useFakeTimers();
    installFakeMedia();
    renderWithProviders(<AudioRecorder minSeconds={2} onRecordingComplete={vi.fn()} />);

    await press();
    expect(screen.getByText('Noch 2 Sekunden')).toBeInTheDocument();

    await advance(1400);
    expect(screen.getByText('Noch 1 Sekunde')).toBeInTheDocument();

    await advance(1000);
    expect(screen.getByText('Lang genug – Sie können loslassen')).toBeInTheDocument();
    expect(screen.getByText(/Aufnahme läuft…/)).toBeInTheDocument();
  });
});
