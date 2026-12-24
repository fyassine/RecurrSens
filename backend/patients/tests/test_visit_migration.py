"""0021/0022: existing sessions get a visit type and completion state, no planned dates."""

from datetime import datetime, timedelta, timezone

from django.db import connection
from django.db.migrations.executor import MigrationExecutor
from django.test import TransactionTestCase

BEFORE = ('patients', '0020_remove_expiry')
AFTER = ('patients', '0022_visit_schedule_data')

T0 = datetime(2026, 5, 1, 12, tzinfo=timezone.utc)


def day(n):
    return T0 + timedelta(days=n)


class VisitDataMigrationTest(TransactionTestCase):
    def _migrate(self, target):
        executor = MigrationExecutor(connection)
        executor.migrate([target])
        executor.loader.build_graph()
        return executor.loader.project_state([target]).apps

    def test_forward_and_backward(self):
        leaves = MigrationExecutor(connection).loader.graph.leaf_nodes()
        self.addCleanup(lambda: MigrationExecutor(connection).migrate(leaves))
        apps = self._migrate(BEFORE)
        Patient = apps.get_model('patients', 'Patient')
        Session = apps.get_model('patients', 'RecordingSession')
        Audio = apps.get_model('patients', 'AudioFile')

        def patient(status, sessions):
            row = Patient.objects.create(
                patient_id=status,
                access_code=None,
                status=status,
                expires_at=T0,
                pre_op_date=day(1),
                post_op_date=day(2),
            )
            for phase, number, extra in sessions:
                session = Session.objects.create(
                    patient=row, phase=phase, session_number=number, **extra
                )
                Session.objects.filter(pk=session.pk).update(created_at=day(10))
            return row

        pre, post = ('PRE_OP', 1, {}), ('POST_OP', 1, {})
        patient('NEW', [pre])
        patient('CONSENT_GIVEN', [pre])
        done = patient('PRE_OP_DONE', [pre, ('PRE_OP', 2, {}), post])
        patient(
            'POST_OP_STARTED',
            [pre, post, ('POST_OP', 2, {'visit_date': day(3)}), ('POST_OP', 3, {})],
        )
        patient('POST_OP_DONE', [pre, post, ('POST_OP', 2, {'visit_date': day(3)})])

        audio = Audio.objects.create(
            patient=done,
            session=Session.objects.get(patient=done, phase='PRE_OP', session_number=1),
            exercise_id='a_n',
            storage_key='k',
        )
        Audio.objects.filter(pk=audio.pk).update(created_at=day(5))

        apps = self._migrate(AFTER)
        Session = apps.get_model('patients', 'RecordingSession')
        rows = {
            (s.patient.patient_id, s.phase, s.session_number): (
                s.visit_type,
                s.started_at,
                s.completed_at,
            )
            for s in Session.objects.select_related('patient')
        }
        self.assertEqual(
            rows,
            {
                ('NEW', 'PRE_OP', 1): ('PRE_OP', None, None),
                ('CONSENT_GIVEN', 'PRE_OP', 1): ('PRE_OP', day(10), None),
                ('PRE_OP_DONE', 'PRE_OP', 1): ('PRE_OP', None, day(5)),  # newest audio
                ('PRE_OP_DONE', 'PRE_OP', 2): ('PRE_OP', None, day(10)),  # created_at
                ('PRE_OP_DONE', 'POST_OP', 1): ('LEGACY', None, day(2)),  # post_op_date
                ('POST_OP_STARTED', 'PRE_OP', 1): ('PRE_OP', None, day(1)),  # pre_op_date
                ('POST_OP_STARTED', 'POST_OP', 1): ('LEGACY', None, day(2)),
                ('POST_OP_STARTED', 'POST_OP', 2): ('LEGACY', None, day(3)),  # visit_date
                ('POST_OP_STARTED', 'POST_OP', 3): ('LEGACY', day(10), None),
                ('POST_OP_DONE', 'PRE_OP', 1): ('PRE_OP', None, day(1)),
                ('POST_OP_DONE', 'POST_OP', 1): ('LEGACY', None, day(2)),
                ('POST_OP_DONE', 'POST_OP', 2): ('LEGACY', None, day(3)),
            },
        )
        self.assertFalse(Session.objects.exclude(planned_date=None).exists())

        apps = self._migrate(BEFORE)
        self.assertEqual(apps.get_model('patients', 'RecordingSession').objects.count(), 12)
