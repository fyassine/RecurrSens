import { Text } from '@mantine/core';
import { CheckCircle2 } from 'lucide-react';

/** Shown on the screen that follows a finished recording. */
export default function ThankYou() {
  return (
    <div className="flex items-center gap-2 rounded-lg border border-green-200 bg-green-50 p-4 dark:border-green-900/50 dark:bg-green-950/30" role="status">
      <CheckCircle2 size={24} className="shrink-0 text-green-600" />
      <Text fw={600}>Vielen Dank! Ihre Aufnahme wurde gespeichert.</Text>
    </div>
  );
}
