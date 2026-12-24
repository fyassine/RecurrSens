"""Center codes, automatic patient numbering and patient creation."""

import threading
from unittest import mock, skipUnless

from django.contrib.auth.models import User
from django.core.exceptions import ValidationError
from django.db import IntegrityError, connection
from django.test import TestCase, TransactionTestCase
from rest_framework import status
from rest_framework.test import APIClient

from patients import services
from patients.models import Center, Patient, UserProfile

DUPLICATE = services.DUPLICATE_PATIENT_ID_MESSAGE


def _client(user):
    client = APIClient()
    client.force_authenticate(user)
    return client


def _user(username, center, role='CENTER_USER'):
    user = User.objects.create_user(username)
    UserProfile.objects.create(user=user, role=role, center=center)
    return user


class CenterCodeTest(TestCase):
    def test_code_is_normalised_and_blank_stored_as_null(self):
        center = Center.objects.create(name='A', code=' ab1 ')
        self.assertEqual(center.code, 'AB1')
        for name in ('B', 'C'):
            Center.objects.create(name=name, code='')
        self.assertEqual(Center.objects.filter(name__in='BC', code=None).count(), 2)

    def test_validation(self):
        center = Center(name='A', code='ab')
        center.full_clean()
        self.assertEqual(center.code, 'AB')
        for bad in ('A', 'A_B', 'ABCDEFGHIJK', 'Ä1'):
            with self.subTest(bad), self.assertRaises(ValidationError):
                Center(name='X', code=bad).full_clean()


class CreatePatientServiceTest(TestCase):
    def setUp(self):
        self.center = Center.objects.create(name='Leipzig', code='LEI')

    def test_sequence_per_center(self):
        other = Center.objects.create(name='Bonn', code='BN')
        ids = [services.create_patient(c).patient_id for c in (self.center, self.center, other)]
        self.assertEqual(ids, ['LEI_001', 'LEI_002', 'BN_001'])

    def test_continues_after_highest_existing_including_deleted_and_foreign(self):
        other = Center.objects.create(name='Bonn', code='BN')
        Patient.objects.create(patient_id='LEI_041', center=other)
        Patient.objects.create(
            patient_id='LEI_007', center=self.center, deleted_at='2026-01-01T00:00:00Z'
        )
        Patient.objects.create(patient_id='LEI_999x', center=self.center)
        Patient.objects.create(patient_id=f'LEI_{"9" * 20}', center=self.center)
        self.assertEqual(services.create_patient(self.center).patient_id, 'LEI_042')

    def test_number_is_not_reused_after_hard_delete(self):
        services.create_patient(self.center).delete()
        self.assertEqual(services.create_patient(self.center).patient_id, 'LEI_002')

    def test_start_post_op(self):
        patient = services.create_patient(self.center, start_post_op=True)
        self.assertEqual(patient.status, Patient.Status.POST_OP_STARTED)
        self.assertEqual(patient.sessions.count(), 3)  # POD 1, 2 and 7

    def test_integrity_error_becomes_duplicate_message(self):
        Patient.objects.create(patient_id='X-1')
        with (
            mock.patch('patients.services.validate_manual_patient_id'),
            self.assertRaises(ValidationError) as ctx,
        ):
            services.create_patient(self.center, 'X-1')
        self.assertEqual(ctx.exception.message_dict, {'patient_id': [DUPLICATE]})

    def test_unrelated_integrity_error_is_not_swallowed(self):
        with (
            mock.patch.object(Patient.objects, 'create', side_effect=IntegrityError('boom')),
            self.assertRaises(IntegrityError),
        ):
            services.create_patient(self.center, 'X-2')


class CreatePatientAPITest(TestCase):
    def setUp(self):
        self.center = Center.objects.create(name='Leipzig', code='LEI')
        self.plain = Center.objects.create(name='Ohne')
        self.boss = _client(User.objects.create_superuser('boss'))
        self.coded = _client(_user('coded', self.center))
        self.uncoded = _client(_user('uncoded', self.plain))

    def _create(self, client, **data):
        return client.post('/api/patients/', data, format='json')

    def test_super_admin_must_choose_a_center(self):
        for data in ({}, {'center': ''}, {'center': 'nope'}, {'center': 7}):
            with self.subTest(data=data):
                resp = self._create(self.boss, **data)
                self.assertEqual(resp.status_code, status.HTTP_400_BAD_REQUEST)
                self.assertIn('center', resp.data)
        self.assertEqual(Patient.objects.count(), 0)

    def test_super_admin_auto_and_manual(self):
        resp = self._create(self.boss, center=str(self.center.id))
        self.assertEqual(resp.status_code, status.HTTP_201_CREATED)
        self.assertEqual(resp.data['patient_id'], 'LEI_001')
        self.assertEqual(str(resp.data['center']), str(self.center.id))
        self.assertIn('id', resp.data)
        resp = self._create(self.boss, center=str(self.center.id), patient_id=' hand ')
        self.assertEqual(resp.data['patient_id'], 'hand')

    def test_blank_id_without_code(self):
        resp = self._create(self.uncoded)
        self.assertEqual(resp.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(resp.data['patient_id'], [services.MISSING_CENTER_CODE_MESSAGE])

    def test_center_user_always_uses_own_center(self):
        resp = self._create(self.coded, center=str(self.plain.id))
        self.assertEqual(resp.data['patient_id'], 'LEI_001')
        self.assertEqual(Patient.objects.get().center, self.center)
        resp = self._create(self.uncoded, center='garbage', patient_id='P1')
        self.assertEqual(resp.status_code, status.HTTP_201_CREATED)
        self.assertEqual(Patient.objects.get(patient_id='P1').center, self.plain)

    def test_center_user_with_code_cannot_choose_id(self):
        resp = self._create(self.coded, patient_id='MINE')
        self.assertEqual(resp.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(Patient.objects.count(), 0)

    def test_center_user_without_center_is_forbidden(self):
        resp = self._create(_client(_user('lost', None)), patient_id='P1')
        self.assertEqual(resp.status_code, status.HTTP_403_FORBIDDEN)
        self.assertIn('kein Zentrum', resp.data['detail'])

    def test_foreign_prefix_rejected_on_create_and_rename(self):
        resp = self._create(self.uncoded, patient_id='LEI_5')
        self.assertEqual(resp.status_code, status.HTTP_400_BAD_REQUEST)
        patient = Patient.objects.create(patient_id='P1', center=self.plain)
        url = f'/api/patients/{patient.id}/'
        resp = self.boss.patch(url, {'patient_id': 'LEI_5'}, format='json')
        self.assertEqual(resp.status_code, status.HTTP_400_BAD_REQUEST)
        # Own prefix is fine.
        own = Patient.objects.create(patient_id='P2', center=self.center)
        resp = self.boss.patch(f'/api/patients/{own.id}/', {'patient_id': 'LEI_5'}, format='json')
        self.assertEqual(resp.status_code, status.HTTP_200_OK)

    def test_unchanged_id_is_not_rechecked(self):
        patient = Patient.objects.create(patient_id='LEI_9', center=self.plain)
        resp = self.boss.patch(
            f'/api/patients/{patient.id}/', {'patient_id': 'LEI_9'}, format='json'
        )
        self.assertEqual(resp.status_code, status.HTTP_200_OK)

    def test_duplicate_message_is_neutral(self):
        Patient.objects.create(patient_id='TAKEN', center=self.center)
        other = Patient.objects.create(patient_id='P1', center=self.plain)
        responses = [
            self._create(self.uncoded, patient_id='TAKEN'),
            self._create(self.boss, center=str(self.center.id), patient_id='TAKEN'),
            self.boss.patch(
                f'/api/patients/{other.id}/', {'patient_id': 'TAKEN'}, format='json'
            ),
        ]
        for resp in responses:
            self.assertEqual(resp.status_code, status.HTTP_400_BAD_REQUEST)
            self.assertEqual(resp.data['patient_id'], [DUPLICATE])

    def test_center_fields_in_list_and_detail(self):
        patient = Patient.objects.create(patient_id='P1', center=self.center)
        legacy = Patient.objects.create(patient_id='P0')
        rows = {row['patient_id']: row for row in self.boss.get('/api/patients/').data}
        self.assertEqual(rows['P1']['center_code'], 'LEI')
        self.assertEqual(rows['P1']['center_name'], 'Leipzig')
        self.assertIsNone(rows[legacy.patient_id]['center_name'])
        detail = self.boss.get(f'/api/patients/{patient.id}/').data
        self.assertEqual(detail['center'], self.center.id)
        self.assertEqual(detail['center_code'], 'LEI')

    def test_centers_endpoint_is_super_admin_only(self):
        resp = self.boss.get('/api/centers/')
        self.assertIn(
            {'id': str(self.center.id), 'name': 'Leipzig', 'code': 'LEI'},
            [dict(row) for row in resp.data],
        )
        self.assertEqual(self.coded.get('/api/centers/').status_code, 403)
        self.assertEqual(APIClient().get('/api/centers/').status_code, 401)

    def test_me_contains_center_code(self):
        for url in ('/api/me/', '/api/me/account/'):
            self.assertEqual(self.coded.get(url).data['center_code'], 'LEI')


@skipUnless(connection.vendor == 'postgresql', 'needs real row locks')
class ConcurrentNumberingTest(TransactionTestCase):
    def test_parallel_creations_get_distinct_consecutive_numbers(self):
        center = Center.objects.create(name='Leipzig', code='LEI')
        count = 8
        barrier = threading.Barrier(count)
        results, errors = [], []

        def create():
            try:
                barrier.wait(timeout=10)
                results.append(services.create_patient(center).patient_id)
            except Exception as e:  # reported by the assertion below
                errors.append(e)
            finally:
                connection.close()

        threads = [threading.Thread(target=create) for _ in range(count)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(timeout=30)

        self.assertEqual(errors, [])
        self.assertEqual(sorted(results), [f'LEI_{n:03d}' for n in range(1, count + 1)])
