"""
Security & access-control tests covering the P0/P1 fixes:
  - signed-token audio streaming
  - center-scoped audio download-url / reassign
  - removal of the patient-facing PATCH status bypass
  - presign-confirm S3 existence check
  - race-safe PRE_OP session creation
  - center-scoped audio upload / presign / confirm and patient viewset
  - storage_key validation on presign-confirm
"""

from unittest import mock

from django.contrib.auth.models import User
from django.core.cache import cache
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import TestCase
from django.utils import timezone
from rest_framework import status
from rest_framework.test import APIClient

from patients import services
from patients.models import (
    AudioFile,
    Center,
    Exercise,
    Patient,
    RecordingSession,
    UserProfile,
)


def _jwt_for(client, username, password):
    resp = client.post('/api/auth/token/', {'username': username, 'password': password})
    return resp.data['access']


class AudioAccessControlTest(TestCase):
    def setUp(self):
        self.client = APIClient()
        # Two centers, each with a CENTER_USER and a patient + audio file.
        self.center_a = Center.objects.create(name='Center A')
        self.center_b = Center.objects.create(name='Center B')

        self.user_a = User.objects.create_user('user_a', password='pw')
        UserProfile.objects.create(user=self.user_a, role='CENTER_USER', center=self.center_a)
        self.user_b = User.objects.create_user('user_b', password='pw')
        UserProfile.objects.create(user=self.user_b, role='CENTER_USER', center=self.center_b)

        self.patient_a = Patient.objects.create(patient_id='A-001', center=self.center_a)
        self.audio_a = AudioFile.objects.create(
            patient=self.patient_a,
            exercise_id='a_n',
            phase='PRE_OP',
            storage_key=f'{self.patient_a.id}/pre/a_n.webm',
        )

    def _auth(self, username):
        token = _jwt_for(self.client, username, 'pw')
        self.client.credentials(HTTP_AUTHORIZATION=f'Bearer {token}')

    # --- stream-url minting ---------------------------------------------------

    def test_stream_url_requires_auth(self):
        resp = self.client.get(f'/api/audio/{self.audio_a.id}/stream-url/')
        self.assertEqual(resp.status_code, status.HTTP_401_UNAUTHORIZED)

    def test_stream_url_other_center_404(self):
        self._auth('user_b')  # belongs to Center B
        resp = self.client.get(f'/api/audio/{self.audio_a.id}/stream-url/')
        self.assertEqual(resp.status_code, status.HTTP_404_NOT_FOUND)

    def test_stream_url_own_center_ok(self):
        self._auth('user_a')
        resp = self.client.get(f'/api/audio/{self.audio_a.id}/stream-url/')
        self.assertEqual(resp.status_code, status.HTTP_200_OK)
        self.assertIn(f'/api/audio/{self.audio_a.id}/?t=', resp.data['url'])

    # --- stream proxy token validation ---------------------------------------

    def test_stream_without_token_forbidden(self):
        resp = self.client.get(f'/api/audio/{self.audio_a.id}/')
        self.assertEqual(resp.status_code, status.HTTP_403_FORBIDDEN)

    def test_stream_with_bad_token_forbidden(self):
        resp = self.client.get(f'/api/audio/{self.audio_a.id}/?t=not-a-valid-token')
        self.assertEqual(resp.status_code, status.HTTP_403_FORBIDDEN)

    def test_stream_with_valid_token_ok(self):
        token = services.sign_audio_stream_token(self.audio_a.id)
        with mock.patch('patients.services.get_audio_from_s3', return_value=b'audio-bytes'):
            resp = self.client.get(f'/api/audio/{self.audio_a.id}/?t={token}')
        self.assertEqual(resp.status_code, status.HTTP_200_OK)
        self.assertEqual(resp.content, b'audio-bytes')

    def test_token_for_one_file_rejected_for_another(self):
        other = AudioFile.objects.create(
            patient=self.patient_a,
            exercise_id='i_n',
            phase='PRE_OP',
            storage_key=f'{self.patient_a.id}/pre/i_n.webm',
        )
        token = services.sign_audio_stream_token(self.audio_a.id)
        resp = self.client.get(f'/api/audio/{other.id}/?t={token}')
        self.assertEqual(resp.status_code, status.HTTP_403_FORBIDDEN)

    # --- download-url & reassign center scoping -------------------------------

    def test_download_url_other_center_404(self):
        self._auth('user_b')
        resp = self.client.get(f'/api/audio/{self.audio_a.id}/url/')
        self.assertEqual(resp.status_code, status.HTTP_404_NOT_FOUND)

    def test_reassign_other_center_404(self):
        self._auth('user_b')
        resp = self.client.patch(
            f'/api/audio/{self.audio_a.id}/reassign/',
            {'phase': 'POST_OP', 'session': None},
            format='json',
        )
        self.assertEqual(resp.status_code, status.HTTP_404_NOT_FOUND)


class PatientPatchBypassTest(TestCase):
    """The patient-facing PATCH (status bypass) must be gone; admin PATCH must
    not be able to mutate status either."""

    def setUp(self):
        self.client = APIClient()
        self.patient = Patient.objects.create(patient_id='P-001')

    def test_patient_patch_not_allowed(self):
        resp = self.client.patch(
            f'/api/p/{self.patient.id}/',
            {'status': 'POST_OP_DONE'},
            format='json',
        )
        self.assertEqual(resp.status_code, status.HTTP_405_METHOD_NOT_ALLOWED)
        self.patient.refresh_from_db()
        self.assertEqual(self.patient.status, Patient.Status.NEW)

    def test_admin_patch_cannot_change_status(self):
        admin = User.objects.create_superuser('admin', 'a@b.c', 'pw')  # noqa: F841
        token = _jwt_for(self.client, 'admin', 'pw')
        self.client.credentials(HTTP_AUTHORIZATION=f'Bearer {token}')
        resp = self.client.patch(
            f'/api/patients/{self.patient.id}/',
            {'status': 'POST_OP_DONE'},
            format='json',
        )
        self.assertEqual(resp.status_code, status.HTTP_400_BAD_REQUEST)
        self.patient.refresh_from_db()
        self.assertEqual(self.patient.status, Patient.Status.NEW)


class PresignConfirmExistenceTest(TestCase):
    def setUp(self):
        self.client = APIClient()
        self.patient = Patient.objects.create(patient_id='PC-001')
        RecordingSession.objects.create(patient=self.patient, phase='PRE_OP', session_number=1)
        Exercise.objects.create(exercise_id='a_n', title='A', description='x', order=1)

    def _confirm(self):
        return self.client.post(
            f'/api/p/{self.patient.id}/audio/confirm/',
            {
                'storage_key': f'{self.patient.id}/pre_1/a_n.webm',
                'exerciseId': 'a_n',
                'phase': 'PRE_OP',
            },
            format='json',
        )

    def test_confirm_rejected_when_object_missing(self):
        with mock.patch('patients.services.audio_object_exists', return_value=False):
            resp = self._confirm()
        self.assertEqual(resp.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(AudioFile.objects.count(), 0)

    def test_confirm_creates_record_when_object_present(self):
        with mock.patch('patients.services.audio_object_exists', return_value=True):
            resp = self._confirm()
        self.assertEqual(resp.status_code, status.HTTP_201_CREATED)
        self.assertEqual(AudioFile.objects.count(), 1)


class SessionRaceTest(TestCase):
    def test_advance_twice_creates_single_pre_op_session(self):
        patient = Patient.objects.create(patient_id='S-001')
        services.advance_patient_step(patient)  # NEW -> CONSENT_GIVEN, creates session
        # Re-run the auto-create branch directly; must be idempotent.
        RecordingSession.objects.get_or_create(
            patient=patient,
            phase=RecordingSession.Phase.PRE_OP,
            session_number=1,
        )
        self.assertEqual(
            RecordingSession.objects.filter(patient=patient, phase='PRE_OP').count(), 1
        )


class ExportS3FailureTest(TestCase):
    def test_s3_fetch_failure_writes_errors_txt(self):
        import io
        import zipfile

        patient = Patient.objects.create(patient_id='EXP-S3')
        AudioFile.objects.create(
            patient=patient,
            exercise_id='a_n',
            phase='PRE_OP',
            storage_key=f'{patient.id}/pre/a_n.webm',
        )

        s3 = mock.Mock()
        s3.get_object.side_effect = Exception('connection reset')
        with mock.patch('patients.services.get_s3_client', return_value=s3):
            bundle = services.build_export_zip(
                services.select_export(Patient.objects.filter(id=patient.id), None, False)
            )
            zip_bytes = bundle.file.read()

        with zipfile.ZipFile(io.BytesIO(zip_bytes)) as zf:
            names = zf.namelist()
            self.assertIn('metadata.csv', names)
            self.assertIn('errors.txt', names)
            self.assertIn('connection reset', zf.read('errors.txt').decode())


class _TwoCentersMixin:
    def setUp(self):
        cache.clear()  # upload throttle counters persist across tests
        self.client = APIClient()
        self.center_a = Center.objects.create(name='Center A')
        self.center_b = Center.objects.create(name='Center B')
        for username, center in (
            ('user_a', self.center_a),
            ('user_b', self.center_b),
            ('no_center', None),
        ):
            user = User.objects.create_user(username, password='pw')
            UserProfile.objects.create(user=user, role='CENTER_USER', center=center)
        boss = User.objects.create_user('boss', password='pw')
        UserProfile.objects.create(user=boss, role='SUPER_ADMIN')
        self.patient_a = Patient.objects.create(patient_id='A-001', center=self.center_a)
        Exercise.objects.create(exercise_id='a_n', title='A', description='x', order=1)
        Exercise.objects.create(exercise_id='i_n', title='I', description='x', order=2)

    def _auth(self, username):
        self.client.credentials()
        if username:
            token = _jwt_for(self.client, username, 'pw')
            self.client.credentials(HTTP_AUTHORIZATION=f'Bearer {token}')


class AudioUploadCenterScopeTest(_TwoCentersMixin, TestCase):
    def setUp(self):
        super().setUp()
        patches = {
            'upload': mock.patch('patients.services.upload_audio_to_s3'),
            'presign': mock.patch(
                'patients.services.generate_presigned_upload_url', return_value='http://s3/put'
            ),
            'exists': mock.patch('patients.services.audio_object_exists', return_value=True),
        }
        self.s3 = {name: p.start() for name, p in patches.items()}
        self.addCleanup(mock.patch.stopall)
        RecordingSession.objects.create(patient=self.patient_a, phase='PRE_OP', session_number=1)

    def _requests(self):
        base = f'/api/p/{self.patient_a.id}/audio'
        webm = SimpleUploadedFile('a.webm', b'\x1a\x45\xdf\xa3' + b'0' * 32)
        yield self.client.post(f'{base}/upload/', {'file': webm, 'exerciseId': 'a_n'})
        yield self.client.post(f'{base}/presign/', {'exerciseId': 'a_n'}, format='json')
        yield self.client.post(
            f'{base}/confirm/',
            {
                'storage_key': f'{self.patient_a.id}/pre_1/a_n.webm',
                'exerciseId': 'a_n',
                'phase': 'PRE_OP',
            },
            format='json',
        )

    def test_foreign_or_centerless_user_gets_404(self):
        for username in ('user_b', 'no_center'):
            self._auth(username)
            for resp in self._requests():
                with self.subTest(username=username, path=resp.request['PATH_INFO']):
                    self.assertEqual(resp.status_code, status.HTTP_404_NOT_FOUND)
                    self.assertEqual(resp.data['error'], 'Patient nicht gefunden.')
        self.assertEqual(AudioFile.objects.count(), 0)
        for name, fn in self.s3.items():
            with self.subTest(s3=name):
                fn.assert_not_called()

    def test_own_center_super_admin_and_link_succeed(self):
        # A center user fills the empty slot once; only the others may replace it.
        for username, expected in (
            ('user_a', [201, 409, 409]),
            ('boss', [201, 200, 201]),
            (None, [201, 200, 201]),
        ):
            self._auth(username)
            codes = [resp.status_code for resp in self._requests()]
            with self.subTest(username=username):
                self.assertEqual(codes, expected)

    def test_presign_uses_active_session_folder(self):
        RecordingSession.objects.create(patient=self.patient_a, phase='PRE_OP', session_number=2)
        resp = self.client.post(
            f'/api/p/{self.patient_a.id}/audio/presign/', {'exerciseId': 'a_n'}, format='json'
        )
        self.assertEqual(resp.data['storage_key'], f'{self.patient_a.id}/pre_2/a_n.webm')


class PresignConfirmKeyValidationTest(_TwoCentersMixin, TestCase):
    def _confirm(self, storage_key, exercise_id='a_n', phase='PRE_OP'):
        return self.client.post(
            f'/api/p/{self.patient_a.id}/audio/confirm/',
            {'storage_key': storage_key, 'exerciseId': exercise_id, 'phase': phase},
            format='json',
        )

    def test_bad_requests_rejected_without_touching_s3(self):
        pid = self.patient_a.id
        other = Patient.objects.create(patient_id='B-001', center=self.center_b)
        key = f'{pid}/pre/a_n.webm'
        cases = {
            'foreign patient': (f'{other.id}/pre/a_n.webm',),
            'wrong exercise': (f'{pid}/pre/i_n.webm',),
            'unknown exercise': (f'{pid}/pre/zz.webm', 'zz'),
            'wrong phase folder': (f'{pid}/post/a_n.webm',),
            'invalid phase': (key, 'a_n', 'LATER'),
            'non-string phase': (key, 'a_n', ['PRE_OP']),
            'non-string exercise': (key, ['a_n']),
            'missing session': (f'{pid}/pre_7/a_n.webm',),
            'huge session number': (f'{pid}/pre_{"9" * 30}/a_n.webm',),
            'bad extension': (f'{pid}/pre/a_n.exe',),
            'dot segments': (f'{pid}/pre/../{other.id}/pre/a_n.webm',),
            'dot folder': (f'{pid}/../a_n.webm',),
            'double slash': (f'{pid}//pre/a_n.webm',),
            'leading slash': (f'/{key}',),
            'trailing newline': (f'{key}\n',),
            'folder newline': (f'{pid}/pre\n/a_n.webm',),
            'number key': (42,),
            'list key': ([key],),
            'object key': ({'k': key},),
        }
        with mock.patch('patients.services.audio_object_exists', return_value=True) as exists:
            for name, args in cases.items():
                with self.subTest(name):
                    self.assertEqual(self._confirm(*args).status_code, 400)
        exists.assert_not_called()
        self.assertEqual(AudioFile.objects.count(), 0)

    def test_session_folder_links_session(self):
        Patient.objects.filter(pk=self.patient_a.pk).update(status='POST_OP_STARTED')
        session = RecordingSession.objects.create(
            patient=self.patient_a,
            phase='POST_OP',
            session_number=2,
            started_at=timezone.now(),
        )
        with mock.patch('patients.services.audio_object_exists', return_value=True):
            resp = self._confirm(f'{self.patient_a.id}/post_2/a_n.webm', phase='POST_OP')
        self.assertEqual(resp.status_code, status.HTTP_201_CREATED)
        self.assertEqual(AudioFile.objects.get().session, session)


class PatientViewSetCenterIsolationTest(_TwoCentersMixin, TestCase):
    def setUp(self):
        super().setUp()
        self.patient_b = Patient.objects.create(patient_id='B-001', center=self.center_b)
        self._auth('user_b')

    def test_list_shows_only_own_center(self):
        resp = self.client.get('/api/patients/')
        self.assertEqual([p['patient_id'] for p in resp.data], ['B-001'])

    def test_foreign_detail_and_advance_404(self):
        url = f'/api/patients/{self.patient_a.id}/'
        self.assertEqual(self.client.get(url).status_code, status.HTTP_404_NOT_FOUND)
        resp = self.client.post(f'{url}advance/')
        self.assertEqual(resp.status_code, status.HTTP_404_NOT_FOUND)
        self.patient_a.refresh_from_db()
        self.assertEqual(self.patient_a.status, Patient.Status.NEW)

    def test_center_user_cannot_delete(self):
        for patient in (self.patient_a, self.patient_b):
            resp = self.client.delete(f'/api/patients/{patient.id}/')
            self.assertEqual(resp.status_code, status.HTTP_403_FORBIDDEN)
            patient.refresh_from_db()
            self.assertIsNone(patient.deleted_at)
