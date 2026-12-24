import { notifications } from '@mantine/notifications';
import { exportPatients } from '../api/client';

/** Starts an export and reports the outcome. Resolves `false` if the request failed. */
export async function runExport(ids?: string[], onlyNew = false): Promise<boolean> {
  try {
    const result = await exportPatients(ids, onlyNew);
    if (result.status === 'empty') {
      notifications.show({ message: 'Keine neuen Sprachproben vorhanden.', color: 'blue' });
    } else if (result.failed > 0) {
      notifications.show({
        title: 'Download unvollständig',
        message: `${result.failed} ${result.failed === 1 ? 'Aufnahme konnte' : 'Aufnahmen konnten'} nicht abgerufen werden (siehe errors.txt im ZIP). Fehlende Aufnahmen gelten nicht als heruntergeladen.`,
        color: 'yellow',
        autoClose: false,
      });
    } else {
      notifications.show({ message: 'Download gestartet.', color: 'green' });
    }
    return true;
  } catch (err) {
    notifications.show({
      title: 'Download fehlgeschlagen',
      message: err instanceof Error ? err.message : 'Unbekannter Fehler',
      color: 'red',
      autoClose: false,
    });
    return false;
  }
}
