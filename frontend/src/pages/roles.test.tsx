import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { renderWithProviders } from '../test/render';
import { appData } from '../test/appData';
import { AppDataContext } from '../context/AppDataContext';
import type { Patient, PatientDetail } from '../types';
import { getPatient, getPatients, uploadAudioAsStaff, type UserRole } from '../api/client';
import DashboardPage from './DashboardPage';
import PatientDetailsPage from './PatientDetailsPage';

vi.mock('../api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/client')>()),
  getPatient: vi.fn(),
  getPatients: vi.fn(),
  getExercises: vi.fn().mockResolvedValue([
    { exercise_id: 'a_n', title: 'Vokal A normal', description: '', example_audio_url: '' },
    { exercise_id: 'i_n', title: 'Vokal I normal', description: '', example_audio_url: '' },
  ]),
  uploadAudioAsStaff: vi.fn(),
  getCenters: vi.fn().mockResolvedValue([]),
  getTimeline: vi.fn().mockResolvedValue({ today: '2026-01-01', center: null, entries: [], to_release: [] }),
}));
vi.mock('../components/PatientHistorySidebar', () => ({ default: () => null }));
vi.mock('../components/AudioPlayer', () => ({ AudioPlayer: () => null }));

const patient = {
  id: 'p1',
  patient_id: '0042',
  status: 'PRE_OP_DONE',
  created_at: '2026-01-01T10:00:00Z',
  updated_at: '2026-01-01T10:00:00Z',
  last_activity: '2026-01-01T10:00:00Z',
  prediction_pre: 'TODO',
  prediction_post: 'TODO',
  current_prediction_pre: 'TODO',
  current_prediction_post: 'TODO',
  audio_files_pre: [{ id: 'f1', exercise_id: 'a_n', phase: 'PRE_OP', session: null }],
  audio_files_post: [],
  sessions: [],
} as unknown as PatientDetail;

function renderAt(path: string, role: UserRole | null) {
  return renderWithProviders(
    <AppDataContext.Provider value={appData(role)}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/" element={<DashboardPage />} />
          <Route path="/details/:token" element={<PatientDetailsPage />} />
        </Routes>
      </MemoryRouter>
    </AppDataContext.Provider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getPatient).mockResolvedValue(patient);
  vi.mocked(getPatients).mockResolvedValue([patient as Patient]);
});

describe('roles', () => {
  it('offers a center user neither delete nor edit', async () => {
    const dashboard = renderAt('/', 'CENTER_USER');
    await screen.findByText('0042');
    expect(screen.getByRole('button', { name: 'Patient anlegen' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /löschen/i })).not.toBeInTheDocument();
    dashboard.unmount();

    renderAt('/details/p1', 'CENTER_USER');
    await screen.findByRole('button', { name: 'Herunterladen' });
    expect(screen.queryByRole('button', { name: 'Bearbeiten' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Datum bearbeiten' })).toBeInTheDocument();
  });

  it('keeps both for a super admin', async () => {
    const dashboard = renderAt('/', 'SUPER_ADMIN');
    fireEvent.click(await screen.findByRole('button', { name: 'Weitere Aktionen für Patient 0042' }));
    expect(await screen.findByRole('menuitem', { name: 'Löschen', hidden: true })).toBeInTheDocument();
    dashboard.unmount();

    renderAt('/details/p1', 'SUPER_ADMIN');
    expect(await screen.findByRole('button', { name: 'Bearbeiten' })).toBeInTheDocument();
  });

  it.each(['/', '/details/p1'])('explains a missing role on %s and shows no actions', async (path) => {
    renderAt(path, null);
    expect(await screen.findByText(/keine Rolle zugewiesen/)).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });
});

describe('manual upload onto filled slots', () => {
  const openDialog = async (role: UserRole) => {
    renderAt('/details/p1', role);
    fireEvent.click(await screen.findByRole('button', { name: 'Hochladen' }));
    await screen.findAllByText(/Auswählen|Bereits vorhanden/);
  };
  const inputs = () => [...document.querySelectorAll<HTMLInputElement>('input[type=file]')];

  it('is closed to a center user', async () => {
    await openDialog('CENTER_USER');
    expect(screen.getByText('Bereits vorhanden')).toBeInTheDocument();
    expect(inputs().filter((i) => i.disabled)).toHaveLength(1);
  });

  it('asks a super admin before replacing', async () => {
    await openDialog('SUPER_ADMIN');
    expect(screen.queryByText('Bereits vorhanden')).not.toBeInTheDocument();
    for (const input of inputs()) {
      fireEvent.change(input, { target: { files: [new File(['x'], 'a.wav')] } });
    }
    fireEvent.click(screen.getByRole('button', { name: 'Alle Dateien hochladen' }));
    expect(await screen.findByText('Aufnahmen ersetzen?')).toBeInTheDocument();
    expect(uploadAudioAsStaff).not.toHaveBeenCalled();
  });

  it('reports the server text and what was already uploaded when a batch fails', async () => {
    vi.mocked(uploadAudioAsStaff)
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce({ response: { status: 409, data: { error: 'Schon belegt.' } } });
    vi.mocked(getPatient).mockResolvedValue({ ...patient, audio_files_pre: [] });
    renderAt('/details/p1', 'CENTER_USER');
    fireEvent.click(await screen.findByRole('button', { name: 'Dateien hochladen' }));
    await screen.findAllByText('Auswählen');
    for (const input of inputs()) {
      fireEvent.change(input, { target: { files: [new File(['x'], 'a.wav')] } });
    }
    fireEvent.click(screen.getByRole('button', { name: 'Alle Dateien hochladen' }));
    expect(await screen.findByText(/Schon belegt\. 1 von 2 Dateien wurden bereits/)).toBeInTheDocument();
    await waitFor(() => expect(getPatient).toHaveBeenCalledTimes(2));
  });
});

it('marks a deleted patient in the list', async () => {
  vi.mocked(getPatients).mockResolvedValue([{ ...patient, deleted_at: '2026-01-02T10:00:00Z' } as Patient]);
  renderAt('/', 'SUPER_ADMIN');
  expect(await screen.findByText('Gelöscht')).toBeInTheDocument();
});
