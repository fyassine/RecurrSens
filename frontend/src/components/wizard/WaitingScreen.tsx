import { Card, Stack, Text, Title } from '@mantine/core';
import { CalendarClock } from 'lucide-react';
import type { PublicVisit } from '../../types';
import { formatLongDay } from '../../lib/days';
import ThankYou from './ThankYou';

/** The next visit is not open yet; without one, staff release it after the operation. */
export default function WaitingScreen({
  visit,
  justFinished,
}: {
  visit: PublicVisit | null;
  justFinished: boolean;
}) {
  return (
    <Card withBorder radius="md" maw={640} mx="auto" p="lg">
      <Stack gap="md">
        {justFinished && <ThankYou />}
        <Stack gap="md" align="center">
          <CalendarClock size={48} className="text-[var(--app-primary)]" aria-hidden />
          <Title order={3} ta="center">
            {visit
              ? `Ihre nächste Aufnahme (${visit.label}) ist ab ${formatLongDay(visit.window_start!)} möglich`
              : 'Ihre nächste Aufnahme folgt nach der Operation'}
          </Title>
          <Text ta="center">
            {visit
              ? 'Bitte öffnen Sie dann denselben Link oder scannen Sie denselben QR-Code.'
              : 'Das Klinikpersonal schaltet sie frei und sagt Ihnen Bescheid. Sie nutzen dann denselben Link oder QR-Code.'}
          </Text>
          <Text size="sm" c="dimmed" ta="center">
            Zurzeit müssen Sie nichts tun. Sie können dieses Fenster schließen.
          </Text>
        </Stack>
      </Stack>
    </Card>
  );
}
