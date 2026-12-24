"""Roles: center isolation, access without a profile, edit/overwrite rules, Django admin."""

from unittest import mock

from django.conf import settings
from django.contrib import admin
from django.contrib.auth.models import Permission, User
from django.core.cache import cache
from django.core.exceptions import ValidationError
from django.core.files.uploadedfile import SimpleUploadedFile
from django.db import connection
from django.db.migrations.executor import MigrationExecutor
from django.test import TestCase, TransactionTestCase
from rest_framework import status
from rest_framework.test import APIClient
from rest_framework_simplejwt.tokens import AccessToken

from patients import services
from patients.models import (
    AudioFile,
    Center,
    Exercise,
    Patient,
    PatientAuditLog,
    RecordingSession,
    UserProfile,
)


class _Base(TestCase):
    def setUp(self):
        cache.clear()  # upload throttle counters persist across tests
        self.center_a = Center.objects.create(name='A')
        self.center_b = Center.objects.create(name='B')
        self.user_a = self._user('user_a', 'CENTER_USER', self.center_a)
        self.user_b = self._user('user_b', 'CENTER_USER', self.center_b)
        self.boss = self._user('chef', 'SUPER_ADMIN', None)
        self.nobody = User.objects.create_user('nobody', password='pw')
        self.patient = Patient.objects.create(patient_id='A-1', center=self.center_a)
        for order, exercise_id in enumerate(('a_n', 'i_n')):
            Exercise.objects.create(
                exercise_id=exercise_id, title=exercise_id, description='x', order=order
            )
        self.s3 = {}
        for name, kwargs in (
            ('upload_audio_to_s3', {}),
            ('delete_audio_from_s3', {}),
            ('move_audio_in_s3', {'return_value': True}),
            ('audio_object_exists', {'return_value': True}),
            ('generate_presigned_upload_url', {'return_value': 'http://s3/put'}),
            ('generate_presigned_download_url', {'return_value': 'http://s3/get'}),
        ):
            patcher = mock.patch(f'patients.services.{name}', **kwargs)
            self.s3[name] = patcher.start()
            self.addCleanup(patcher.stop)

    def _user(self, username, role, center):
        user = User.objects.create_user(username, password='pw')
        UserProfile.objects.create(user=user, role=role, center=center)
        return user

    def _client(self, user=None):
        """A client with a real JWT; anonymous (the patient link) without *user*."""
        client = APIClient()
        if user:
            token = client.post(
                '/api/auth/token/', {'username': user.username, 'password': 'pw'}
            ).data['access']
            client.credentials(HTTP_AUTHORIZATION=f'Bearer {token}')
        return client

    def _audio(self, exercise_id='a_n', session=None, patient=None, key=None):
        patient = patient or self.patient
        folder = f'pre_{session.session_number}' if session else 'pre'
        return AudioFile.objects.create(
            patient=patient,
            session=session,
            exercise_id=exercise_id,
            phase='PRE_OP',
            storage_key=key or f'{patient.id}/{folder}/{exercise_id}.webm',
        )

    def _upload(self, user, exercise_id='a_n', **extra):
        webm = SimpleUploadedFile('a.webm', b'\x1a\x45\xdf\xa3' + b'0' * 32)
        return self._client(user).post(
            f'/api/p/{self.patient.id}/audio/upload/',
            {'file': webm, 'exerciseId': exercise_id, **extra},
        )


class CenterIsolationTest(_Base):
    def test_other_center_cannot_read_or_change(self):
        audio = self._audio()
        client = self._client(self.user_b)
        base = f'/api/patients/{self.patient.id}/'
        self.assertEqual(client.get('/api/patients/').data, [])
        responses = [
            client.get(base),
            client.patch(base, {'pre_op_date': '2026-01-01T00:00:00Z'}, format='json'),
            client.patch(base, {'patient_id': 'stolen'}, format='json'),
            client.get(f'{base}activity/'),
            client.get(f'{base}pdf/'),
            client.get(f'/api/audio/{audio.id}/stream-url/'),
            client.get(f'/api/audio/{audio.id}/url/'),
            client.patch(f'/api/audio/{audio.id}/reassign/', {'phase': 'POST_OP'}),
        ]
        self.assertEqual([r.status_code for r in responses], [404] * len(responses))
        self.patient.refresh_from_db()
        self.assertIsNone(self.patient.pre_op_date)
        self.assertEqual(self.patient.patient_id, 'A-1')

    def test_own_center_can_read(self):
        audio = self._audio()
        client = self._client(self.user_a)
        self.assertEqual(len(client.get('/api/patients/').data), 1)
        self.assertEqual(client.get(f'/api/audio/{audio.id}/url/').status_code, 200)


class NoRoleTest(_Base):
    def test_user_without_profile_gets_nothing(self):
        audio = self._audio()
        client = self._client(self.nobody)
        base = f'/api/patients/{self.patient.id}/'
        responses = [
            client.get('/api/patients/'),
            client.get(base),
            client.post('/api/patients/', {'patient_id': 'X'}),
            client.delete(base),
            client.get('/api/export/'),
            client.get('/api/centers/'),
            client.get(f'/api/audio/{audio.id}/stream-url/'),
            client.get(f'/api/audio/{audio.id}/url/'),
            client.patch(f'/api/audio/{audio.id}/reassign/', {'phase': 'POST_OP'}),
        ]
        self.assertEqual([r.status_code for r in responses], [403] * len(responses))
        self.assertTrue(responses[0].data['detail'].startswith('Ihrem Benutzerkonto'))
        self.assertEqual(self._upload(self.nobody, 'i_n').status_code, 404)
        self.assertEqual(Patient.objects.count(), 1)

    def test_me_reports_null_role_in_body_and_token(self):
        client = self._client(self.nobody)
        for url in ('/api/me/', '/api/me/account/'):
            resp = client.get(url)
            self.assertEqual(resp.status_code, 200)
            self.assertIsNone(resp.data['role'])
        token = client.post('/api/auth/token/', {'username': 'nobody', 'password': 'pw'})
        self.assertIsNone(AccessToken(token.data['access'])['role'])

    def test_superuser_is_super_admin_whatever_the_profile_says(self):
        user = User.objects.create_superuser('root', password='pw')
        UserProfile.objects.create(user=user, role='CENTER_USER', center=self.center_b)
        client = self._client(user)
        self.assertEqual(client.get('/api/me/').data['role'], 'SUPER_ADMIN')
        self.assertEqual(len(client.get('/api/patients/').data), 1)

    def test_unknown_role_is_restricted(self):
        UserProfile.objects.filter(user=self.user_b).update(role='SOMETHING')
        user = User.objects.get(pk=self.user_b.pk)
        client = self._client(user)
        self.assertEqual(client.get('/api/patients/').data, [])
        resp = client.delete(f'/api/patients/{self.patient.id}/')
        self.assertEqual(resp.status_code, 403)

    def test_center_user_profile_needs_a_center(self):
        profile = UserProfile(user=self.nobody)
        self.assertEqual(profile.role, 'CENTER_USER')
        with self.assertRaises(ValidationError):
            profile.full_clean()
        UserProfile(user=self.nobody, role='SUPER_ADMIN').full_clean()


class PatientEditRightsTest(_Base):
    def _url(self):
        return f'/api/patients/{self.patient.id}/'

    def test_center_user_may_change_operation_dates_only(self):
        client = self._client(self.user_a)
        resp = client.patch(
            self._url(), {'post_op_date': '2026-02-01T00:00:00Z'}, format='json'
        )
        self.assertEqual(resp.status_code, 200)
        for data in (
            {'patient_id': 'X'},
            {'status': 'POST_OP_DONE'},
            {'pre_op_date': '2026-01-01T00:00:00Z', 'created_at': '2020-01-01T00:00:00Z'},
        ):
            for method in (client.patch, client.put):
                with self.subTest(data=data, method=method.__name__):
                    resp = method(self._url(), data, format='json')
                    self.assertEqual(resp.status_code, 403)
                    self.assertIn('Prä-OP', resp.data['detail'])
        self.patient.refresh_from_db()
        self.assertEqual(self.patient.patient_id, 'A-1')
        self.assertEqual(self.patient.status, 'NEW')
        self.assertIsNone(self.patient.pre_op_date)
        self.assertIsNotNone(self.patient.post_op_date)

    def test_super_admin_may_change_more(self):
        resp = self._client(self.boss).patch(self._url(), {'patient_id': 'X'}, format='json')
        self.assertEqual(resp.status_code, 200)

    def test_center_user_sessions_and_advance_stay_allowed(self):
        Patient.objects.filter(pk=self.patient.pk).update(status='PRE_OP_DONE')
        client = self._client(self.user_a)
        resp = client.post(f'{self._url()}sessions/', {'visit_type': 'FURTHER'})
        self.assertEqual(resp.status_code, 201)
        resp = client.patch(
            f'{self._url()}sessions/{resp.data["id"]}/',
            {'visit_date': '2026-03-01T00:00:00Z'},
            format='json',
        )
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(client.post(f'{self._url()}advance/').status_code, 200)


class OverwriteRulesTest(_Base):
    def setUp(self):
        super().setUp()
        # The open pre-op visit, which the patient link records into.
        self.visit = RecordingSession.objects.create(
            patient=self.patient, phase='PRE_OP', session_number=1
        )

    def _audio(self, exercise_id='a_n', session=None, **kwargs):
        return super()._audio(exercise_id, session or self.visit, **kwargs)

    def test_upload(self):
        self.assertEqual(self._upload(self.user_a).status_code, 201)
        original = AudioFile.objects.get()
        self.s3['upload_audio_to_s3'].reset_mock()

        resp = self._upload(self.user_a)
        self.assertEqual(resp.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(resp.data['error'], services.RECORDING_EXISTS_MESSAGE)
        self.s3['upload_audio_to_s3'].assert_not_called()
        self.assertEqual(AudioFile.objects.get().pk, original.pk)

        for user in (self.boss, None):
            self.assertEqual(self._upload(user).status_code, 201)
            self.assertEqual(AudioFile.objects.count(), 1)

    def test_upload_refused_when_only_the_storage_key_is_taken(self):
        self._audio('i_n', key=f'{self.patient.id}/pre_1/a_n.webm')
        self.assertEqual(self._upload(self.user_a).status_code, 409)
        self.s3['upload_audio_to_s3'].assert_not_called()

    def test_presign_and_confirm(self):
        self._audio()
        base = f'/api/p/{self.patient.id}/audio'
        body = {
            'storage_key': f'{self.patient.id}/pre_1/a_n.webm',
            'exerciseId': 'a_n',
            'phase': 'PRE_OP',
        }
        center = self._client(self.user_a)
        for path in ('presign', 'confirm'):
            resp = center.post(f'{base}/{path}/', body, format='json')
            self.assertEqual(resp.status_code, 409)
        self.s3['generate_presigned_upload_url'].assert_not_called()
        self.assertEqual(AudioFile.objects.count(), 1)
        for user in (self.boss, None):
            client = self._client(user)
            self.assertEqual(client.post(f'{base}/presign/', body).status_code, 200)
            self.assertEqual(client.post(f'{base}/confirm/', body).status_code, 201)

    def test_failed_replacement_keeps_the_old_record_and_object(self):
        old = self._audio()
        with mock.patch.object(AudioFile.objects, 'create', side_effect=RuntimeError('db')):
            self.assertEqual(self._upload(self.boss).status_code, 500)
        self.assertEqual(AudioFile.objects.get().pk, old.pk)
        self.s3['delete_audio_from_s3'].assert_not_called()

    def test_failed_first_upload_is_cleaned_up(self):
        with mock.patch.object(AudioFile.objects, 'create', side_effect=RuntimeError('db')):
            self.assertEqual(self._upload(None).status_code, 500)
        self.s3['delete_audio_from_s3'].assert_called_once()

    def test_audit_names_staff_or_patient(self):
        self._upload(None)
        self._upload(self.boss)
        logs = PatientAuditLog.objects.filter(patient=self.patient)
        upload = logs.filter(event_type='upload').order_by('created_at').last()
        deleted = logs.get(event_type='delete')
        for entry in (upload, deleted):
            self.assertEqual((entry.actor, entry.actor_name), ('admin', 'chef'))
        first = logs.filter(event_type='upload').order_by('created_at').first()
        self.assertEqual(first.actor, 'patient')

    def test_reassign_onto_an_occupied_slot_is_refused_for_everyone(self):
        first = self.visit
        second = RecordingSession.objects.create(
            patient=self.patient, phase='PRE_OP', session_number=2
        )
        audio = self._audio(session=first)
        self._audio(session=second)
        url = f'/api/audio/{audio.id}/reassign/'
        for user in (self.boss, self.user_a):
            resp = self._client(user).patch(
                url, {'phase': 'PRE_OP', 'session': str(second.id)}, format='json'
            )
            self.assertEqual(resp.status_code, 409)
            self.assertEqual(resp.data['error'], services.TARGET_OCCUPIED_MESSAGE)
        self.s3['move_audio_in_s3'].assert_not_called()

    def test_reassign_to_an_empty_slot(self):
        audio = self._audio()
        for user, phase in ((self.user_a, 'POST_OP'), (self.boss, 'PRE_OP')):
            resp = self._client(user).patch(
                f'/api/audio/{audio.id}/reassign/', {'phase': phase}, format='json'
            )
            self.assertEqual(resp.status_code, 200)

    def test_malformed_session_id(self):
        audio = self._audio()
        for bad in ('nope', '123'):
            self.assertEqual(self._upload(self.boss, 'i_n', session_id=bad).status_code, 400)
            resp = self._client(self.boss).patch(
                f'/api/audio/{audio.id}/reassign/',
                {'phase': 'PRE_OP', 'session': bad},
                format='json',
            )
            self.assertEqual(resp.status_code, 400)
        resp = self._client(self.boss).patch(
            f'/api/patients/{self.patient.id}/sessions/nope/', {}, format='json'
        )
        self.assertEqual(resp.status_code, 404)


class DjangoAdminAccessTest(_Base):
    def test_center_staff_with_all_permissions_is_locked_out(self):
        self.user_a.is_staff = True
        self.user_a.save()
        self.user_a.user_permissions.set(Permission.objects.all())
        audio = self._audio()
        self.client.force_login(self.user_a)

        for url in (
            '/admin/',
            '/admin/patients/patient/',
            f'/admin/patients/patient/{self.patient.id}/change/',
            f'/admin/patients/audiofile/{audio.id}/delete/',
            '/admin/auth/user/',
            '/admin/django_celery_beat/periodictask/',
        ):
            with self.subTest(url=url):
                resp = self.client.get(url)
                self.assertEqual(resp.status_code, 302)
                self.assertIn('/admin/login/', resp['Location'])
        self.client.post(f'/admin/patients/patient/{self.patient.id}/delete/', {'post': 'yes'})
        self.client.post(
            '/admin/patients/patient/',
            {'action': 'soft_delete_patients', '_selected_action': [str(self.patient.id)]},
        )
        self.patient.refresh_from_db()
        self.assertIsNone(self.patient.deleted_at)
        self.assertTrue(AudioFile.objects.filter(pk=audio.pk).exists())

    def test_staff_without_profile_is_locked_out(self):
        self.nobody.is_staff = True
        self.nobody.save()
        self.client.force_login(self.nobody)
        self.assertEqual(self.client.get('/admin/').status_code, 302)

    def test_superuser_and_staff_super_admin_get_in(self):
        self.boss.is_staff = True
        self.boss.save()
        for user in (self.boss, User.objects.create_superuser('root')):
            self.client.force_login(user)
            self.assertContains(self.client.get('/admin/'), 'Recurrensparese Diagnose')
        for url in (
            '/admin/patients/patient/',
            '/admin/patients/center/',
            '/admin/django_celery_beat/periodictask/',
        ):
            self.assertEqual(self.client.get(url).status_code, 200)
        self.assertEqual(type(admin.site._wrapped).__name__, 'RoleAdminSite')
        self.assertIn('config.apps.RecurrsensAdminConfig', settings.INSTALLED_APPS)


class ProfileBackfillMigrationTest(TransactionTestCase):
    def test_users_without_profile_become_super_admin(self):
        executor = MigrationExecutor(connection)
        leaves = executor.loader.graph.leaf_nodes()
        executor.migrate([('patients', '0017_center_code_numbering')])
        self.addCleanup(lambda: MigrationExecutor(connection).migrate(leaves))

        center = Center.objects.create(name='Keep')
        legacy = User.objects.create_user('legacy')
        kept = User.objects.create_user('kept')
        UserProfile.objects.create(user=kept, role='CENTER_USER', center=center)

        executor = MigrationExecutor(connection)
        executor.loader.build_graph()
        executor.migrate([('patients', '0018_require_profile_for_access')])

        profile = UserProfile.objects.get(user=legacy)
        self.assertEqual((profile.role, profile.center), ('SUPER_ADMIN', None))
        profile = UserProfile.objects.get(user=kept)
        self.assertEqual((profile.role, profile.center), ('CENTER_USER', center))
