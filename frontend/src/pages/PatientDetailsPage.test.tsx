import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { renderWithProviders } from '../test/render';
import { visit } from '../test/visits';
import type { AudioFile, PatientDetail } from '../types';
import {
  completeSession,
  createSession,
  getPatient,
  reassignAudioFile,
  uploadAudioAsStaff,
} from '../api/client';
import PatientDetailsPage from './PatientDetailsPage';

vi.mock('../api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/client')>()),
  getPatient: vi.fn(),
  getExercises: vi.fn().mockResolvedValue([
    { exercise_id: 'a_n', title: 'Vokal A', description: '', example_audio_url: '' },
    { exercise_id: 'i_n', title: 'Vokal I', description: '', example_audio_url: '' },
  ]),
  uploadAudioAsStaff: vi.fn().mockResolvedValue(undefined),
  completeSession: vi.fn(),
  createSession: vi.fn(),
  reassignAudioFile: vi.fn(),
}));
vi.mock('../components/PatientHistorySidebar', () => ({ default: () => null }));
vi.mock('../components/AudioPlayer', () => ({ AudioPlayer: () => null }));

const file = (id: string, exercise: string, session: string | null) =>
  ({ id, exercise_id: exercise, phase: 'POST_OP', session }) as AudioFile;

function patientWith(post: AudioFile[], extra: Partial<PatientDetail> = {}) {
  return {
    id: 'p1',
    patient_id: '0042',
    status: 'PRE_OP_DONE',
    created_at: '2026-01-01T10:00:00Z',
    last_activity: '2026-01-01T10:00:00Z',
    post_op_date: null,
    current_visit: null,
    prediction_pre: 'TODO',
    prediction_post: 'TODO',
    audio_files: post,
    audio_files_pre: [],
    audio_files_post: post,
    sessions: [visit({ id: 's1', label: 'POD 1' })],
    ...extra,
  } as unknown as PatientDetail;
}

async function show(tab: string) {
  renderWithProviders(
    <MemoryRouter initialEntries={['/details/p1']}>
      <Routes>
        <Route path="/details/:token" element={<PatientDetailsPage />} />
      </Routes>
    </MemoryRouter>,
  );
  fireEvent.click(await screen.findByRole('tab', { name: new RegExp(tab) }));
}

async function upload(count: number) {
  fireEvent.click(screen.getByRole('button', { name: /^(Dateien hochladen|Hochladen)$/ }));
  await screen.findAllByText('Auswählen');
  const inputs = [...document.querySelectorAll('input[type=file]')].slice(-count);
  for (const input of inputs) {
    fireEvent.change(input, { target: { files: [new File(['x'], 'a.webm')] } });
  }
  fireEvent.click(screen.getByRole('button', { name: 'Alle Dateien hochladen' }));
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('manual upload into a visit', () => {
  it('completes the visit once all exercises are there', async () => {
    vi.mocked(getPatient)
      .mockResolvedValueOnce(patientWith([]))
      .mockResolvedValue(patientWith([file('f1', 'a_n', 's1'), file('f2', 'i_n', 's1')]));
    await show('POD 1');
    await upload(2);
    await waitFor(() => expect(completeSession).toHaveBeenCalledWith('p1', 's1'));
    expect(vi.mocked(uploadAudioAsStaff).mock.calls.map((c) => c[3])).toEqual(['s1', 's1']);
  });

  it('leaves an incomplete visit open and says so', async () => {
    vi.mocked(getPatient)
      .mockResolvedValueOnce(patientWith([]))
      .mockResolvedValue(patientWith([file('f1', 'a_n', 's1')]));
    await show('POD 1');
    await upload(1);
    expect(await screen.findByText(/Der Besuch bleibt offen/)).toBeInTheDocument();
    expect(completeSession).not.toHaveBeenCalled();
  });

  it('does not complete a visit that is already closed', async () => {
    const closed = { sessions: [visit({ state: 'COMPLETED' })] };
    vi.mocked(getPatient).mockResolvedValue(
      patientWith([file('f1', 'a_n', 's1'), file('f2', 'i_n', 's1')], closed),
    );
    await show('POD 1');
    fireEvent.click(screen.getByRole('button', { name: 'Hochladen' }));
    await screen.findAllByText('Bereits vorhanden');
    expect(completeSession).not.toHaveBeenCalled();
  });
});

describe('visit sections', () => {
  it('keeps session-less recordings in a "Post-OP" section without upload', async () => {
    vi.mocked(getPatient).mockResolvedValue(patientWith([file('f1', 'a_n', null)], { sessions: [] }));
    await show('Post-OP');
    expect(screen.getByRole('heading', { name: 'Post-OP Aufnahmen' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /hochladen/i })).not.toBeInTheDocument();
  });

  it('puts them into the first legacy visit and uses the server labels', async () => {
    vi.mocked(getPatient).mockResolvedValue(
      patientWith([file('f1', 'a_n', null)], {
        sessions: [
          visit({ id: 's1', visit_type: 'LEGACY', label: 'Post-OP 1', state: 'COMPLETED' }),
          visit({ id: 's2', visit_type: 'FURTHER', label: 'Weitere Aufnahme 1', session_number: 2 }),
        ],
      }),
    );
    await show('Post-OP 1');
    expect(screen.getByRole('tab', { name: 'Post-OP 11' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Weitere Aufnahme 10' })).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: 'Post-OP1' })).not.toBeInTheDocument();
  });
});

it('completes a visit created while reassigning only after all files moved', async () => {
  const further = visit({ id: 's2', visit_type: 'FURTHER', label: 'Weitere Aufnahme 1' });
  vi.mocked(getPatient).mockResolvedValue(
    patientWith([file('f1', 'a_n', 's1'), file('f2', 'i_n', 's1')]),
  );
  vi.mocked(createSession).mockResolvedValue(further);
  vi.mocked(reassignAudioFile)
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(new Error('x'))
    .mockResolvedValue(undefined);
  await show('POD 1');
  fireEvent.click(screen.getByRole('button', { name: 'Alle auswählen' }));
  fireEvent.click(screen.getByRole('button', { name: /Zuordnung ändern/ }));
  // From a post-op section the dialog starts on the other phase.
  fireEvent.click(await screen.findByRole('textbox', { name: 'Phase' }));
  fireEvent.click(await screen.findByRole('option', { name: 'Post-OP', hidden: true }));
  fireEvent.click(screen.getByRole('textbox', { name: 'Sitzung' }));
  fireEvent.click(
    await screen.findByRole('option', { name: '+ Neue Post-OP Sitzung anlegen', hidden: true }),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Speichern' }));
  expect(await screen.findByText(/1 von 2 übernommen/)).toBeInTheDocument();
  expect(completeSession).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole('button', { name: 'Speichern' }));
  await waitFor(() => expect(completeSession).toHaveBeenCalledWith('p1', 's2'));
  expect(createSession).toHaveBeenCalledTimes(1);
  expect(createSession).toHaveBeenCalledWith('p1', expect.objectContaining({ visit_type: 'FURTHER' }));
});
