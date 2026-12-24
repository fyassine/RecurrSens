"""Visit schedule: the post-op chain, the patient link's limits and the staff actions."""

import csv
import io
import threading
import zipfile
from datetime import date, datetime
from unittest import mock
from zoneinfo import ZoneInfo

from django.contrib.auth.models import User
from django.core.cache import cache
from django.core.files.uploadedfile import SimpleUploadedFile
from django.core.management import call_command
from django.db import connection
from django.test import TestCase, TransactionTestCase, skipUnlessDBFeature
from rest_framework.test import APIClient

from patients import schedule, services
from patients.models import (
    AudioFile,
    Center,
    Exercise,
    ExerciseSkip,
    Patient,
    PatientAuditLog,
    PatientFeedback,
    RecordingSession,
    UserProfile,
)
from patients.tasks import run_inference_task

BERLIN = ZoneInfo('Europe/Berlin')
WEBM = b'\x1a\x45\xdf\xa3' + b'0' * 32


class Clock:
    """Freezes django.utils.timezone.now at a Berlin wall-clock time."""

    def __init__(self, test):
        self.now = None
        self.set(2027, 1, 11)
        patcher = mock.patch('django.utils.timezone.now', side_effect=lambda: self.now)
        patcher.start()
        test.addCleanup(patcher.stop)

    def set(self, year, month, day, hour=10, minute=0):
        self.now = datetime(year, month, day, hour, minute, tzinfo=BERLIN).astimezone(
            ZoneInfo('UTC')
        )

    def day(self, day, hour=10, minute=0):
        """A day of January 2027."""
        self.set(2027, 1, day, hour, minute)


def jan(day):
    return date(2027, 1, day)


class _Base(TestCase):
    def setUp(self):
        cache.clear()
        self.clock = Clock(self)
        self.center = Center.objects.create(name='A', code='AA')
        self.other_center = Center.objects.create(name='B', code='BB')
        for order, exercise_id in enumerate(('a_n', 'i_n')):
            Exercise.objects.create(
                exercise_id=exercise_id, title=exercise_id, description='x', order=order
            )
        for name, kwargs in (
            ('upload_audio_to_s3', {}),
            ('delete_audio_from_s3', {}),
            ('audio_object_exists', {'return_value': True}),
            ('generate_presigned_upload_url', {'return_value': 'http://s3/put'}),
        ):
            patcher = mock.patch(f'patients.services.{name}', **kwargs)
            patcher.start()
            self.addCleanup(patcher.stop)
        patcher = mock.patch.object(run_inference_task, 'delay')
        self.inference = patcher.start()
        self.addCleanup(patcher.stop)

        self.boss = self._user('boss', 'SUPER_ADMIN', None)
        self.user = self._user('user_a', 'CENTER_USER', self.center)
        self.other_user = self._user('user_b', 'CENTER_USER', self.other_center)
        self.link = APIClient()
        self.staff = self._client(self.user)
        self.patient = services.create_patient(self.center)

    def _user(self, username, role, center):
        user = User.objects.create_user(username, password='pw')
        UserProfile.objects.create(user=user, role=role, center=center)
        return user

    def _client(self, user):
        client = APIClient()
        client.force_authenticate(user)
        return client

    # --- helpers ---

    def url(self, suffix='', patient=None):
        return f'/api/patients/{(patient or self.patient).pk}/{suffix}'

    def link_url(self, suffix='', patient=None):
        return f'/api/p/{(patient or self.patient).pk}/{suffix}'

    def public(self, patient=None):
        return self.link.get(self.link_url(patient=patient)).data

    def advance(self, patient=None):
        with self.captureOnCommitCallbacks(execute=True):
            return self.link.post(self.link_url('advance/', patient))

    def staff_post(self, suffix, data=None, client=None):
        with self.captureOnCommitCallbacks(execute=True):
            return (client or self.staff).post(self.url(suffix), data or {}, format='json')

    def upload(self, client=None, exercise_id='a_n', patient=None, **extra):
        payload = {
            'file': SimpleUploadedFile('a.webm', WEBM, content_type='audio/webm'),
            'exercise_id': exercise_id,
            **extra,
        }
        return (client or self.link).post(self.link_url('audio/upload/', patient), payload)

    def record_all(self):
        for exercise_id in ('a_n', 'i_n'):
            response = self.upload(exercise_id=exercise_id)
            self.assertEqual(response.status_code, 201, response.data)

    def visit(self, visit_type, patient=None):
        return RecordingSession.objects.get(
            patient=patient or self.patient, visit_type=visit_type
        )

    def dates(self, visit_type):
        v = self.visit(visit_type)
        return v.planned_date, v.window_start, v.window_end

    def status(self):
        return Patient.objects.get(pk=self.patient.pk).status

    def finish_pre_op(self):
        self.assertEqual(self.advance().status_code, 200)
        self.record_all()
        self.assertEqual(self.advance().status_code, 200)

    def release(self, day=12, patient=None):
        """Staff release post-op on *day* of January, which becomes POD 1."""
        self.clock.day(day)
        response = self.staff.post(self.url('release-post-op/', patient))
        self.assertEqual(response.status_code, 200, response.data)
        return response

    def run_visit(self):
        """Start the active visit, record everything, complete it."""
        response = self.advance()
        self.assertEqual(response.status_code, 200, response.data)
        self.record_all()
        response = self.advance()
        self.assertEqual(response.status_code, 200, response.data)
        return response

    def assertRefused(self, response, code):
        self.assertEqual(response.status_code, 409, response.data)
        self.assertEqual(response.data['code'], code)
        self.assertTrue(response.data['error'])


class ChainTest(_Base):
    def test_pre_op_to_feedback(self):
        data = self.public()
        self.assertEqual(data['status'], 'NEW')
        self.assertEqual(
            (data['visit']['visit_type'], data['visit']['label'], data['visit']['state']),
            ('PRE_OP', 'Prä-OP', 'OPEN'),
        )
        self.assertFalse(data['visit']['started'])

        self.finish_pre_op()
        self.assertEqual(self.status(), 'PRE_OP_DONE')

        # Nothing is planned until staff release it, however long surgery takes.
        self.clock.day(12)
        data = self.public()
        self.assertIsNone(data['visit'])
        self.assertTrue(data['waiting_for_surgery'])
        self.assertEqual(data['completed_exercise_ids'], [])
        for _ in range(2):
            self.assertRefused(self.advance(), 'no_visit')
        self.assertEqual(self.status(), 'PRE_OP_DONE')

        self.release(12)
        self.assertFalse(self.public()['waiting_for_surgery'])
        self.assertEqual(self.dates('POD_1'), (jan(12), jan(12), jan(13)))
        self.assertEqual(self.dates('POD_2'), (jan(13), jan(13), jan(14)))
        self.assertEqual(self.dates('POD_7'), (jan(18), jan(17), jan(20)))
        self.assertEqual(self.advance().status_code, 200)
        self.assertEqual(self.status(), 'POST_OP_STARTED')
        self.assertRefused(self.advance(), 'incomplete')  # double tap
        self.assertEqual(self.upload().status_code, 201)
        self.assertRefused(self.advance(), 'incomplete')
        response = self.link.post(
            self.link_url('skips/'), {'phase': 'POST_OP', 'exercise_id': 'i_n'}, format='json'
        )
        self.assertEqual(response.status_code, 201)
        data = self.public()
        self.assertEqual(data['completed_exercise_ids'], ['a_n'])
        self.assertEqual(data['skipped_exercise_ids'], ['i_n'])
        response = self.advance()
        self.assertEqual(response.data['status'], 'POST_OP_DONE')
        self.assertEqual(self.dates('POD_2'), (jan(13), jan(13), jan(14)))
        self.assertRefused(self.advance(), 'too_early')

        self.clock.day(13)
        self.assertFalse(self.run_visit().data['feedback_due'])
        self.assertEqual(self.dates('POD_7'), (jan(18), jan(17), jan(20)))

        self.clock.day(17)
        feedback = {'phase': 'POST_OP', 'rating': 5}
        self.assertRefused(
            self.link.post(self.link_url('feedback/'), feedback), 'feedback_not_due'
        )
        response = self.run_visit()
        self.assertTrue(response.data['feedback_due'])
        self.assertIsNone(response.data['visit'])
        self.assertEqual(self.link.post(self.link_url('feedback/'), feedback).status_code, 201)
        self.assertRefused(
            self.link.post(self.link_url('feedback/'), feedback), 'feedback_exists'
        )
        self.assertFalse(self.public()['feedback_due'])
        self.assertEqual(PatientFeedback.objects.count(), 1)
        self.assertRefused(self.advance(), 'no_visit')
        self.assertEqual(RecordingSession.objects.filter(patient=self.patient).count(), 4)

    def test_late_visits_move_the_chain(self):
        self.finish_pre_op()
        self.release()
        self.clock.day(16)
        self.assertEqual(self.public()['visit']['state'], 'LATE')
        self.run_visit()
        pod1 = self.visit('POD_1')
        self.assertTrue(schedule.is_late(pod1))
        self.assertEqual(self.dates('POD_2'), (jan(17), jan(17), jan(18)))
        self.assertEqual(self.dates('POD_7'), (jan(22), jan(21), jan(24)))

        # POD 2 so late that POD 7 (from POD 1: Jan 22) would already be over.
        self.clock.day(30)
        self.run_visit()
        self.assertEqual(self.dates('POD_7'), (jan(31), jan(31), date(2027, 2, 2)))

    def test_completion_earlier_than_planned_never_opens_the_same_day(self):
        self.finish_pre_op()
        self.release(11)
        self.move('POD_1', '2027-01-14')
        self.staff_post('advance/')  # staff ignore the window
        self.staff_post('advance/')
        self.assertEqual(self.dates('POD_2'), (jan(12), jan(12), jan(13)))
        self.assertRefused(self.advance(), 'too_early')

    def move(self, visit_type, day, **body):
        url = f'sessions/{self.visit(visit_type).pk}/reschedule/'
        response = self.staff_post(url, {'planned_date': day, **body})
        self.assertEqual(response.status_code, 200, response.data)

    def test_release_rules(self):
        def release(client=None):
            return self.staff_post('release-post-op/', client=client).status_code

        def flags():
            row = self.staff.get('/api/patients/').data[0]
            return row['can_release_post_op'], row['waiting_for_surgery']

        self.assertEqual((release(), flags()), (400, (False, False)))  # pre-op not finished
        self.finish_pre_op()
        self.assertEqual(flags(), (True, True))
        self.assertIsNone(self.staff.get(self.url()).data['surgery_date'])
        self.assertEqual(release(self._client(self.other_user)), 404)
        self.assertEqual(release(self.link), 401)
        self.assertFalse(self.patient.sessions.filter(phase='POST_OP').exists())

        self.clock.day(25)  # surgery two weeks later: nothing was ever overdue
        response = self.staff_post('release-post-op/')
        self.assertEqual(response.data['surgery_date'], '2027-01-24')
        self.assertEqual(response.data['current_visit']['state'], 'OPEN')
        self.assertEqual((release(), flags()), (400, (False, False)))  # a second click
        self.assertEqual(self.patient.sessions.count(), 4)
        entry = PatientAuditLog.objects.get(event='Post-OP freigeschaltet')
        self.assertEqual(
            (entry.actor_name, entry.detail),
            ('user_a', 'POD 1: 25.01.2027, POD 2: 26.01.2027, POD 7: 31.01.2027'),
        )

    def _legacy(self):
        patient = Patient.objects.create(
            patient_id='LEG', status='POST_OP_STARTED', center=self.center
        )
        visit = RecordingSession.objects.create(
            patient=patient, phase='POST_OP', session_number=1, started_at=self.clock.now
        )
        return patient, visit

    def test_release_replaces_an_empty_visit_from_before_the_schedule(self):
        patient, old = self._legacy()
        self.assertFalse(self.staff.get(self.url(patient=patient)).data['waiting_for_surgery'])
        self.release(12, patient)
        old.refresh_from_db()
        self.assertIsNotNone(old.skipped_at)
        self.assertEqual(Patient.objects.get(pk=patient.pk).status, 'PRE_OP_DONE')
        self.assertEqual(self.public(patient)['visit']['label'], 'POD 1')

    def test_no_release_once_something_was_recorded_after_the_operation(self):
        patient, old = self._legacy()
        url = self.url('release-post-op/', patient)
        for session in (old, None):
            audio = AudioFile.objects.create(
                patient=patient, session=session, phase='POST_OP', exercise_id='a_n', storage_key='k'
            )
            self.assertEqual(self.staff.post(url).status_code, 400)
            audio.delete()
        RecordingSession.objects.filter(pk=old.pk).update(completed_at=self.clock.now)
        self.assertEqual(self.staff.post(url).status_code, 400)
        self.assertEqual(patient.sessions.count(), 1)

    def test_a_further_visit_does_not_block_the_release(self):
        self.finish_pre_op()
        self.staff_post('sessions/', {'visit_type': 'FURTHER'})
        data = self.staff.get(self.url()).data
        self.assertEqual((data['can_release_post_op'], data['waiting_for_surgery']), (True, False))
        self.run_visit()
        self.release(12)
        self.assertEqual(self.dates('POD_1')[0], jan(12))

    def test_dates_set_by_staff_stay(self):
        self.finish_pre_op()
        self.release(12)
        self.move('POD_7', '2027-01-25')
        self.move('POD_1', '2027-01-14')
        self.assertEqual(self.dates('POD_2')[0], jan(15))
        self.assertEqual(self.dates('POD_7')[0], jan(25))
        self.clock.day(14)
        self.run_visit()
        self.clock.day(15)
        self.run_visit()
        self.assertEqual(self.dates('POD_7'), (jan(25), jan(24), jan(27)))

    def test_skipping(self):
        self.finish_pre_op()
        self.release()
        pod1 = self.visit('POD_1')
        self.clock.day(20)  # the others keep their dates
        response = self.staff_post(f'sessions/{pod1.pk}/skip/')
        self.assertEqual((response.status_code, response.data['state']), (200, 'SKIPPED'))
        self.assertEqual(self.dates('POD_2'), (jan(13), jan(13), jan(14)))
        self.staff_post(f'sessions/{self.visit("POD_2").pk}/skip/')
        # POD 1 planned Jan 12 + 6
        self.assertEqual(self.dates('POD_7'), (jan(18), jan(17), jan(20)))
        self.staff_post(f'sessions/{self.visit("POD_7").pk}/skip/')
        self.assertEqual(self.patient.sessions.count(), 4)
        self.assertEqual(self.staff_post(f'sessions/{pod1.pk}/skip/').status_code, 400)
        self.assertFalse(self.public()['feedback_due'])
        self.inference.assert_called_once()  # the pre-op visit only
        run_inference_task.apply(args=[str(self.patient.pk), 'POST_OP', str(pod1.pk)])

    def test_skipping_the_started_visit_resets_the_status(self):
        self.finish_pre_op()
        self.release()
        self.advance()
        self.staff_post(f'sessions/{self.visit("POD_1").pk}/skip/')
        self.assertEqual(self.status(), 'PRE_OP_DONE')

    def test_moving(self):
        self.finish_pre_op()
        self.release()
        pod1 = self.visit('POD_1')
        self.advance()
        url = f'sessions/{pod1.pk}/reschedule/'
        self.assertEqual(self.staff_post(url, {'planned_date': '2027-01-11'}).status_code, 400)
        for body in ({}, {'planned_date': '2027-01-20', 'days_after': 15}):
            self.assertEqual(self.staff_post(url, body).status_code, 400)

        response = self.staff_post(url, {'planned_date': '2027-01-20'})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data['state'], 'PLANNED')
        self.assertIsNone(response.data['started_at'])
        self.assertEqual(self.dates('POD_1'), (jan(20), jan(20), jan(21)))
        self.assertEqual(self.dates('POD_2')[0], jan(21))
        self.assertEqual(self.dates('POD_7')[0], jan(26))
        self.assertEqual(self.status(), 'PRE_OP_DONE')
        self.assertRefused(self.advance(), 'too_early')

        self.staff_post(url, {'planned_date': '2027-01-14', 'days_before': 2, 'days_after': 3})
        self.assertEqual(self.dates('POD_1'), (jan(14), jan(12), jan(17)))

    def test_adding_visits(self):
        add = lambda **body: self.staff_post('sessions/', body)  # noqa: E731
        self.assertEqual(add(visit_type='FURTHER').status_code, 400)  # pre-op not finished
        self.finish_pre_op()
        self.release()
        self.move('POD_1', '2027-01-13')
        for body in (
            {'visit_type': 'POD_1'},  # exists
            {'visit_type': 'POD_7'},  # POD 1 is still open
            {'visit_type': 'PRE_OP'},
            {'visit_type': 'FURTHER', 'planned_date': '2027-01-11'},
            {},
        ):
            self.assertEqual(add(**body).status_code, 400, body)

        first = add(visit_type='FURTHER')
        second = add(visit_type='FURTHER', planned_date='2027-01-15')
        self.assertEqual(first.status_code, 201)
        self.assertEqual(
            [first.data['label'], second.data['label']],
            ['Weitere Aufnahme 1', 'Weitere Aufnahme 2'],
        )
        self.assertEqual(
            (first.data['planned_date'], first.data['window_start'], first.data['window_end']),
            ('2027-01-12', '2027-01-11', '2027-01-14'),
        )
        # Today's further visit comes before POD 1 (tomorrow); it schedules nothing.
        self.assertEqual(self.public()['visit']['label'], 'Weitere Aufnahme 1')
        self.run_visit()
        self.assertEqual(self.public()['visit']['label'], 'POD 1')
        self.assertEqual(self.patient.sessions.count(), 6)

    def test_no_earlier_pod_after_a_later_one(self):
        Patient.objects.filter(pk=self.patient.pk).update(status='PRE_OP_DONE')
        response = self.staff_post('sessions/', {'visit_type': 'POD_2'})
        self.assertEqual(response.status_code, 201)
        self.staff_post(f'sessions/{response.data["id"]}/skip/')
        self.assertEqual(self.dates('POD_7')[0], jan(16))  # no POD 1: Jan 11 - 1 + 6
        self.staff_post(f'sessions/{self.visit("POD_7").pk}/skip/')
        self.assertEqual(
            self.staff_post('sessions/', {'visit_type': 'POD_1'}).status_code, 400
        )

    def test_starting_post_op(self):
        expected = {
            'POD_1': (jan(11), jan(11), jan(12)),
            'POD_2': (jan(11), jan(11), jan(12)),
            'POD_7': (jan(11), jan(10), jan(13)),
        }
        for start_visit, dates in expected.items():
            with self.subTest(start_visit):
                response = self.staff.post(
                    '/api/patients/', {'start_post_op': True, 'start_visit': start_visit}
                )
                self.assertEqual(response.status_code, 201, response.data)
                patient = Patient.objects.get(pk=response.data['id'])
                visit = patient.sessions.get(session_number=1)
                self.assertEqual(
                    (visit.visit_type, visit.planned_date, visit.window_start, visit.window_end),
                    (start_visit, *dates),
                )
                self.assertIsNotNone(visit.started_at)
                self.assertEqual(patient.status, 'POST_OP_STARTED')
                self.assertEqual(self.public(patient)['visit']['started'], True)
        default = services.create_patient(self.center, start_post_op=True)
        self.assertEqual(
            list(default.sessions.order_by('session_number').values_list('visit_type', flat=True)),
            ['POD_1', 'POD_2', 'POD_7'],
        )

        # The chain counts from the start visit.
        self.patient = default
        self.record_all()
        self.advance()
        self.assertEqual(self.dates('POD_2')[0], jan(12))

    def test_post_op_date_is_set_once(self):
        self.finish_pre_op()
        self.release()
        self.run_visit()
        first = Patient.objects.get(pk=self.patient.pk).post_op_date
        self.clock.day(13)
        self.run_visit()
        self.assertEqual(Patient.objects.get(pk=self.patient.pk).post_op_date, first)

    def test_inference_gets_exactly_the_completed_visit(self):
        self.finish_pre_op()
        pre = self.visit('PRE_OP')
        self.inference.assert_called_once_with(str(self.patient.pk), 'PRE_OP', str(pre.pk))
        self.inference.reset_mock()
        self.release()
        further = self.staff_post('sessions/', {'visit_type': 'FURTHER'}).data
        pod1 = self.visit('POD_1')
        self.upload(self.staff, session_id=str(pod1.pk))
        response = self.staff_post(f'sessions/{pod1.pk}/complete/')
        self.assertEqual(response.status_code, 200)
        self.inference.assert_called_once_with(str(self.patient.pk), 'POST_OP', str(pod1.pk))
        self.assertIsNone(RecordingSession.objects.get(pk=further['id']).completed_at)

    def test_completing_by_staff(self):
        pre = self.visit('PRE_OP')
        url = f'sessions/{pre.pk}/complete/'
        self.assertEqual(self.staff_post(url).status_code, 400)  # nothing recorded
        self.upload(self.staff)
        response = self.staff_post(url)
        self.assertEqual((response.status_code, response.data['state']), (200, 'COMPLETED'))
        self.assertEqual(self.status(), 'PRE_OP_DONE')
        self.assertEqual(self.patient.sessions.count(), 1)
        self.assertEqual(self.staff_post(url).status_code, 400)
        missing = 'sessions/00000000-0000-0000-0000-000000000000/complete/'
        self.assertEqual(self.staff_post(missing).status_code, 404)
        entry = PatientAuditLog.objects.get(event='Termin abgeschlossen')
        self.assertEqual((entry.actor_name, entry.detail), ('user_a', 'Prä-OP'))

    def test_staff_cannot_set_the_status(self):
        for value, expected in (('NEW', 200), ('PRE_OP_DONE', 400)):
            response = self._client(self.boss).patch(self.url(), {'status': value})
            self.assertEqual(response.status_code, expected)
        self.assertEqual(self.status(), 'NEW')


class PatientLinkTest(_Base):
    def _requests(self, session, phase, **extra):
        """Upload, presign, confirm and skip aimed at *session* and *phase*."""
        folder = 'pre' if phase == 'PRE_OP' else 'post'
        yield 'upload', self.upload(phase=phase, **extra)
        yield 'presign', self.link.post(
            self.link_url('audio/presign/'),
            {'exerciseId': 'a_n', 'phase': phase, **extra},
            format='json',
        )
        yield 'confirm', self.link.post(
            self.link_url('audio/confirm/'),
            {
                'storage_key': f'{self.patient.pk}/{folder}_{session.session_number}/a_n.webm',
                'exerciseId': 'a_n',
                'phase': phase,
                **extra,
            },
            format='json',
        )
        yield 'skips', self.link.post(
            self.link_url('skips/'), {'phase': phase, 'exercise_id': 'i_n', **extra}, format='json'
        )

    def assertNothingWritten(self):
        self.assertFalse(AudioFile.objects.filter(phase='POST_OP').exists())
        self.assertFalse(ExerciseSkip.objects.filter(phase='POST_OP').exists())

    def test_too_early_not_started_and_nothing_open(self):
        self.finish_pre_op()
        self.release()
        pod1 = self.visit('POD_1')
        self.clock.day(11)
        for name, response in self._requests(pod1, 'POST_OP'):
            with self.subTest(name):
                self.assertRefused(response, 'too_early')
        self.clock.day(12)
        for name, response in self._requests(pod1, 'POST_OP'):
            with self.subTest(name):
                self.assertRefused(response, 'not_started')
        self.patient.sessions.filter(phase='POST_OP').update(skipped_at=self.clock.now)
        for name, response in self._requests(pod1, 'POST_OP'):
            with self.subTest(name):
                self.assertRefused(response, 'no_visit')
        self.assertNothingWritten()

    def test_other_visit_is_refused(self):
        self.finish_pre_op()
        pre = self.visit('PRE_OP')
        self.release()
        self.advance()
        for name, response in self._requests(pre, 'PRE_OP'):
            with self.subTest(name, by='phase'):
                self.assertRefused(response, 'wrong_visit')
        for name, response in self._requests(pre, 'POST_OP', session_id=str(pre.pk)):
            with self.subTest(name, by='session_id'):
                self.assertRefused(response, 'wrong_visit')
        self.assertNothingWritten()
        self.assertEqual(AudioFile.objects.count(), 2)

    def test_history_names_the_visit(self):
        self.finish_pre_op()
        self.release()
        self.advance()
        self.upload()
        AudioFile.objects.get(phase='POST_OP').delete()
        details = self.patient.audit_logs.filter(event_type__in=['upload', 'delete'])
        entries = [f'{e.event} {e.detail}' for e in details if 'POD 1' in e.detail]
        self.assertEqual(len(entries), 2, entries)

    def test_tab_left_open_from_an_earlier_visit_cannot_record(self):
        self.finish_pre_op()
        self.release()
        self.advance()
        old = self.public()['visit']['id']
        services.skip_visit(self.patient, old, 'staff')
        self.clock.day(13)
        self.advance()
        self.assertNotEqual(self.public()['visit']['id'], old)
        self.assertRefused(self.upload(session_id=old), 'wrong_visit')
        self.assertFalse(AudioFile.objects.filter(phase='POST_OP').exists())

    def test_malformed_session_id(self):
        pre = self.visit('PRE_OP')
        self.advance()
        for bad in ('nope', '123'):
            for name, response in self._requests(pre, 'PRE_OP', session_id=bad):
                with self.subTest(name, bad=bad):
                    self.assertEqual(response.status_code, 400)
        self.assertFalse(AudioFile.objects.exists())

    def test_confirm_retry_makes_one_row(self):
        self.advance()
        body = {
            'storage_key': f'{self.patient.pk}/pre_1/a_n.webm',
            'exerciseId': 'a_n',
            'phase': 'PRE_OP',
        }
        for _ in range(2):
            response = self.link.post(self.link_url('audio/confirm/'), body, format='json')
            self.assertEqual(response.status_code, 201)
        self.assertEqual(AudioFile.objects.count(), 1)

    def test_older_consented_patient_without_a_visit(self):
        patient = Patient.objects.create(patient_id='OLD', status='CONSENT_GIVEN')
        self.assertEqual(self.upload(patient=patient).status_code, 201)
        self.assertEqual(patient.sessions.get().visit_type, 'PRE_OP')

    def test_legacy_patient_has_nothing_until_staff_plans_it(self):
        patient = Patient.objects.create(
            patient_id='LEG', status='PRE_OP_DONE', center=self.center
        )
        self.assertIsNone(self.public(patient)['visit'])
        self.assertRefused(self.advance(patient), 'no_visit')
        self.assertRefused(self.upload(patient=patient), 'no_visit')
        self.assertEqual(self.staff.post(self.url('advance/', patient)).status_code, 400)
        response = self.staff.post(self.url('sessions/', patient), {'visit_type': 'POD_1'})
        self.assertEqual(response.status_code, 201)
        self.assertEqual(self.advance(patient).status_code, 200)


class BerlinDateTest(_Base):
    """Around midnight the Berlin day differs from the UTC day."""

    def _around_midnight(self, before, after):
        """POD 1 done at 23:59 on *before*: POD 2 opens at 00:01 on *after*."""
        self.clock.set(*before, 23, 59)
        self.finish_pre_op()
        services.release_post_op(self.patient, 'x')
        self.assertEqual(self.visit('POD_1').planned_date, date(*before))
        self.run_visit()
        self.assertEqual(self.visit('POD_2').planned_date, date(*after))
        self.assertRefused(self.advance(), 'too_early')
        self.clock.set(*after, 0, 1)
        self.assertEqual(self.public()['visit']['state'], 'OPEN')
        self.assertEqual(self.advance().status_code, 200)

    def test_winter(self):
        self._around_midnight((2027, 1, 11), (2027, 1, 12))
        self.clock.set(2027, 1, 13, 23, 59)
        self.assertEqual(self.public()['visit']['state'], 'OPEN')
        self.clock.set(2027, 1, 14, 0, 1)
        self.assertEqual(self.public()['visit']['state'], 'LATE')

    def test_completed_just_after_midnight_counts_for_the_new_day(self):
        self.clock.day(12, 0, 1)  # still Jan 11 in UTC
        self.finish_pre_op()
        services.release_post_op(self.patient, 'x')
        self.assertEqual(self.visit('POD_1').planned_date, jan(12))
        self.run_visit()
        self.assertEqual(self.visit('POD_2').planned_date, jan(13))

    def test_spring_forward(self):
        self._around_midnight((2027, 3, 27), (2027, 3, 28))
        self.assertEqual(self.visit('POD_7').planned_date, date(2027, 4, 2))

    def test_fall_back(self):
        self._around_midnight((2026, 10, 24), (2026, 10, 25))
        self.assertEqual(self.visit('POD_7').planned_date, date(2026, 10, 30))


class StaffViewTest(_Base):
    def test_other_center_cannot_touch_visits(self):
        self.finish_pre_op()
        self.release()
        pod1 = self.visit('POD_1')
        client = self._client(self.other_user)
        for suffix, body in (
            ('sessions/', {'visit_type': 'FURTHER'}),
            (f'sessions/{pod1.pk}/reschedule/', {'planned_date': '2027-02-01'}),
            (f'sessions/{pod1.pk}/skip/', {}),
            (f'sessions/{pod1.pk}/complete/', {}),
            ('advance/', {}),
        ):
            with self.subTest(suffix):
                self.assertEqual(self.staff_post(suffix, body, client).status_code, 404)
        self.assertEqual(self.patient.sessions.count(), 4)
        self.assertEqual(self.dates('POD_1')[0], jan(12))

    def test_foreign_session_of_own_patient_url(self):
        other = services.create_patient(self.center)
        session = other.sessions.get()
        for action in ('skip', 'complete'):
            self.assertEqual(
                self.staff_post(f'sessions/{session.pk}/{action}/').status_code, 404
            )

    def test_current_visit(self):
        row = self.staff.get('/api/patients/').data[0]
        self.assertNotIn('current_post_op_session_number', row)
        self.assertEqual(row['current_visit']['label'], 'Prä-OP')
        self.finish_pre_op()
        self.release()
        self.clock.day(11)
        current = self.staff.get(self.url()).data['current_visit']
        self.assertEqual(
            (current['label'], current['state'], current['planned_date']),
            ('POD 1', 'PLANNED', '2027-01-12'),
        )
        self.clock.day(20)
        current = self.staff.get(self.url()).data['current_visit']
        self.assertEqual((current['state'], current['is_late']), ('OVERDUE', True))
        self.staff_post(f'sessions/{self.visit("POD_1").pk}/skip/')
        RecordingSession.objects.filter(patient=self.patient, completed_at=None).update(
            skipped_at=self.clock.now
        )
        self.assertEqual(
            self.staff.get(self.url()).data['current_visit']['label'], 'Prä-OP'
        )

    def test_list_queries_do_not_grow_with_patients(self):
        def queries():
            with mock.patch.object(connection, 'force_debug_cursor', True):
                start = len(connection.queries_log)
                self.assertEqual(self.staff.get('/api/patients/').status_code, 200)
                return len(connection.queries_log) - start

        self.finish_pre_op()
        queries()  # warm the user's cached profile
        before = queries()
        for _ in range(4):
            patient = services.create_patient(self.center, start_post_op=True)
            services.add_visit(patient, 'x', 'FURTHER')
            AudioFile.objects.create(patient=patient, exercise_id='a_n', storage_key=str(patient))
        self.assertEqual(queries(), before)

    def test_completeness_follows_the_current_visit(self):
        self.finish_pre_op()
        missing = lambda: services.check_completeness(self.patient)['missing']  # noqa: E731
        self.release()
        self.assertEqual(missing(), ['postOpAudio:a_n,i_n'])
        self.advance()
        self.record_all()
        self.assertEqual(missing(), [])

    def test_export_folders_and_columns(self):
        self.finish_pre_op()
        self.release()
        self.run_visit()
        self.clock.day(20)  # POD 2 (Jan 13) late
        self.run_visit()
        self.staff_post('sessions/', {'visit_type': 'FURTHER'})
        further = self.patient.sessions.get(visit_type='FURTHER')
        self.upload(self.staff, session_id=str(further.pk))
        s3 = mock.Mock()
        s3.get_object.side_effect = lambda **kwargs: {'Body': io.BytesIO(b'x')}
        with mock.patch('patients.services.get_s3_client', return_value=s3):
            bundle = services.build_export_zip(
                services.select_export(Patient.objects.all(), None, False)
            )
        with zipfile.ZipFile(bundle.file) as zf:
            rows = list(csv.DictReader(io.StringIO(zf.read('recordings.csv').decode())))
        by_visit = {
            row['Besuch']: (
                row['Dateipfad'].split('/')[1],
                row['Geplant_am'],
                row['Abgeschlossen_am'],
                row['Verspaetet'],
            )
            for row in rows
        }
        self.assertEqual(
            by_visit,
            {
                'Prä-OP': ('prae_op', '', '2027-01-11', ''),
                'POD 1': ('pod_1', '2027-01-12', '2027-01-12', 'Nein'),
                'POD 2': ('pod_2', '2027-01-13', '2027-01-20', 'Ja'),
                'Weitere Aufnahme 1': ('weitere_aufnahme_1', '2027-01-20', '', 'Nein'),
            },
        )
        self.assertEqual(list(rows[0])[-4:], ['Besuch', 'Geplant_am', 'Abgeschlossen_am', 'Verspaetet'])


@skipUnlessDBFeature('has_select_for_update')
class ConcurrencyTest(TransactionTestCase):
    def setUp(self):
        Exercise.objects.create(exercise_id='a_n', title='a', description='x')
        patcher = mock.patch.object(run_inference_task, 'delay')
        patcher.start()
        self.addCleanup(patcher.stop)
        center = Center.objects.create(name='A', code='AA')
        self.patient = services.create_patient(center)
        services.advance_patient_step(self.patient)
        self.visit = self.patient.sessions.get()
        AudioFile.objects.create(
            patient=self.patient, session=self.visit, exercise_id='a_n', storage_key='k'
        )

    def _race(self, call):
        barrier = threading.Barrier(2)
        results = []

        def run():
            try:
                barrier.wait(timeout=10)
                call()
                results.append('ok')
            except schedule.VisitError as e:
                results.append(e.code)
            except Exception as e:  # surfaced by the assertions
                results.append(repr(e))
            finally:
                connection.close()

        threads = [threading.Thread(target=run) for _ in range(2)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(timeout=30)
        return sorted(results)

    def _next_visits(self):
        return list(
            RecordingSession.objects.filter(phase='POST_OP').values_list('visit_type', flat=True)
        )

    def test_two_patient_advances(self):
        results = self._race(
            lambda: services.advance_patient_step(self.patient, by_patient=True)
        )
        self.assertEqual(results, ['no_visit', 'ok'])
        self.assertEqual(self._next_visits(), [])

    def test_two_staff_completions(self):
        results = self._race(
            lambda: services.complete_visit(self.patient, self.visit.pk, 'x')
        )
        self.assertEqual(results, ['invalid', 'ok'])
        self.assertEqual(self._next_visits(), [])

    def test_two_releases(self):
        services.complete_visit(self.patient, self.visit.pk, 'x')
        results = self._race(lambda: services.release_post_op(self.patient, 'x'))
        self.assertEqual(results, ['invalid', 'ok'])
        self.assertEqual(sorted(self._next_visits()), ['POD_1', 'POD_2', 'POD_7'])

    def test_two_staff_advances(self):
        self.assertEqual(
            self._race(lambda: services.advance_patient_step(self.patient, actor='x')),
            ['no_visit', 'ok'],
        )
        self.assertEqual(self._next_visits(), [])


class DjangoAdminAndCommandsTest(_Base):
    def test_admin_action_and_session_edit(self):
        self.client.force_login(User.objects.create_superuser('root'))
        data = {'action': 'create_postop_session', '_selected_action': [str(self.patient.pk)]}
        self.client.post('/admin/patients/patient/', data)
        self.assertEqual(self.patient.sessions.count(), 1)  # pre-op not finished

        Patient.objects.filter(pk=self.patient.pk).update(status='PRE_OP_DONE')
        self.client.post('/admin/patients/patient/', data)
        visit = self.patient.sessions.get(visit_type='FURTHER')

        url = f'/admin/patients/recordingsession/{visit.pk}/change/'
        self.assertNotContains(self.client.get(url), 'name="planned_date"')
        response = self.client.post(
            url,
            {
                'patient': str(self.patient.pk),
                'phase': 'POST_OP',
                'session_number': visit.session_number,
                'visit_date_0': '2027-01-05',
                'visit_date_1': '10:00',
            },
        )
        self.assertEqual(response.status_code, 302)
        visit.refresh_from_db()
        self.assertEqual(visit.planned_date, jan(11))
        self.assertIsNotNone(visit.visit_date)

        url = f'/admin/patients/patient/{self.patient.pk}/change/'
        self.assertNotContains(self.client.get(url), 'name="status"')

    def test_backfill_keeps_planned_visits_and_completes_old_ones(self):
        legacy = Patient.objects.create(patient_id='OLD', status='POST_OP_DONE')
        files = []
        for n, day in enumerate((2, 5)):
            self.clock.day(day)
            files.append(
                AudioFile.objects.create(
                    patient=legacy, phase='POST_OP', exercise_id='a_n', storage_key=f'k{n}'
                )
            )
        planned = services.create_patient(self.center, start_post_op=True)
        AudioFile.objects.create(
            patient=planned, phase='POST_OP', exercise_id='a_n', storage_key='k9'
        )
        call_command('backfill_post_op_sessions', apply=True, stdout=io.StringIO())

        self.assertEqual(planned.sessions.count(), 3)
        self.assertEqual(planned.sessions.get(session_number=1).visit_type, 'POD_1')
        sessions = legacy.sessions.order_by('session_number')
        self.assertEqual(
            [(s.visit_type, s.completed_at) for s in sessions],
            [('LEGACY', f.created_at) for f in files],
        )

    def test_seed_data(self):
        Exercise.objects.all().delete()  # the command loads its own fixture
        env = {'DEV_ADMIN_USERNAME': 'dev', 'DEV_ADMIN_PASSWORD': 'dev-only'}
        with self.settings(DEBUG=True), mock.patch.dict('os.environ', env):
            for _ in range(2):
                call_command('seed_dev_data', stdout=io.StringIO())

        def visits(patient_id):
            return [
                (s.visit_type, s.completed_at is not None, s.started_at is not None)
                for s in RecordingSession.objects.filter(patient__patient_id=patient_id).order_by(
                    'phase', 'session_number'
                )
            ]

        self.assertEqual(visits('FAKE-001'), [('PRE_OP', False, False)])
        self.assertEqual(visits('FAKE-002'), [('PRE_OP', True, False)])
        self.assertEqual(
            visits('FAKE-003'),
            [
                ('POD_1', False, True),
                ('POD_2', False, False),
                ('POD_7', False, False),
                ('PRE_OP', True, False),
            ],
        )
