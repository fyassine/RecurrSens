import { useEffect, useState } from 'react';
import axios from 'axios';
import { Alert, Button, Checkbox, Group, Modal, Select, Stack, Text, TextInput } from '@mantine/core';
import { Plus, CheckCircle2 } from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { createPatient, getCenters } from '../api/client';
import { useAppData } from '../context/AppDataContext';
import type { Center, StartVisitType } from '../types';
import { VISIT_TYPE_LABEL } from '../lib/visits';
import PatientAccessOptions from './PatientAccessOptions';

type ApiErrorData = {
  center?: string[];
  patient_id?: string[];
  detail?: string;
};

export default function CreatePatientDialog({
  onCreated,
  buttonSize = 'sm',
}: {
  onCreated: () => void;
  buttonSize?: 'xs' | 'sm' | 'md' | 'lg';
}) {
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState<1 | 2>(1);
  const [patientId, setPatientId] = useState('');
  const [startPostOp, setStartPostOp] = useState(false);
  const [startVisit, setStartVisit] = useState<StartVisitType>('POD_1');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [created, setCreated] = useState<{ id: string; patient_id: string } | null>(null);
  const [centers, setCenters] = useState<Center[]>([]);
  const [centerId, setCenterId] = useState<string | null>(null);
  const [centersError, setCentersError] = useState('');
  const { userRole, centerCode } = useAppData();
  const isSuperAdmin = userRole === 'SUPER_ADMIN';

  useEffect(() => {
    if (!open || !isSuperAdmin) return;
    let cancelled = false;
    getCenters()
      .then((data) => {
        if (cancelled) return;
        setCentersError('');
        setCenters(data);
        if (data.length === 1) setCenterId(data[0].id);
      })
      .catch(() => {
        if (!cancelled) setCentersError('Zentren konnten nicht geladen werden. Bitte öffnen Sie den Dialog erneut.');
      });
    return () => {
      cancelled = true;
    };
  }, [open, isSuperAdmin]);

  // Code that numbers this patient: the chosen center's, or the user's own.
  const code = isSuperAdmin ? (centers.find((c) => c.id === centerId)?.code ?? null) : centerCode;
  // Center users of a center with a code never enter an ID themselves.
  const showIdField = isSuperAdmin || !code;
  const idRequired = !code && (!isSuperAdmin || centerId !== null);

  let idHint: string | undefined;
  if (code) idHint = `Leer lassen: Die nächste ID wie ${code}_… wird automatisch vergeben.`;
  else if (idRequired) idHint = 'Erforderlich, da für das Zentrum kein Kürzel hinterlegt ist.';

  const handleClose = () => {
    setOpen(false);
    setTimeout(() => {
      setStep(1);
      setPatientId('');
      setStartPostOp(false);
      setStartVisit('POD_1');
      setError('');
      setCreated(null);
      setCenterId(null);
      setCentersError('');
    }, 300);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (isSuperAdmin && !centerId) {
      setError('Bitte wählen Sie ein Zentrum.');
      return;
    }
    const manualId = showIdField ? patientId.trim() : '';
    if (idRequired && !manualId) {
      setError('Bitte geben Sie eine Patienten-ID ein.');
      return;
    }
    setLoading(true);
    try {
      const patient = await createPatient(
        manualId,
        startPostOp,
        centerId ?? undefined,
        startPostOp ? startVisit : undefined,
      );
      setCreated({ id: patient.id, patient_id: patient.patient_id });
      setStep(2);
      onCreated();
    } catch (err: unknown) {
      const data = axios.isAxiosError(err)
        ? (err.response?.data as ApiErrorData | undefined)
        : undefined;
      const detail =
        data?.center?.[0] ?? data?.patient_id?.[0] ?? data?.detail ?? 'Fehler beim Erstellen.';
      setError(detail);
    } finally {
      setLoading(false);
    }
  };

  return (
    <>
      <Button
        size={buttonSize}
        leftSection={<Plus size={16} />}
        onClick={() => setOpen(true)}
      >
        Patient anlegen
      </Button>

      <Modal
        opened={open}
        onClose={handleClose}
        title={step === 1 ? 'Patient erstellen' : undefined}
        size="sm"
        centered
        withCloseButton={step === 1}
      >
        <AnimatePresence mode="wait" initial={false}>
          {step === 1 ? (
            <motion.form
              key="step1"
              onSubmit={handleSubmit}
              initial={{ opacity: 0, x: -10 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: -10 }}
              transition={{ duration: 0.15 }}
            >
              <Stack gap="md">
                <Text size="sm" c="dimmed">
                  {showIdField
                    ? 'Geben Sie die interne Patienten-ID ein, um einen neuen sicheren Token zu generieren.'
                    : `Die Patienten-ID wird automatisch vergeben (${code}_…).`}
                </Text>
                {centersError && <Alert color="red" variant="light">{centersError}</Alert>}
                {error && <Alert color="red" variant="light">{error}</Alert>}
                {isSuperAdmin && (
                  <Select
                    label="Zentrum"
                    placeholder="Zentrum wählen"
                    required
                    allowDeselect={false}
                    data={centers.map((c) => ({ value: c.id, label: c.name }))}
                    value={centerId}
                    onChange={setCenterId}
                  />
                )}
                {showIdField && (
                  <TextInput
                    label="Patienten-ID"
                    placeholder={idRequired ? 'z.B. 0021' : 'z.B. 0021 (optional)'}
                    description={idHint}
                    withAsterisk={idRequired}
                    autoFocus
                    value={patientId}
                    onChange={(e) => setPatientId(e.currentTarget.value)}
                  />
                )}
                <Checkbox
                  id="start-post-op-checkbox"
                  label="Patient ist bereits postoperativ"
                  description="Erstvorstellung nach OP"
                  checked={startPostOp}
                  onChange={(e) => setStartPostOp(e.currentTarget.checked)}
                />
                {startPostOp && (
                  <Select
                    label="Termin"
                    allowDeselect={false}
                    data={(['POD_1', 'POD_2', 'POD_7'] as const).map((t) => ({
                      value: t,
                      label: VISIT_TYPE_LABEL[t],
                    }))}
                    value={startVisit}
                    onChange={(v) => setStartVisit(v as StartVisitType)}
                  />
                )}
                <Group justify="flex-end">
                  <Button variant="default" onClick={handleClose}>Abbrechen</Button>
                  <Button type="submit" loading={loading}>Weiter</Button>
                </Group>
              </Stack>
            </motion.form>
          ) : (
            <motion.div
              key="step2"
              initial={{ opacity: 0, x: 10 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: 10 }}
              transition={{ duration: 0.15 }}
            >
              <Stack gap="md">
                <Group gap="xs">
                  <CheckCircle2 size={20} className="text-green-600" />
                  <Text fw={700}>Patient erstellt</Text>
                </Group>
                <Text size="sm" c="dimmed">
                  Patient <strong>{created?.patient_id}</strong> ist bereit.
                  {startPostOp && (
                    <> Der Patient wurde direkt als <strong>postoperativ</strong> eingestuft.</>
                  )}
                </Text>
                {created && <PatientAccessOptions patientId={created.id} patientLabel={created.patient_id} />}
                <Group justify="flex-end">
                  <Button onClick={handleClose}>Fertig</Button>
                </Group>
              </Stack>
            </motion.div>
          )}
        </AnimatePresence>
      </Modal>
    </>
  );
}
