import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { renderWithProviders } from '../test/render';
import { visit } from '../test/visits';
import { completeSession, createSession, rescheduleSession, skipSession } from '../api/client';
import { defaultType, plannableTypes } from '../lib/visits';
import { ScheduleVisitDialog } from './VisitDialogs';
import VisitBar from './VisitBar';

vi.mock('../api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/client')>()),
  createSession: vi.fn(),
  rescheduleSession: vi.fn(),
  skipSession: vi.fn(),
  completeSession: vi.fn(),
}));

const preOp = visit({ id: 's0', phase: 'PRE_OP', visit_type: 'PRE_OP', state: 'COMPLETED' });
const refusal = (error: string) => ({ response: { status: 400, data: { error } } });

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-24T12:00:00Z'));
});
afterEach(() => {
  vi.useRealTimers();
});

describe('plannable visit types', () => {
  it('follows the server rules', () => {
    expect(plannableTypes([preOp])).toEqual(['POD_1', 'POD_2', 'POD_7', 'FURTHER']);
    expect(defaultType([preOp])).toBe('POD_1');
    expect(plannableTypes([preOp, visit({ state: 'PLANNED' })])).toEqual(['FURTHER']);
    const skipped = visit({ visit_type: 'POD_2', state: 'SKIPPED' });
    expect(plannableTypes([preOp, skipped])).toEqual(['POD_7', 'FURTHER']);
    expect(defaultType([preOp, visit({ visit_type: 'LEGACY', state: 'COMPLETED' })])).toBe('FURTHER');
  });
});

describe('ScheduleVisitDialog', () => {
  const open = () => {
    const onDone = vi.fn();
    renderWithProviders(
      <ScheduleVisitDialog
        patientId="p1"
        sessions={[preOp, visit({ state: 'COMPLETED' })]}
        onClose={vi.fn()}
        onDone={onDone}
      />,
    );
    return onDone;
  };

  it('plans the next visit for today with the default buffer of its type', async () => {
    vi.mocked(createSession).mockResolvedValue(visit());
    const onDone = open();
    fireEvent.click(screen.getByRole('button', { name: 'Planen' }));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(createSession).toHaveBeenCalledWith('p1', {
      visit_type: 'POD_2',
      planned_date: '2026-12-24',
      days_before: 0,
      days_after: 1,
    });
  });

  it('shows the server error and stays open', async () => {
    vi.mocked(createSession).mockRejectedValue(refusal('POD 2 existiert bereits.'));
    const onDone = open();
    fireEvent.click(screen.getByRole('button', { name: 'Planen' }));
    expect(await screen.findByText('POD 2 existiert bereits.')).toBeInTheDocument();
    expect(onDone).not.toHaveBeenCalled();
  });
});

describe('VisitBar', () => {
  const planned = visit({
    state: 'PLANNED',
    planned_date: '2026-12-28',
    window_start: '2026-12-28',
    window_end: '2026-12-29',
  });
  const bar = (session = planned, hasRecordings = false) =>
    renderWithProviders(
      <VisitBar patientId="p1" session={session} hasRecordings={hasRecordings} onChanged={vi.fn()} />,
    );

  it('moves a visit, keeping its buffer', async () => {
    vi.mocked(rescheduleSession).mockRejectedValue(refusal('Zu weit.'));
    bar();
    expect(screen.queryByRole('button', { name: 'Besuch abschließen' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Verschieben' }));
    fireEvent.change(await screen.findByLabelText(/Geplantes Datum/), {
      target: { value: '2027-01-04' },
    });
    fireEvent.click(screen.getAllByRole('button', { name: 'Verschieben' }).at(-1)!);
    expect(await screen.findByText('Zu weit.')).toBeInTheDocument();
    expect(rescheduleSession).toHaveBeenCalledWith('p1', 's1', {
      planned_date: '2027-01-04',
      days_before: 0,
      days_after: 1,
    });
  });

  it('confirms before skipping and shows the server error there', async () => {
    vi.mocked(skipSession).mockRejectedValue(refusal('Nicht möglich.'));
    bar();
    fireEvent.click(screen.getByRole('button', { name: 'Überspringen' }));
    expect(await screen.findByText(/vom geplanten Datum aus/)).toBeInTheDocument();
    expect(skipSession).not.toHaveBeenCalled();
    fireEvent.click(screen.getAllByRole('button', { name: 'Überspringen' }).at(-1)!);
    expect(await screen.findByText('Nicht möglich.')).toBeInTheDocument();
  });

  it('offers completion only with recordings', async () => {
    vi.mocked(completeSession).mockResolvedValue(visit());
    bar(planned, true);
    fireEvent.click(screen.getByRole('button', { name: 'Besuch abschließen' }));
    await waitFor(() => expect(completeSession).toHaveBeenCalledWith('p1', 's1'));
  });

  it('marks a late completion and offers no actions', () => {
    bar(visit({ state: 'COMPLETED', is_late: true }), true);
    expect(screen.getByText('verspätet')).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });
});
