"""ZIP export: center isolation, "new since last download", marking and paths."""

import csv
import io
import zipfile
from datetime import timedelta
from unittest import mock

from django.contrib.auth.models import User
from django.db import connection
from django.db.migrations.executor import MigrationExecutor
from django.test import TestCase, TransactionTestCase
from django.utils import timezone
from rest_framework.test import APIClient

from patients import services
from patients.models import (
    AudioFile,
    Center,
    Patient,
    PatientAuditLog,
    RecordingDownload,
    RecordingSession,
    UserProfile,
)


def _client(user):
    client = APIClient()
    client.force_authenticate(user)
    return client


def _user(username, center, role='CENTER_USER'):
    user = User.objects.create_user(username)
    UserProfile.objects.create(user=user, role=role, center=center)
    return user


class _FakeS3:
    """get_object returning the key as content; keys in `broken` fail."""

    def __init__(self):
        self.broken = set()

    def get_object(self, Bucket, Key):
        if Key in self.broken:
            raise RuntimeError('gone')
        return {'Body': io.BytesIO(Key.encode())}


class ExportTestBase(TestCase):
    def setUp(self):
        self.center_a = Center.objects.create(name='A', code='AA')
        self.center_b = Center.objects.create(name='B', code='BB')
        self.user_a = _client(_user('a1', self.center_a))
        self.user_a2 = _client(_user('a2', self.center_a))
        self.user_b = _client(_user('b1', self.center_b))
        self.boss = _client(User.objects.create_superuser('boss'))
        self.patient_a = Patient.objects.create(patient_id='AA_001', center=self.center_a)
        self.patient_b = Patient.objects.create(patient_id='BB_001', center=self.center_b)
        self.audio_a = self._audio(self.patient_a)
        self.audio_b = self._audio(self.patient_b)
        self.s3 = _FakeS3()
        patcher = mock.patch('patients.services.get_s3_client', return_value=self.s3)
        patcher.start()
        self.addCleanup(patcher.stop)

    def _audio(self, patient, exercise_id='a_n', phase='PRE_OP', session=None, key=None):
        n = AudioFile.objects.count()
        return AudioFile.objects.create(
            patient=patient,
            exercise_id=exercise_id,
            phase=phase,
            session=session,
            storage_key=key or f'{patient.id}/{n}/{exercise_id}.webm',
        )

    def _zip(self, response):
        self.assertEqual(response.status_code, 200)
        body = b''.join(response.streaming_content)
        self.assertEqual(int(response['Content-Length']), len(body))
        return zipfile.ZipFile(io.BytesIO(body))

    def _audio_names(self, response):
        return sorted(
            n for n in self._zip(response).namelist() if not n.endswith(('.csv', '.txt'))
        )

    def _marked(self, center):
        return set(
            RecordingDownload.objects.filter(center=center).values_list(
                'audio_file_id', flat=True
            )
        )


class ExportScopeTest(ExportTestBase):
    def test_center_gets_only_its_own_patients(self):
        names = self._audio_names(self.user_a.get('/api/export/'))
        self.assertEqual(names, ['AA_001/prae_op/a_n.webm'])
        self.assertEqual(self._marked(self.center_a), {self.audio_a.pk})

    def test_super_admin_gets_all(self):
        self.assertEqual(len(self._audio_names(self.boss.get('/api/export/'))), 2)

    def test_foreign_and_unknown_ids_are_dropped(self):
        unknown = '00000000-0000-0000-0000-000000000000'
        resp = self.user_a.get(f'/api/export/?ids={self.patient_a.id},{self.patient_b.id}')
        self.assertNotIn('BB_001', resp['X-Export-Filename'])
        self.assertEqual(self._audio_names(resp), ['AA_001/prae_op/a_n.webm'])
        for ids in (self.patient_b.id, unknown):
            resp = self.user_a.get(f'/api/export/?ids={ids}')
            self.assertEqual(resp.status_code, 404)
            self.assertNotIn('Content-Disposition', resp)

    def test_filename(self):
        resp = self.user_a.get(f'/api/export/?ids={self.patient_a.id}')
        self.assertTrue(resp['X-Export-Filename'].startswith('AA_001_export_'))
        self.assertIn('AA_001_export_', resp['Content-Disposition'])
        resp = self.user_a.get('/api/export/?new=1')
        self.assertTrue(resp['X-Export-Filename'].startswith('neue_sprachproben_'))

    def test_soft_deleted_patient_is_not_exported(self):
        Patient.objects.filter(pk=self.patient_a.pk).update(deleted_at=timezone.now())
        resp = self.user_a.get(f'/api/export/?ids={self.patient_a.id}')
        self.assertEqual(resp.status_code, 404)

    def test_patient_id_is_sanitised(self):
        Patient.objects.filter(pk=self.patient_a.pk).update(patient_id='../x/y\n')
        resp = self.user_a.get(f'/api/export/?ids={self.patient_a.id}')
        self.assertNotIn('/', resp['X-Export-Filename'])
        self.assertNotIn('..', resp['X-Export-Filename'])
        for name in self._audio_names(resp):
            self.assertEqual(len(name.split('/')), 3)
            self.assertNotIn('..', name)


class NewRecordingsTest(ExportTestBase):
    def _new(self, client):
        return client.get('/api/export/?new=1')

    def test_all_then_nothing_then_only_the_rerecording(self):
        self.assertEqual(len(self._audio_names(self._new(self.user_a))), 1)
        resp = self._new(self.user_a)
        self.assertEqual(resp.status_code, 204)
        self.assertEqual(resp.content, b'')

        self.audio_a.delete()
        self._audio(self.patient_a)
        self.assertEqual(len(self._audio_names(self._new(self.user_a))), 1)

    def test_only_patients_with_new_recordings_are_included(self):
        other = Patient.objects.create(patient_id='AA_002', center=self.center_a)
        self._audio_names(self._new(self.user_a))
        self._audio(other)
        zf = self._zip(self._new(self.user_a))
        self.assertNotIn('AA_001', zf.read('metadata.csv').decode())
        self.assertIn('AA_002', zf.read('metadata.csv').decode())

    def test_combined_with_ids(self):
        resp = self.boss.get(f'/api/export/?new=1&ids={self.patient_b.id}')
        self.assertEqual(self._audio_names(resp), ['BB_001/prae_op/a_n.webm'])
        resp = self.boss.get(f'/api/export/?new=1&ids={self.patient_b.id}')
        self.assertEqual(resp.status_code, 204)

    def test_admin_and_center_scopes_are_independent(self):
        self._audio_names(self.boss.get('/api/export/'))
        self.assertEqual(len(self._audio_names(self._new(self.user_a))), 1)
        self.assertEqual(self._new(self.boss).status_code, 204)
        self._audio_names(self.user_b.get('/api/export/'))
        newer = self._audio(self.patient_b, 'i_n')
        self._audio_names(self._new(self.user_b))
        self.assertEqual(self._audio_names(self._new(self.boss)), ['BB_001/prae_op/i_n.webm'])
        self.assertIn(newer.pk, self._marked(None))

    def test_users_of_one_center_share_the_scope(self):
        self._audio_names(self._new(self.user_a))
        self.assertEqual(self._new(self.user_a2).status_code, 204)

    def test_downloading_again_does_not_fail(self):
        for _ in range(2):
            self._audio_names(self.user_a.get('/api/export/'))
            self._audio_names(self.boss.get('/api/export/'))
        self.assertEqual(RecordingDownload.objects.count(), 3)


class MarkingTest(ExportTestBase):
    def _exports(self):
        return PatientAuditLog.objects.filter(event_type='export')

    def test_success_sets_timestamp_and_audit(self):
        self._audio_names(self.user_a.get('/api/export/'))
        self.patient_a.refresh_from_db()
        self.assertIsNotNone(self.patient_a.last_exported_at)
        entry = self._exports().get()
        self.assertEqual((entry.patient, entry.actor_name), (self.patient_a, 'a1'))

    def test_failed_recording_is_reported_and_not_marked(self):
        second = self._audio(self.patient_a, 'i_n')
        self.s3.broken.add(second.storage_key)
        resp = self.user_a.get('/api/export/')
        self.assertEqual(resp['X-Export-Failed'], '1')
        zf = self._zip(resp)
        self.assertIn('gone', zf.read('errors.txt').decode())
        self.assertNotIn('AA_001/prae_op/i_n.webm', zf.namelist())
        self.assertEqual(self._marked(self.center_a), {self.audio_a.pk})

    def test_nothing_fetched_is_an_error_and_marks_nothing(self):
        self.s3.broken.add(self.audio_a.storage_key)
        resp = self.user_a.get('/api/export/')
        self.assertEqual(resp.status_code, 502)
        self.assertIn('error', resp.json())
        self.assertFalse(RecordingDownload.objects.exists())
        self.assertFalse(self._exports().exists())
        self.patient_a.refresh_from_db()
        self.assertIsNone(self.patient_a.last_exported_at)

    def test_aborted_transfer_marks_nothing(self):
        # Closing a response signals "request finished", which would drop the
        # test's DB connection.
        with mock.patch.object(connection, 'close_if_unusable_or_obsolete'):
            for consume in (0, 1):
                resp = self.user_a.get('/api/export/')
                chunks = iter(resp.streaming_content)
                for _ in range(consume):
                    next(chunks)
                resp.close()  # what the server does on a disconnect
                del resp, chunks
        self.assertFalse(RecordingDownload.objects.exists())
        self.assertFalse(self._exports().exists())
        self.patient_a.refresh_from_db()
        self.assertIsNone(self.patient_a.last_exported_at)

    def test_head_request_marks_nothing(self):
        resp = self.user_a.head('/api/export/')
        b''.join(resp.streaming_content)
        self.assertFalse(RecordingDownload.objects.exists())

    def test_recording_deleted_during_transfer_is_skipped(self):
        keep = self._audio(self.patient_a, 'i_n')
        resp = self.user_a.get('/api/export/')
        self.audio_a.delete()
        self._zip(resp)
        self.assertEqual(self._marked(self.center_a), {keep.pk})

    def test_finalise_failure_is_only_logged(self):
        with mock.patch.object(
            RecordingDownload.objects, 'bulk_create', side_effect=RuntimeError('db')
        ):
            self._zip(self.user_a.get('/api/export/'))
        self.assertFalse(RecordingDownload.objects.exists())


class ExportPathTest(ExportTestBase):
    def test_repeated_visits_and_duplicates(self):
        sessions = {
            (phase, n): RecordingSession.objects.create(
                patient=self.patient_a, phase=phase, session_number=n
            )
            for phase in ('PRE_OP', 'POST_OP')
            for n in (1, 2)
        }
        # self.audio_a is the session-less prae_op/a_n.
        self._audio(self.patient_a, session=sessions['PRE_OP', 1])
        self._audio(self.patient_a, session=sessions['PRE_OP', 1])
        self._audio(self.patient_a, session=sessions['PRE_OP', 2])
        self._audio(self.patient_a, phase='POST_OP')
        self._audio(self.patient_a, phase='POST_OP', session=sessions['POST_OP', 2])

        zf = self._zip(self.user_a.get('/api/export/'))
        expected = [
            ('AA_001/prae_op/a_n.webm', '1'),
            ('AA_001/prae_op/a_n_2.webm', '1'),
            ('AA_001/prae_op/a_n_3.webm', '1'),
            ('AA_001/prae_op_2/a_n.webm', '2'),
            ('AA_001/post_op/a_n.webm', '1'),
            ('AA_001/post_op_2/a_n.webm', '2'),
        ]
        rows = list(csv.DictReader(io.StringIO(zf.read('recordings.csv').decode())))
        self.assertEqual([(r['Dateipfad'], r['Sitzungsnummer']) for r in rows], expected)
        self.assertEqual(
            sorted(n for n in zf.namelist() if n.endswith('.webm')),
            sorted(path for path, _ in expected),
        )

    def test_safe_filename(self):
        for raw, safe in (('a/b\\c', 'a_b_c'), ('..', '_'), ('.', 'patient'), ('ok-1', 'ok-1')):
            self.assertEqual(services.safe_filename(raw), safe)


class DownloadBackfillMigrationTest(TransactionTestCase):
    def test_recordings_before_the_last_export_are_marked_for_super_admins(self):
        executor = MigrationExecutor(connection)
        leaves = executor.loader.graph.leaf_nodes()
        executor.migrate([('patients', '0018_require_profile_for_access')])
        self.addCleanup(lambda: MigrationExecutor(connection).migrate(leaves))
        # The models of that time: today's have columns the old schema lacks.
        old_apps = executor.loader.project_state(
            [('patients', '0018_require_profile_for_access')]
        ).apps
        old_patient = old_apps.get_model('patients', 'Patient')
        old_audio = old_apps.get_model('patients', 'AudioFile')

        exported_at = timezone.now()
        patient = old_patient.objects.create(
            patient_id='P1', last_exported_at=exported_at, expires_at=exported_at
        )
        never = old_patient.objects.create(patient_id='P2', expires_at=exported_at)
        old, fresh, other = (
            old_audio.objects.create(patient=p, exercise_id='a_n', storage_key=key)
            for p, key in ((patient, 'k1'), (patient, 'k2'), (never, 'k3'))
        )
        old_audio.objects.filter(pk=old.pk).update(created_at=exported_at - timedelta(days=1))
        old_audio.objects.filter(pk=fresh.pk).update(created_at=exported_at + timedelta(days=1))

        executor = MigrationExecutor(connection)
        executor.loader.build_graph()
        executor.migrate([('patients', '0019_recording_download')])

        mark = RecordingDownload.objects.get()
        self.assertEqual((mark.audio_file_id, mark.center_id), (old.pk, None))
        self.assertEqual(mark.downloaded_at, exported_at)
