import { describe, it, expect, vi, afterEach } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { renderWithProviders } from '../../test/render';
import { installFakeMedia } from '../../test/fakeMedia';
import RecordingScreen from './RecordingScreen';
import { uploadAudio } from '../../api/client';

vi.mock('../../api/client', () => ({
  getExercises: vi.fn().mockResolvedValue([
    { exercise_id: 'a_n', title: 'Vokal A', description: '', example_audio_url: '' },
  ]),
  uploadAudio: vi.fn().mockResolvedValue({}),
  advancePublicPatient: vi.fn().mockResolvedValue({}),
  skipExercise: vi.fn(),
}));
vi.mock('../AudioVisualizer', () => ({ default: () => null }));
vi.mock('../../utils', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../utils')>()),
  getAudioDuration: vi.fn().mockResolvedValue(2.5),
}));
vi.mock('../../utils/audioCapture', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../utils/audioCapture')>()),
  validateRecording: vi.fn().mockResolvedValue({ error: null, reason: null, quality: null }),
}));

describe('RecordingScreen', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('uploads the microphone details when no stream came from the landing screen', async () => {
    installFakeMedia();
    renderWithProviders(
      <RecordingScreen token="t" phase="PRE_OP" title="Prä-OP" micStream={null} onComplete={vi.fn()} />,
    );

    const button = (await screen.findByText('Gedrückt halten zum Aufnehmen'))
      .closest('.mantine-Card-root')!
      .querySelector('button')!;
    fireEvent.pointerDown(button, { pointerId: 1 });
    await screen.findByText(/Aufnahme läuft…/);
    fireEvent.pointerUp(button, { pointerId: 1 });
    fireEvent.click(await screen.findByRole('button', { name: 'Abschließen' }));

    await waitFor(() => expect(uploadAudio).toHaveBeenCalled());
    expect(vi.mocked(uploadAudio).mock.calls[0][4]).toMatchObject({
      microphone: { label: 'Testmikrofon', sample_rate: 48000 },
      audio_format: { mime_type: 'audio/mp4' },
    });
  });
});
