import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { renderWithProviders } from '../../test/render';
import { appData } from '../../test/appData';
import { currentVisit, patient } from '../../test/patients';
import { entry } from '../../test/visits';
import { AppDataContext } from '../../context/AppDataContext';
import { getCenters, getPatients, getTimeline, releasePostOp, type UserRole } from '../../api/client';
import { addDays, todayInBerlin } from '../../lib/days';
import DashboardPage from '../../pages/DashboardPage';

vi.mock('../../api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api/client')>()),
  getPatients: vi.fn(),
  getCenters: vi.fn(),
  getTimeline: vi.fn(),
  releasePostOp: vi.fn(),
}));

const today = todayInBerlin();
const overdue = patient({
  patient_id: 'MRI_0001',
  status: 'POST_OP_STARTED',
  current_visit: currentVisit({ state: 'OVERDUE', window_end: addDays(today, -2) }),
});
const waiting = patient({ patient_id: 'MRI_0002', can_release_post_op: true, pre_op_date: '2026-01-01T10:00:00Z' });
const idle = patient({ patient_id: 'MRI_0003', status: 'NEW' });

function show(role: UserRole = 'CENTER_USER') {
  return renderWithProviders(
    <AppDataContext.Provider value={appData(role)}>
      <MemoryRouter>
        <DashboardPage />
      </MemoryRouter>
    </AppDataContext.Provider>,
  );
}

async function releaseAsksFirst() {
  fireEvent.click(await screen.findByRole('button', { name: 'Post-OP für MRI_0002 freischalten' }));
  expect(await screen.findByText('Post-OP für MRI_0002 freischalten?')).toBeInTheDocument();
  expect(releasePostOp).not.toHaveBeenCalled();
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  vi.mocked(getPatients).mockResolvedValue([overdue, waiting, idle]);
  vi.mocked(getCenters).mockResolvedValue([]);
  vi.mocked(getTimeline).mockResolvedValue({
    today,
    center: null,
    entries: [entry({ patient_id: 'MRI_0004', planned_date: today, state: 'OPEN' })],
    to_release: [{ patient: waiting.id, patient_id: 'MRI_0002', patient_number: '0002', pre_op_date: '2026-01-01' }],
  });
});

describe('dashboard week plan', () => {
  it('puts overdue first, keeps cards short and asks before a release', async () => {
    vi.mocked(getTimeline).mockResolvedValue({
      today,
      center: null,
      entries: [
        entry({ session_id: 's1', patient_id: 'MRI_0004', planned_date: today, state: 'OPEN' }),
        entry({
          session_id: 's2',
          patient: 'p2',
          patient_id: 'MRI_0005',
          planned_date: addDays(today, -3),
          state: 'OVERDUE',
        }),
      ],
      to_release: [{ patient: waiting.id, patient_id: 'MRI_0002', patient_number: '0002', pre_op_date: '2026-01-01' }],
    });
    show();
    const open = await screen.findByRole('button', { name: /^MRI_0004 öffnen, .*offen, Zeitfenster/ });
    const late = screen.getByRole('button', { name: /^MRI_0005 öffnen, .*überfällig seit 3 Tagen/ });
    expect(late.compareDocumentPosition(open) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    for (const card of screen.getAllByRole('group', { name: /^MRI_/ })) {
      expect(card).not.toHaveTextContent(/Zeitfenster|bis|–|offen|geplant|seit/);
    }
    // One link in the board, one in the table below.
    expect(screen.getAllByRole('link', { name: 'MRI_0002' })).toHaveLength(2);
    // Only the board releases.
    expect(screen.getAllByRole('button', { name: /freischalten/i })).toHaveLength(1);
    await releaseAsksFirst();
  });

  it('expands and collapses a stack', async () => {
    const ids = ['MRI_0100', 'MRI_0101', 'MRI_0102'];
    vi.mocked(getTimeline).mockResolvedValue({
      today,
      center: null,
      entries: ids.map((id) => entry({ session_id: id, patient: id, patient_id: id, planned_date: today })),
      to_release: [],
    });
    show();
    const more = await screen.findByRole('button', { name: /^\+1 weitere/ });
    const last = /^MRI_0102 öffnen/;
    expect(more).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('button', { name: last })).not.toBeInTheDocument();
    fireEvent.click(more);
    expect(screen.getByRole('button', { name: last })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^Weniger anzeigen/ }));
    expect(screen.queryByRole('button', { name: last })).not.toBeInTheDocument();
  });

  // The center a super admin starts on and remembers (useCenterTimeline).
  it('starts a super admin on the most urgent center, then on their last pick', async () => {
    vi.mocked(getCenters).mockResolvedValue([
      { id: 'c1', name: 'Klinikum', code: 'MRI' },
      { id: 'c2', name: 'Praxis', code: null },
    ]);
    vi.mocked(getPatients).mockResolvedValue([waiting, { ...overdue, center: 'c2' }]);
    const first = show('SUPER_ADMIN');
    await vi.waitFor(() => expect(getTimeline).toHaveBeenCalledWith('c2'));
    expect(getTimeline).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('textbox', { name: 'Zentrum für die Terminübersicht' }));
    fireEvent.click(await screen.findByRole('option', { name: 'Klinikum', hidden: true }));
    await vi.waitFor(() => expect(getTimeline).toHaveBeenLastCalledWith('c1'));
    first.unmount();
    vi.mocked(getTimeline).mockClear();
    show('SUPER_ADMIN');
    await vi.waitFor(() => expect(getTimeline).toHaveBeenCalledWith('c1'));
    expect(getTimeline).toHaveBeenCalledTimes(1);
  });
});
