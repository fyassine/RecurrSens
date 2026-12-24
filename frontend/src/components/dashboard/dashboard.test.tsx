import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { renderWithProviders } from '../../test/render';
import { appData } from '../../test/appData';
import { currentVisit, patient } from '../../test/patients';
import { entry } from '../../test/visits';
import { AppDataContext } from '../../context/AppDataContext';
import { getCenters, getPatients, getTimeline, releasePostOp, hideFromTimeline, type UserRole } from '../../api/client';
import { addDays, formatShortDay, todayInBerlin } from '../../lib/days';
import type { Timeline, TimelineEntry } from '../../types';
import DashboardPage from '../../pages/DashboardPage';
import { UNDO_MS } from './weekPlan/useHideCards';

vi.mock('../../api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api/client')>()),
  getPatients: vi.fn(),
  getCenters: vi.fn(),
  getTimeline: vi.fn(),
  releasePostOp: vi.fn(),
  hideFromTimeline: vi.fn(),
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

const visitOn = (id: string, offset: number, extra: Partial<TimelineEntry> = {}) =>
  entry({ session_id: `${id}-${offset}`, patient: id, patient_id: id, planned_date: addDays(today, offset), ...extra });

const releaseOf = (id: string) => ({ patient: id, patient_id: id, patient_number: null, pre_op_date: null });

function withTimeline(entries: TimelineEntry[], to_release: Timeline['to_release'] = []) {
  vi.mocked(getTimeline).mockResolvedValue({ today, center: null, entries, to_release });
}

const dayName = (offset: number) => new RegExp(`, ${formatShortDay(addDays(today, offset)).replace(/\./g, '\\.')}$`);
const todayColumn = () => screen.findByRole('region', { name: /^Heute, / });
const many = (count: number, offset: number) =>
  Array.from({ length: count }, (_, i) => visitOn(`MRI_01${String(i).padStart(2, '0')}`, offset));

/** Pages forward until the day is shown. */
async function goTo(offset: number) {
  await todayColumn();
  while (!screen.queryByRole('region', { name: dayName(offset) })) {
    fireEvent.click(screen.getByRole('button', { name: 'Nächste Woche' }));
  }
  return screen.getByRole('region', { name: dayName(offset) });
}

describe('dashboard week calendar', () => {
  it('shows a week of seven days with overdue, today and releases under today', async () => {
    withTimeline(
      [
        visitOn('MRI_0004', 0, { state: 'OPEN' }),
        visitOn('MRI_0005', -3, { state: 'OVERDUE' }),
        visitOn('MRI_0005', -2, { state: 'OVERDUE', label: 'POD 2' }),
      ],
      [releaseOf('MRI_0002')],
    );
    show();
    const now = await todayColumn();
    const calendar = screen.getByRole('list', { name: 'Wochenkalender' });
    expect(within(calendar).getAllByRole('heading', { level: 3 })).toHaveLength(7);
    const names = within(now).getAllByRole('link').map((a) => a.textContent);
    expect(names).toEqual(['MRI_0005', 'MRI_0004', 'MRI_0002']);
    expect(now).toHaveTextContent('POD 1, POD 2');
    expect(now).toHaveTextContent('seit 3 Tagen überfällig');
    expect(now).toHaveTextContent('bis heute');
    const link = within(now).getByRole('link', { name: /^MRI_0005, .*überfällig seit 3 Tagen.*außerdem POD 2/ });
    expect(link).toHaveAttribute('href', '/details/MRI_0005');
  });

  it('says when today is free and has nothing to page to', async () => {
    withTimeline([]);
    show();
    expect(await todayColumn()).toHaveTextContent('Heute keine Termine');
    expect(screen.getByRole('button', { name: 'Vorherige Woche' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Nächste Woche' })).toBeDisabled();
  });

  it("releases from the patient's own card and asks first", async () => {
    show();
    const now = await todayColumn();
    expect(now).toHaveTextContent(/wartet \d+ Tage/);
    expect(within(now).getByRole('link', { name: /^MRI_0002, Prä-OP vom 01\.01\./ })).toBeInTheDocument();
    // Only the calendar releases, not the table below, and only patients who can be.
    expect(screen.getAllByRole('button', { name: /freischalten/i })).toHaveLength(1);
    await releaseAsksFirst();
  });

  it('folds nothing away today', async () => {
    withTimeline(many(9, 0), [releaseOf('MRI_0002')]);
    show();
    expect(within(await todayColumn()).getAllByRole('link')).toHaveLength(10);
  });

  it('pages to later weeks, folds a long day there, and comes back', async () => {
    withTimeline(many(8, 20));
    show();
    const later = await goTo(20);
    expect(within(later).getAllByRole('link')).toHaveLength(6);
    fireEvent.click(within(later).getByRole('button', { name: /^\+2 weitere/ }));
    expect(within(later).getAllByRole('link')).toHaveLength(8);
    expect(screen.getByRole('button', { name: 'Nächste Woche' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Heute' }));
    expect(await todayColumn()).toBeInTheDocument();
  });

  it('marks an already open future visit', async () => {
    withTimeline([visitOn('MRI_0006', 1, { state: 'OPEN' })]);
    show();
    expect(await goTo(1)).toHaveTextContent('offen');
  });

  it('closes a card only after the undo time, and can be undone', async () => {
    vi.mocked(hideFromTimeline).mockResolvedValue();
    const view = show();
    await todayColumn();
    vi.useFakeTimers();
    try {
      const close = () => fireEvent.click(screen.getByRole('button', { name: 'MRI_0004 aus der Zeitleiste entfernen' }));
      close();
      fireEvent.click(screen.getByRole('button', { name: 'MRI_0004 wieder anzeigen' }));
      act(() => vi.advanceTimersByTime(UNDO_MS));
      expect(hideFromTimeline).not.toHaveBeenCalled();

      close();
      await act(async () => vi.advanceTimersByTime(UNDO_MS));
      expect(hideFromTimeline).toHaveBeenCalledExactlyOnceWith('p1', ['s1']);
      expect(screen.queryByRole('link', { name: /^MRI_0004,/ })).not.toBeInTheDocument();

      // Leaving before the time is over still saves it.
      fireEvent.click(screen.getByRole('button', { name: 'MRI_0002 aus der Zeitleiste entfernen' }));
      view.unmount();
      expect(hideFromTimeline).toHaveBeenLastCalledWith(waiting.id, undefined);
    } finally {
      vi.useRealTimers();
    }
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
