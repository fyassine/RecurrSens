import { Alert } from '@mantine/core';

export default function NoRoleAlert() {
  return (
    <Alert color="yellow">
      Ihrem Benutzerkonto ist keine Rolle zugewiesen. Bitte wenden Sie sich an die Verwaltung.
    </Alert>
  );
}
