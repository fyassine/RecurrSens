import { Badge, HoverCard, Stack, Text } from '@mantine/core';
import { RotateCcw } from 'lucide-react';
import type { RejectedAttempt, RejectReason } from '../utils/audioCapture';

const REASON_LABELS: Record<RejectReason, string> = {
  too_quiet: 'Zu leise',
  too_loud: 'Übersteuert',
  too_noisy: 'Zu viele Hintergrundgeräusche',
  too_short: 'Zu kurz',
  too_short_press: 'Taste zu kurz gedrückt',
  no_audio: 'Kein Ton aufgenommen',
  decode_failed: 'Nicht lesbar',
  mic_error: 'Mikrofonfehler',
  discarded: 'Vom Patienten neu aufgenommen',
};

function formatTime(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? ''
    : d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

// How many takes the wizard needed for this recording, with the reasons on
// hover. Hidden when it passed first time or was not tracked (older uploads).
export default function RecordingAttemptsBadge({
  attemptCount,
  rejected,
}: {
  attemptCount?: number | null;
  rejected?: RejectedAttempt[] | null;
}) {
  if (!attemptCount || attemptCount <= 1) return null;
  const failed = (rejected ?? []).filter((a) => a.reason !== 'discarded').length;

  return (
    <HoverCard width={300} shadow="md" withArrow openDelay={200} closeDelay={150}>
      <HoverCard.Target>
        <Badge
          size="xs"
          variant="light"
          color={failed > 0 ? 'orange' : 'gray'}
          className="cursor-pointer font-normal normal-case"
          leftSection={<RotateCcw size={11} />}
        >
          {attemptCount} Versuche
        </Badge>
      </HoverCard.Target>
      <HoverCard.Dropdown p="xs">
        <Stack gap={4}>
          <Text size="xs" fw={700} c="dimmed">
            Frühere Versuche
          </Text>
          {(rejected ?? []).length === 0 ? (
            <Text size="xs" c="dimmed">Keine Details erfasst.</Text>
          ) : (
            (rejected ?? []).map((a, i) => (
              <Text key={i} size="xs">
                {i + 1}. {REASON_LABELS[a.reason] ?? a.reason}
                {a.quality && a.reason !== 'discarded' && (
                  <Text span size="xs" c="dimmed">
                    {' '}· Sprache {a.quality.speech_dbfs} dBFS
                    {a.quality.snr_db !== null && `, Abstand ${a.quality.snr_db} dB`}
                  </Text>
                )}
                {a.at && (
                  <Text span size="xs" c="dimmed">
                    {' '}· {formatTime(a.at)}
                  </Text>
                )}
              </Text>
            ))
          )}
        </Stack>
      </HoverCard.Dropdown>
    </HoverCard>
  );
}
