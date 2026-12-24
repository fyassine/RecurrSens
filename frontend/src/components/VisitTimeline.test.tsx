import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { renderWithProviders } from '../test/render';
import { appData } from '../test/appData';
import { entry } from '../test/visits';
import { AppDataContext } from '../context/AppDataContext';
import { getCenters, getTimeline, releasePostOp, type UserRole } from '../api/client';
import type { Patient, Timeline } from '../types';
import VisitTimeline from './VisitTimeline';

vi.mock('../api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/client')>()),
  getCenters: vi.fn(),
  getTimeline: vi.fn(),
  releasePostOp: vi.fn(),
}));

const timeline = (
  entries: Timeline['entries'],
  to_release: Timeline['to_release'] = [],
): Timeline => ({
  today: '2026-12-24',
  center: null,
  entries,
  to_release,
});

const waiting = (n: number, pre_op_date: string | null): Timeline['to_release'][number] => ({
  patient: `p${n}`,
  patient_id: `MRI_00${n}`,
  patient_number: `00${n}`,
  pre_op_date,
});

const onChanged = vi.fn();

function Location() {
  return <p>at {useLocation().pathname}</p>;
}

function show(role: UserRole, patients: Partial<Patient>[] = []) {
  return renderWithProviders(
    <AppDataContext.Provider value={appData(role)}>
      <MemoryRouter>
        <Routes>
          <Route path="/" element={<VisitTimeline patients={patients as Patient[]} onChanged={onChanged} />} />
          <Route path="*" element={<Location />} />
        </Routes>
      </MemoryRouter>
    </AppDataContext.Provider>,
  );
}

async function choose(name: string) {
  fireEvent.click(screen.getByRole('textbox', { name: 'Zentrum für die Terminübersicht' }));
  fireEvent.click(await screen.findByRole('option', { name, hidden: true }));
}

describe('VisitTimeline', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getCenters).mockResolvedValue([
      { id: 'c1', name: 'Klinikum', code: 'MRI' },
      { id: 'c2', name: 'Praxis', code: null },
    ]);
  });

  it('loads directly for a center user and opens the patient', async () => {
    vi.mocked(getTimeline).mockResolvedValue(timeline([entry()]));
    show('CENTER_USER');
    const chip = await screen.findByRole('button', { name: /^POD 1 001, geplant, Patient MRI_001/ });
    expect(chip).toHaveTextContent('POD 1 001');
    expect(screen.getByText(/heute/)).toBeInTheDocument();
    expect(getTimeline).toHaveBeenCalledWith(undefined);
    expect(getCenters).not.toHaveBeenCalled();
    fireEvent.click(chip);
    expect(screen.getByText('at /details/p1')).toBeInTheDocument();
  });

  it('shows a super admin only a hint until a center is chosen', async () => {
    vi.mocked(getTimeline).mockResolvedValue(timeline([]));
    show('SUPER_ADMIN', [{ center: 'c1' }]);
    expect(screen.getByText(/Bitte wählen Sie ein Zentrum/)).toBeInTheDocument();
    expect(getTimeline).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(getCenters).toHaveBeenCalled());
    await choose('Klinikum');
    expect(await screen.findByText('Keine offenen Termine geplant.')).toBeInTheDocument();
    expect(getTimeline).toHaveBeenCalledWith('c1');
    expect(screen.queryByRole('option', { name: 'Ohne Zentrum', hidden: true })).not.toBeInTheDocument();
  });

  it('offers "Ohne Zentrum" only for patients without one', async () => {
    vi.mocked(getTimeline).mockResolvedValue(timeline([]));
    show('SUPER_ADMIN', [{ center: null }]);
    await vi.waitFor(() => expect(getCenters).toHaveBeenCalled());
    await choose('Ohne Zentrum');
    await screen.findByText('Keine offenen Termine geplant.');
    expect(getTimeline).toHaveBeenCalledWith('none');
  });

  it('ignores the late answer for a previously chosen center', async () => {
    let answerFirst!: (t: Timeline) => void;
    vi.mocked(getTimeline)
      .mockReturnValueOnce(new Promise((resolve) => (answerFirst = resolve)))
      .mockResolvedValueOnce(timeline([]));
    show('SUPER_ADMIN');
    await vi.waitFor(() => expect(getCenters).toHaveBeenCalled());
    await choose('Klinikum');
    await choose('Praxis');
    await screen.findByText('Keine offenen Termine geplant.');
    answerFirst(timeline([entry()]));
    await Promise.resolve();
    expect(screen.queryByRole('button', { name: /POD 1/ })).not.toBeInTheDocument();
  });

  it('lists overdue visits separately', async () => {
    vi.mocked(getTimeline).mockResolvedValue(
      timeline([entry({ planned_date: '2026-12-20', window_end: '2026-12-21', state: 'OVERDUE' })]),
    );
    show('CENTER_USER');
    expect(await screen.findByText('Überfällig (1)')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /POD 1 001 · seit 3 Tagen/ })).toBeInTheDocument();
    expect(screen.queryByTestId('timeline-buffer')).not.toBeInTheDocument();
  });

  it('lists patients to release with the age of their pre-op', async () => {
    vi.mocked(getTimeline).mockResolvedValue(
      timeline([], [waiting(1, '2026-12-21'), waiting(2, '2026-12-23'), waiting(3, '2026-12-24'), waiting(4, null)]),
    );
    show('CENTER_USER');
    expect(await screen.findByText('Freizuschalten (4)')).toBeInTheDocument();
    for (const name of ['001 · Prä-OP vor 3 Tagen', '002 · Prä-OP vor 1 Tag', '003 · Prä-OP heute', '004']) {
      expect(screen.getByRole('button', { name })).toBeInTheDocument();
    }
    // One release button per patient and no bulk action.
    expect(screen.getAllByRole('button', { name: /freischalten/i })).toHaveLength(4);
    expect(screen.queryByRole('button', { name: /alle/i })).not.toBeInTheDocument();
    expect(screen.queryByText('Keine offenen Termine geplant.')).not.toBeInTheDocument();
    expect(screen.queryByText(/heute \d/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '004' }));
    expect(screen.getByText('at /details/p4')).toBeInTheDocument();
  });

  it('releases one patient after confirmation and reports the change', async () => {
    vi.mocked(getTimeline).mockResolvedValue(timeline([], [waiting(1, null), waiting(2, null)]));
    vi.mocked(releasePostOp).mockResolvedValue(undefined as never);
    show('CENTER_USER');
    fireEvent.click(await screen.findByRole('button', { name: 'Post-OP für MRI_002 freischalten' }));
    expect(await screen.findByText('Post-OP für MRI_002 freischalten?')).toBeInTheDocument();
    expect(releasePostOp).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Freischalten' }));
    await vi.waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(releasePostOp).toHaveBeenCalledExactlyOnceWith('p2');
  });

  it('shows the server error', async () => {
    vi.mocked(getTimeline).mockRejectedValue({ response: { data: { error: 'Kein Zentrum.' } } });
    show('CENTER_USER');
    expect(await screen.findByText('Kein Zentrum.')).toBeInTheDocument();
  });
});
