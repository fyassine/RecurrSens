import { useState } from 'react';
import { Alert, Button, Card, Stack, Text, Title } from '@mantine/core';
import { advancePublicPatient, getApiError, isConflict } from '../../api/client';
import type { PatientPublic, PublicVisit } from '../../types';
import ThankYou from './ThankYou';

/** An open visit the patient has not started yet. */
export default function StartScreen({
  token,
  visit,
  justFinished,
  onStarted,
  onConflict,
}: {
  token: string;
  visit: PublicVisit;
  justFinished: boolean;
  onStarted: (patient: PatientPublic) => void;
  onConflict: (message?: string) => void;
}) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const handleStart = async () => {
    setLoading(true);
    setError('');
    try {
      onStarted(await advancePublicPatient(token));
    } catch (err) {
      if (isConflict(err)) onConflict(getApiError(err));
      else setError('Fehler beim Starten. Bitte versuchen Sie es erneut.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <Card withBorder radius="md" maw={640} mx="auto" p="lg">
      <Stack gap="md">
        {justFinished && <ThankYou />}
        <Title order={4}>{visit.label}</Title>
        <Text>Ihre nächste Sprachaufnahme ist jetzt möglich.</Text>
        {visit.state === 'LATE' && (
          <Alert color="blue">
            Der geplante Zeitraum ist vorbei. Sie können die Aufnahme trotzdem noch machen.
          </Alert>
        )}
        {error && <Alert color="red">{error}</Alert>}
        <Button fullWidth size="lg" loading={loading} onClick={handleStart}>
          Aufnahme starten
        </Button>
      </Stack>
    </Card>
  );
}
