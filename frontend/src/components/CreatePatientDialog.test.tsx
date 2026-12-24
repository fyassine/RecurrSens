import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { renderWithProviders } from '../test/render';
import { AppDataContext, useAppData } from '../context/AppDataContext';
import { createPatient, getCenters, type UserRole } from '../api/client';
import CreatePatientDialog from './CreatePatientDialog';

vi.mock('../api/client', () => ({ createPatient: vi.fn(), getCenters: vi.fn() }));
vi.mock('./PatientAccessOptions', () => ({ default: () => null }));

function Harness({ role, code }: { role: UserRole; code: string | null }) {
  const base = useAppData();
  return (
    <AppDataContext.Provider value={{ ...base, userRole: role, centerCode: code }}>
      <CreatePatientDialog onCreated={() => {}} />
    </AppDataContext.Provider>
  );
}

async function openDialog(role: UserRole, code: string | null = null) {
  renderWithProviders(<Harness role={role} code={code} />);
  fireEvent.click(screen.getByRole('button', { name: 'Patient anlegen' }));
  await screen.findByRole('button', { name: 'Weiter' });
}

const submit = () => fireEvent.click(screen.getByRole('button', { name: 'Weiter' }));
const idField = () => screen.queryByRole('textbox', { name: /Patienten-ID/ });

describe('CreatePatientDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(createPatient).mockResolvedValue({ id: 'p1', patient_id: 'MRI_001', center: 'c1' });
  });

  it('super admin: preselects the only center and may leave the ID blank', async () => {
    vi.mocked(getCenters).mockResolvedValue([{ id: 'c1', name: 'Klinikum', code: 'MRI' }]);
    await openDialog('SUPER_ADMIN');
    await screen.findByText(/MRI_… wird automatisch vergeben/);
    submit();
    await waitFor(() => expect(createPatient).toHaveBeenCalledWith('', false, 'c1', undefined));
  });

  it('super admin: has to choose a center', async () => {
    vi.mocked(getCenters).mockResolvedValue([
      { id: 'c1', name: 'Klinikum', code: 'MRI' },
      { id: 'c2', name: 'Praxis', code: null },
    ]);
    await openDialog('SUPER_ADMIN');
    submit();
    expect(screen.getByText('Bitte wählen Sie ein Zentrum.')).toBeInTheDocument();
    expect(createPatient).not.toHaveBeenCalled();
  });

  it('super admin: shows a load error', async () => {
    vi.mocked(getCenters).mockRejectedValue(new Error('x'));
    await openDialog('SUPER_ADMIN');
    expect(await screen.findByText(/Zentren konnten nicht geladen werden/)).toBeInTheDocument();
  });

  it('center user with a code: no center select and no ID field', async () => {
    await openDialog('CENTER_USER', 'MRI');
    expect(screen.getByText(/wird automatisch vergeben \(MRI_…\)/)).toBeInTheDocument();
    expect(idField()).not.toBeInTheDocument();
    expect(screen.queryByText('Zentrum')).not.toBeInTheDocument();
    expect(getCenters).not.toHaveBeenCalled();
    submit();
    await waitFor(() => expect(createPatient).toHaveBeenCalledWith('', false, undefined, undefined));
  });

  it('asks for the visit of a post-op patient, POD 1 by default', async () => {
    await openDialog('CENTER_USER', 'MRI');
    expect(screen.queryByRole('textbox', { name: 'Termin' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox', { name: /bereits postoperativ/ }));
    expect(screen.getByRole('textbox', { name: 'Termin' })).toHaveValue('POD 1');
    fireEvent.click(screen.getByRole('textbox', { name: 'Termin' }));
    fireEvent.click(await screen.findByRole('option', { name: 'POD 7', hidden: true }));
    submit();
    await waitFor(() => expect(createPatient).toHaveBeenCalledWith('', true, undefined, 'POD_7'));
  });

  it('center user without a code: the ID is required', async () => {
    await openDialog('CENTER_USER');
    expect(screen.getByText(/kein Kürzel hinterlegt/)).toBeInTheDocument();
    submit();
    expect(createPatient).not.toHaveBeenCalled();
    fireEvent.change(idField()!, { target: { value: '0021' } });
    submit();
    await waitFor(() => expect(createPatient).toHaveBeenCalledWith('0021', false, undefined, undefined));
  });
});
