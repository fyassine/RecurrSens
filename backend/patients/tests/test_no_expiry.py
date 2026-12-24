"""Expiry is gone from the API, the audit trail and the scheduler."""

from django.conf import settings
from django.contrib.auth.models import User
from django.db import connection
from django.db.migrations.executor import MigrationExecutor
from django.test import TestCase, TransactionTestCase
from django_celery_beat.models import IntervalSchedule, PeriodicTask
from rest_framework.test import APIClient

from patients.models import Patient, PatientAuditLog

TASK = 'patients.tasks.check_data_expiry'


class NoExpiryTest(TestCase):
    def setUp(self):
        self.client = APIClient()
        self.client.force_authenticate(User.objects.create_superuser('root'))
        self.patient = Patient.objects.create(patient_id='P1')

    def test_column_is_still_filled_but_not_exposed(self):
        self.assertIsNotNone(self.patient.expires_at)
        url = f'/api/patients/{self.patient.id}/'
        self.assertNotIn('expires_at', self.client.get('/api/patients/').data[0])
        self.assertNotIn('expires_at', self.client.get(url).data)
        resp = self.client.patch(url, {'expires_at': '2020-01-01T00:00:00Z'}, format='json')
        self.assertNotIn('expires_at', resp.data)
        before = self.patient.expires_at
        self.patient.refresh_from_db()
        self.assertEqual(self.patient.expires_at, before)

    def test_old_expiry_entries_are_kept_but_hidden(self):
        self.assertFalse(PatientAuditLog.objects.filter(event_type='expiry').exists())
        entry = PatientAuditLog.objects.create(
            patient=self.patient, event_type='expiry', event='Alt', actor='system'
        )
        resp = self.client.get(f'/api/patients/{self.patient.id}/activity/')
        self.assertNotIn('expiry', [e['type'] for e in resp.data])
        self.assertTrue(PatientAuditLog.objects.filter(pk=entry.pk).exists())

    def test_not_scheduled(self):
        self.assertNotIn(TASK, [e['task'] for e in settings.CELERY_BEAT_SCHEDULE.values()])


class PeriodicTaskCleanupMigrationTest(TransactionTestCase):
    def test_scheduler_row_is_deleted(self):
        executor = MigrationExecutor(connection)
        leaves = executor.loader.graph.leaf_nodes()
        executor.migrate([('patients', '0019_recording_download')])
        self.addCleanup(lambda: MigrationExecutor(connection).migrate(leaves))

        every_day, _ = IntervalSchedule.objects.get_or_create(every=1, period='days')
        for name, task in (('expiry', TASK), ('other', 'patients.tasks.other')):
            PeriodicTask.objects.create(name=name, task=task, interval=every_day)

        executor = MigrationExecutor(connection)
        executor.loader.build_graph()
        executor.migrate(leaves)

        self.assertEqual(
            list(PeriodicTask.objects.values_list('name', flat=True)), ['other']
        )
