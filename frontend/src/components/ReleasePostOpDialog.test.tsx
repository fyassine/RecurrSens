import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { renderWithProviders } from '../test/render';
import { releasePostOp } from '../api/client';
import type { PatientDetail } from '../types';
import ReleasePostOpDialog from './ReleasePostOpDialog';

vi.mock('../api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/client')>()),
  releasePostOp: vi.fn(),
}));

function show() {
  const onDone = vi.fn();
  renderWithProviders(
    <ReleasePostOpDialog patient={{ id: 'p1', patient_id: 'MRI_001' }} onClose={vi.fn()} onDone={onDone} />,
  );
  return onDone;
}

beforeEach(() => vi.clearAllMocks());

describe('releasing post-op', () => {
  it('needs a confirmation but no date', async () => {
    vi.mocked(releasePostOp).mockResolvedValue({} as PatientDetail);
    const onDone = show();
    const confirm = await screen.findByRole('button', { name: 'Freischalten' });
    expect(releasePostOp).not.toHaveBeenCalled();
    fireEvent.click(confirm);
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(releasePostOp).toHaveBeenCalledWith('p1');
  });

  it('shows the server error and stays open', async () => {
    vi.mocked(releasePostOp).mockRejectedValue({
      response: { status: 400, data: { error: 'Bereits freigeschaltet.' } },
    });
    const onDone = show();
    fireEvent.click(await screen.findByRole('button', { name: 'Freischalten' }));
    expect(await screen.findByText('Bereits freigeschaltet.')).toBeInTheDocument();
    expect(onDone).not.toHaveBeenCalled();
  });
});
