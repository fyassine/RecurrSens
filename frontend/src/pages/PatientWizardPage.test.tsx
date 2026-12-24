import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { renderWithProviders } from '../test/render';
import { installFakeMedia } from '../test/fakeMedia';
import type { PatientPublic, PublicVisit } from '../types';
import { advancePublicPatient, getPublicPatient, submitFeedback } from '../api/client';
import PatientWizardPage from './PatientWizardPage';

vi.mock('../api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/client')>()),
  getPublicPatient: vi.fn(),
  advancePublicPatient: vi.fn(),
  submitFeedback: vi.fn().mockResolvedValue(undefined),
  getExercises: vi.fn().mockResolvedValue([
    { exercise_id: 'a_n', title: 'Vokal A', description: '', example_audio_url: '' },
  ]),
}));

const visit = (extra: Partial<PublicVisit> = {}): PublicVisit => ({
  id: 'v1',
  label: 'POD 1',
  phase: 'POST_OP',
  visit_type: 'POD_1',
  state: 'OPEN',
  started: false,
  planned_date: '2026-12-25',
  window_start: '2026-12-25',
  window_end: '2026-12-26',
  ...extra,
});

const patient = (extra: Partial<PatientPublic> = {}): PatientPublic => ({
  status: 'PRE_OP_DONE',
  patient_id: '0042',
  completed_exercise_ids: [],
  skipped_exercise_ids: [],
  visit: visit(),
  waiting_for_surgery: false,
  feedback_due: false,
  created_at: '2026-01-01T10:00:00Z',
  ...extra,
});

const show = () =>
  renderWithProviders(
    <MemoryRouter initialEntries={['/p/t']}>
      <Routes>
        <Route path="/p/:token" element={<PatientWizardPage />} />
      </Routes>
    </MemoryRouter>,
  );

const conflict = { response: { status: 409, data: { error: 'Bitte laden.', code: 'incomplete' } } };

describe('PatientWizardPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    installFakeMedia();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('shows the landing screen to a new patient without a visit', async () => {
    vi.mocked(getPublicPatient).mockResolvedValue(patient({ status: 'NEW', visit: null }));
    show();
    expect(await screen.findByText(/Willkommen/)).toBeInTheDocument();
  });

  it('records a running pre-op visit under its label', async () => {
    vi.mocked(getPublicPatient).mockResolvedValue(
      patient({ status: 'CONSENT_GIVEN', visit: visit({ label: 'Prä-OP', phase: 'PRE_OP' }) }),
    );
    show();
    expect(await screen.findByRole('heading', { name: 'Prä-OP' })).toBeInTheDocument();
    expect(screen.getByText('Übung 1 von 1')).toBeInTheDocument();
  });

  it.each(['OPEN', 'LATE'] as const)('starts an %s visit by button', async (state) => {
    vi.mocked(getPublicPatient).mockResolvedValue(patient({ visit: visit({ state }) }));
    vi.mocked(advancePublicPatient).mockResolvedValue(
      patient({ status: 'POST_OP_STARTED', visit: visit({ state, started: true }) }),
    );
    show();
    const start = await screen.findByRole('button', { name: 'Aufnahme starten' });
    expect(screen.queryByText(/trotzdem noch machen/) !== null).toBe(state === 'LATE');
    expect(screen.queryByText(/Feedback/)).not.toBeInTheDocument();
    fireEvent.click(start);
    expect(await screen.findByText('Übung 1 von 1')).toBeInTheDocument();
  });

  it('says when a visit that is too early opens', async () => {
    vi.mocked(getPublicPatient).mockResolvedValue(patient({ visit: visit({ state: 'TOO_EARLY' }) }));
    show();
    expect(
      await screen.findByText('Ihre nächste Aufnahme (POD 1) ist ab Freitag, 25.12.2026 möglich'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('waits for the operation until staff release the next recording', async () => {
    vi.mocked(getPublicPatient).mockResolvedValue(
      patient({ visit: null, waiting_for_surgery: true }),
    );
    show();
    expect(
      await screen.findByText('Ihre nächste Aufnahme folgt nach der Operation'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('reloads a tab that becomes visible again', async () => {
    vi.mocked(getPublicPatient)
      .mockResolvedValueOnce(patient({ visit: visit({ state: 'TOO_EARLY' }) }))
      .mockResolvedValue(patient());
    show();
    await screen.findByText(/ist ab/);
    fireEvent(document, new Event('visibilitychange'));
    expect(await screen.findByRole('button', { name: 'Aufnahme starten' })).toBeInTheDocument();
  });

  it('thanks when nothing is planned', async () => {
    vi.mocked(getPublicPatient).mockResolvedValue(patient({ visit: null }));
    show();
    expect(await screen.findByText(/Zurzeit ist keine Aufnahme geplant/)).toBeInTheDocument();
    expect(screen.queryByText(/Feedback/)).not.toBeInTheDocument();
  });

  it('asks for feedback first when it is due, only once', async () => {
    vi.mocked(getPublicPatient).mockResolvedValue(patient({ visit: null, feedback_due: true }));
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Überspringen' }));
    expect(submitFeedback).toHaveBeenCalledWith('t', { phase: 'POST_OP', skipped: true });
    expect(
      await screen.findByText(/Zurzeit ist keine Aufnahme geplant/, {}, { timeout: 3000 }),
    ).toBeInTheDocument();
  });

  it('reloads after a 409 instead of stopping', async () => {
    vi.mocked(getPublicPatient)
      .mockResolvedValueOnce(patient())
      .mockResolvedValue(patient({ visit: visit({ state: 'TOO_EARLY' }) }));
    vi.mocked(advancePublicPatient).mockRejectedValue(conflict);
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Aufnahme starten' }));
    expect(await screen.findByText(/ist ab/)).toBeInTheDocument();
    expect(screen.getByText('Bitte laden.')).toBeInTheDocument();
  });

  it('lets the patient retry completing, then shows when the next visit opens', async () => {
    vi.mocked(getPublicPatient).mockResolvedValue(
      patient({
        status: 'POST_OP_STARTED',
        visit: visit({ started: true }),
        completed_exercise_ids: ['a_n'],
      }),
    );
    vi.mocked(advancePublicPatient)
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue(
        patient({
          status: 'POST_OP_DONE',
          visit: visit({ label: 'POD 2', state: 'TOO_EARLY' }),
        }),
      );
    show();
    const finish = await screen.findByRole('button', { name: 'Aufnahme abschließen' });
    fireEvent.click(finish);
    expect(await screen.findByText(/konnte nicht abgeschlossen werden/)).toBeInTheDocument();
    await waitFor(() => expect(finish).toBeEnabled());
    fireEvent.click(finish);
    expect(await screen.findByText(/nächste Aufnahme \(POD 2\)/)).toBeInTheDocument();
    expect(screen.getByText(/Ihre Aufnahme wurde gespeichert/)).toBeInTheDocument();
  });
});
