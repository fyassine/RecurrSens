import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { renderWithProviders } from '../test/render';
import type { PatientDetail, RecordingSession } from '../types';
import { advancePublicPatient, getPatient, uploadAudioAsStaff } from '../api/client';
import PatientDetailsPage from './PatientDetailsPage';

vi.mock('../api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/client')>()),
  getPatient: vi.fn(),
  getExercises: vi.fn().mockResolvedValue([
    { exercise_id: 'a_n', title: 'Vokal A', description: '', example_audio_url: '' },
  ]),
  uploadAudioAsStaff: vi.fn().mockResolvedValue({}),
  advancePatient: vi.fn(),
  advancePublicPatient: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('../components/PatientHistorySidebar', () => ({ default: () => null }));

const session = (n: number) =>
  ({ id: `s${n}`, phase: 'POST_OP', session_number: n, prediction: 'TODO' }) as RecordingSession;

const patient = {
  id: 'p1',
  patient_id: '0042',
  status: 'POST_OP_STARTED',
  created_at: '2026-01-01T10:00:00Z',
  expires_at: '2026-01-08T10:00:00Z',
  last_activity: '2026-01-01T10:00:00Z',
  prediction_pre: 'TODO',
  prediction_post: 'TODO',
  audio_files_pre: [],
  audio_files_post: [],
  sessions: [session(1), session(2)],
  current_post_op_session_number: 2,
} as unknown as PatientDetail;

async function uploadInto(tab: string) {
  renderWithProviders(
    <MemoryRouter initialEntries={['/details/p1']}>
      <Routes>
        <Route path="/details/:token" element={<PatientDetailsPage />} />
      </Routes>
    </MemoryRouter>,
  );
  fireEvent.click(await screen.findByRole('tab', { name: new RegExp(tab) }));
  fireEvent.click(screen.getByRole('button', { name: 'Dateien hochladen' }));
  await screen.findByText('Auswählen');
  fireEvent.change(document.querySelector('input[type=file]')!, {
    target: { files: [new File(['x'], 'a.webm')] },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Alle Dateien hochladen' }));
  await waitFor(() => expect(getPatient).toHaveBeenCalledTimes(2));
}

describe('manual upload into a post-op visit', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getPatient).mockResolvedValue(patient);
  });

  it('completes the active visit, which starts its AI analysis', async () => {
    await uploadInto('Post-OP 2');
    expect(vi.mocked(uploadAudioAsStaff).mock.calls[0][3]).toBe('s2');
    expect(advancePublicPatient).toHaveBeenCalledWith('p1');
  });

  it('does not complete anything when an earlier visit is topped up', async () => {
    await uploadInto('Post-OP 1');
    expect(vi.mocked(uploadAudioAsStaff).mock.calls[0][3]).toBe('s1');
    expect(advancePublicPatient).not.toHaveBeenCalled();
  });
});
