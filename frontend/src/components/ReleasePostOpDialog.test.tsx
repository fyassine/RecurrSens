import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { renderWithProviders } from '../test/render';
import { releasePostOp } from '../api/client';
import type { Patient, PatientDetail } from '../types';
import PatientList from './PatientList';

vi.mock('../api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/client')>()),
  releasePostOp: vi.fn(),
}));

const patient = (extra: Partial<Patient>) =>
  ({
    id: 'p1',
    patient_id: 'MRI_001',
    status: 'PRE_OP_DONE',
    current_visit: null,
    can_release_post_op: true,
    waiting_for_surgery: true,
    created_at: '2026-12-01T10:00:00Z',
    last_activity: '2026-12-01T10:00:00Z',
    ...extra,
  }) as Patient;

function show(extra: Partial<Patient> = {}) {
  const onRefresh = vi.fn();
  renderWithProviders(
    <MemoryRouter>
      <PatientList
        patients={[patient(extra)]}
        loading={false}
        onRefresh={onRefresh}
        selectedIds={new Set()}
        onSelectionChange={vi.fn()}
      />
    </MemoryRouter>,
  );
  return onRefresh;
}

beforeEach(() => vi.clearAllMocks());

describe('releasing post-op from the patient list', () => {
  it('needs a confirmation but no date', async () => {
    vi.mocked(releasePostOp).mockResolvedValue({} as PatientDetail);
    const onRefresh = show();
    expect(screen.getByText('Wartet auf OP')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Post-OP freischalten' }));
    const confirm = await screen.findByRole('button', { name: 'Freischalten' });
    expect(releasePostOp).not.toHaveBeenCalled();
    fireEvent.click(confirm);
    await waitFor(() => expect(onRefresh).toHaveBeenCalled());
    expect(releasePostOp).toHaveBeenCalledWith('p1');
  });

  it('shows the server error and stays open', async () => {
    vi.mocked(releasePostOp).mockRejectedValue({
      response: { status: 400, data: { error: 'Bereits freigeschaltet.' } },
    });
    const onRefresh = show();
    fireEvent.click(screen.getByRole('button', { name: 'Post-OP freischalten' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Freischalten' }));
    expect(await screen.findByText('Bereits freigeschaltet.')).toBeInTheDocument();
    expect(onRefresh).not.toHaveBeenCalled();
  });

  it('is offered only when the server allows it', () => {
    show({ can_release_post_op: false, waiting_for_surgery: false });
    expect(screen.queryByRole('button', { name: 'Post-OP freischalten' })).not.toBeInTheDocument();
    expect(screen.queryByText('Wartet auf OP')).not.toBeInTheDocument();
  });
});
