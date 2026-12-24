"""
AI inference is scoped to one recording visit (RecordingSession).

Tasks run through ``.apply()`` so no broker is needed; the inference service is mocked.
"""

from unittest import mock

import requests
from django.contrib.auth.models import User
from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIClient

from patients import schedule, services
from patients.models import AudioFile, Patient, RecordingSession
from patients.serializers import (
    PatientDetailSerializer,
    PatientListSerializer,
    PatientPublicSerializer,
)
from patients.tasks import run_inference_task

SESSION_AI_FIELDS = (
    'prediction',
    'ai_percentage_rp',
    'gradcam_prediction',
    'gradcam_percentage',
    'ai_reasoning',
    'ai_analyzed_at',
)
PATIENT_AI_FIELDS = tuple(
    f'{name}_{suffix}' for name in SESSION_AI_FIELDS[:-1] for suffix in ('pre', 'post')
)


def _values(obj, fields):
    obj.refresh_from_db()
    return {f: getattr(obj, f) for f in fields}


class _InferenceTestCase(TestCase):
    def setUp(self):
        self.patient = Patient.objects.create(patient_id='SES-001')
        # What the service answers; tests change these between runs.
        self.prediction = 'INFECTED'
        self.percentage = 87.5
        self.reasoning = 'Begründung.'
        self.down = set()
        patcher = mock.patch('patients.tasks.requests.post', side_effect=self._respond)
        self.post = patcher.start()
        self.addCleanup(patcher.stop)

    def _respond(self, url, **kwargs):
        endpoint = url.rsplit('/', 1)[-1]
        if endpoint in self.down:
            raise requests.ConnectionError('down')
        block = {'prediction': self.prediction, 'percentage': self.percentage}
        response = mock.Mock()
        response.json.return_value = (
            {'film_classifier': block, 'gradcam_pro': block}
            if endpoint == 'predict'
            else {'text': self.reasoning}
        )
        return response

    def _session(self, phase='POST_OP'):
        return services.create_recording_session(self.patient, phase)

    def _audio(self, session, name, phase='POST_OP'):
        return AudioFile.objects.create(
            patient=self.patient,
            session=session,
            exercise_id='a_n',
            phase=phase,
            storage_key=f'{self.patient.id}/{name}.webm',
        ).storage_key

    def _run(self, *args, **options):
        run_inference_task.apply(args=[str(self.patient.id), *args], **options)

    def _sent_keys(self):
        return [call.kwargs['json']['keys'] for call in self.post.call_args_list]


class SessionInferenceTaskTest(_InferenceTestCase):
    def setUp(self):
        super().setUp()
        self.first = self._session()
        self.first_key = self._audio(self.first, 'first')
        self._audio(None, 'orphan')
        self._run('POST_OP', str(self.first.id))
        self.follow_up = self._session()
        self.follow_up_key = self._audio(self.follow_up, 'follow_up')
        self.post.reset_mock()
        Patient.objects.filter(pk=self.patient.pk).update(
            prediction_post='HEALTHY', ai_percentage_rp_post=1.0, ai_reasoning_post='alt'
        )

    def test_follow_up_sends_only_its_own_keys_and_leaves_earlier_results(self):
        first = _values(self.first, SESSION_AI_FIELDS)
        legacy = _values(self.patient, PATIENT_AI_FIELDS)
        self.prediction = 'HEALTHY'

        self._run('POST_OP', str(self.follow_up.id))

        self.assertEqual(self._sent_keys(), [[self.follow_up_key]] * 2)
        self.assertEqual(_values(self.first, SESSION_AI_FIELDS), first)
        self.assertEqual(_values(self.patient, PATIENT_AI_FIELDS), legacy)
        self.follow_up.refresh_from_db()
        self.assertEqual(self.follow_up.prediction, 'HEALTHY')
        self.assertEqual(self.follow_up.ai_reasoning, 'Begründung.')
        self.assertIsNotNone(self.follow_up.ai_analyzed_at)

    def test_exhausted_retries_store_failed_on_that_session_only(self):
        first = _values(self.first, SESSION_AI_FIELDS)
        legacy = _values(self.patient, PATIENT_AI_FIELDS)
        self.down = {'predict'}

        self._run('POST_OP', str(self.follow_up.id), retries=run_inference_task.max_retries)

        self.follow_up.refresh_from_db()
        self.assertEqual(self.follow_up.prediction, 'FAILED')
        self.assertIsNotNone(self.follow_up.ai_analyzed_at)
        self.assertEqual(_values(self.first, SESSION_AI_FIELDS), first)
        self.assertEqual(_values(self.patient, PATIENT_AI_FIELDS), legacy)

    def test_retries_until_exhausted(self):
        self.down = {'predict'}
        self._run('POST_OP', str(self.follow_up.id))
        self.assertEqual(self.post.call_count, run_inference_task.max_retries + 1)
        self.follow_up.refresh_from_db()
        self.assertEqual(self.follow_up.prediction, 'FAILED')

    def test_two_argument_message_analyses_the_active_session(self):
        self._run('POST_OP')
        self.assertEqual(self._sent_keys(), [[self.follow_up_key]] * 2)
        self.follow_up.refresh_from_db()
        self.assertEqual(self.follow_up.prediction, 'INFECTED')

    def test_foreign_session_is_rejected(self):
        other = Patient.objects.create(patient_id='SES-002')
        foreign = services.create_recording_session(other, 'POST_OP')
        pre = self._session('PRE_OP')
        for session in (foreign, pre):
            self._run('POST_OP', str(session.id))
        self.post.assert_not_called()

    def test_session_without_recordings_is_left_alone(self):
        empty = self._session()
        RecordingSession.objects.filter(pk=empty.pk).update(prediction='HEALTHY')
        self._run('POST_OP', str(empty.id))
        self.post.assert_not_called()
        empty.refresh_from_db()
        self.assertEqual(empty.prediction, 'HEALTHY')

    def test_duplicate_storage_keys_are_sent_once(self):
        self._audio(self.follow_up, 'follow_up')
        self._run('POST_OP', str(self.follow_up.id))
        self.assertEqual(self._sent_keys()[0], [self.follow_up_key])

    def test_reanalysis_replaces_the_whole_result(self):
        self._run('POST_OP', str(self.follow_up.id))
        self.prediction, self.percentage = 'HEALTHY', None
        self.down = {'reasoning'}

        self._run('POST_OP', str(self.follow_up.id))

        self.follow_up.refresh_from_db()
        self.assertEqual(self.follow_up.prediction, 'HEALTHY')
        self.assertIsNone(self.follow_up.ai_percentage_rp)
        self.assertIsNone(self.follow_up.gradcam_percentage)
        self.assertEqual(self.follow_up.ai_reasoning, '')

        self.down = {'predict'}
        self._run('POST_OP', str(self.follow_up.id), retries=run_inference_task.max_retries)

        self.follow_up.refresh_from_db()
        self.assertEqual(self.follow_up.prediction, 'FAILED')
        self.assertEqual(self.follow_up.gradcam_prediction, '')


class LegacyInferenceTaskTest(_InferenceTestCase):
    """Patients without any RecordingSession row."""

    def setUp(self):
        super().setUp()
        self.key = self._audio(None, 'orphan', phase='PRE_OP')

    def test_stores_on_patient(self):
        self._run('PRE_OP')
        self.assertEqual(self._sent_keys(), [[self.key]] * 2)
        self.patient.refresh_from_db()
        self.assertEqual(self.patient.prediction_pre, 'INFECTED')
        self.assertEqual(self.patient.ai_percentage_rp_pre, 87.5)
        self.assertEqual(self.patient.prediction_post, 'TODO')

    def test_failed_result_can_be_replaced(self):
        Patient.objects.filter(pk=self.patient.pk).update(prediction_pre='FAILED')
        self._run('PRE_OP')
        self.patient.refresh_from_db()
        self.assertEqual(self.patient.prediction_pre, 'INFECTED')

    def test_existing_result_is_never_overwritten(self):
        for existing in ('HEALTHY', 'INFECTED'):
            Patient.objects.filter(pk=self.patient.pk).update(prediction_pre=existing)
            self._run('PRE_OP')
            self.patient.refresh_from_db()
            self.assertEqual(self.patient.prediction_pre, existing)
        self.post.assert_not_called()


class InferenceDispatchTest(_InferenceTestCase):
    """Both dispatch sites hand the task the visit that was just completed."""

    def setUp(self):
        super().setUp()
        patcher = mock.patch.object(
            run_inference_task,
            'delay',
            side_effect=lambda *args: run_inference_task.apply(args=args),
        )
        patcher.start()
        self.addCleanup(patcher.stop)

    def _record(self, name):
        visit = schedule.active_visit(Patient.objects.get(pk=self.patient.pk))
        return self._audio(visit, name, phase=visit.phase)

    def _advance(self):
        # Inference is queued on commit.
        with self.captureOnCommitCallbacks(execute=True):
            self.patient = services.advance_patient_step(self.patient)

    def test_advance_through_pre_op_post_op_and_follow_up(self):
        self._advance()
        pre_key = self._record('pre')
        self._advance()
        services.release_post_op(self.patient, 'admin')
        self._advance()
        post_key = self._record('post')
        self._advance()

        services.add_visit(self.patient, 'admin', 'FURTHER')
        # Today's further visit comes before POD 2, planned for tomorrow.
        self._advance()
        follow_up_key = self._record('follow_up')
        self.prediction = 'HEALTHY'
        self._advance()

        self.assertEqual(self._sent_keys()[::2], [[pre_key], [post_key], [follow_up_key]])
        self.assertEqual(
            list(
                self.patient.sessions.exclude(visit_type__in=['POD_2', 'POD_7'])
                .order_by('phase', 'session_number')
                .values_list('visit_type', 'prediction')
            ),
            [('POD_1', 'INFECTED'), ('FURTHER', 'HEALTHY'), ('PRE_OP', 'INFECTED')],
        )
        self.patient.refresh_from_db()
        self.assertEqual(self.patient.prediction_pre, 'TODO')
        self.assertEqual(self.patient.prediction_post, 'TODO')

    def test_staff_completing_a_visit(self):
        session = self._session()
        key = self._audio(session, 'post')
        client = APIClient()
        client.force_authenticate(User.objects.create_superuser('admin', 'a@example.com', 'x'))

        with self.captureOnCommitCallbacks(execute=True):
            response = client.post(
                f'/api/patients/{self.patient.id}/sessions/{session.id}/complete/'
            )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(self._sent_keys(), [[key]] * 2)
        session.refresh_from_db()
        self.assertEqual(session.prediction, 'INFECTED')


class SessionResultReadersTest(TestCase):
    def setUp(self):
        self.patient = Patient.objects.create(patient_id='SES-003', prediction_post='INFECTED')

    def _session(self, prediction):
        session = services.create_recording_session(self.patient, 'POST_OP')
        RecordingSession.objects.filter(pk=session.pk).update(
            prediction=prediction, ai_percentage_rp=50.0, ai_reasoning='x'
        )
        return session

    def test_current_prediction_falls_back_to_legacy_value(self):
        self.assertEqual(self.patient.current_prediction('POST_OP'), 'INFECTED')
        self._session('TODO')
        self.assertEqual(self.patient.current_prediction('POST_OP'), 'INFECTED')
        self.assertEqual(self.patient.current_prediction('PRE_OP'), 'TODO')

    def test_current_prediction_uses_latest_analysed_session(self):
        self._session('INFECTED')
        self._session('HEALTHY')
        self._session('TODO')
        for serializer in (PatientListSerializer, PatientDetailSerializer):
            data = serializer(self.patient).data
            self.assertEqual(data['current_prediction_post'], 'HEALTHY')
            self.assertEqual(data['prediction_post'], 'INFECTED')

    def test_detail_names_the_active_post_op_session(self):
        # The details page only completes a visit after an admin upload if it
        # can tell which session is active.
        self.patient.status = 'POST_OP_STARTED'
        self.patient.save()
        self.assertIsNone(PatientDetailSerializer(self.patient).data['current_visit'])
        self._session('TODO')
        second = self._session('TODO')
        RecordingSession.objects.filter(pk=second.pk).update(started_at=timezone.now())
        data = PatientDetailSerializer(self.patient).data['current_visit']
        self.assertEqual((data['id'], data['label']), (str(second.pk), 'Post-OP 2'))

    def test_failed_follow_up_does_not_hide_an_earlier_result(self):
        self._session('FAILED')
        self.assertEqual(self.patient.current_prediction('POST_OP'), 'INFECTED')
        self._session('HEALTHY')
        self._session('FAILED')
        self.assertEqual(self.patient.current_prediction('POST_OP'), 'HEALTHY')

    def test_failed_is_reported_without_any_valid_result(self):
        Patient.objects.filter(pk=self.patient.pk).update(prediction_post='TODO')
        self.patient.refresh_from_db()
        self._session('FAILED')
        self._session('TODO')
        self.assertEqual(self.patient.current_prediction('POST_OP'), 'FAILED')

    def test_current_prediction_reuses_prefetched_sessions(self):
        self._session('HEALTHY')
        patient = Patient.objects.prefetch_related('sessions').get(pk=self.patient.pk)
        with self.assertNumQueries(0):
            self.assertEqual(patient.current_prediction('POST_OP'), 'HEALTHY')

    def test_completeness_considers_session_results(self):
        self.patient.prediction_post = 'TODO'
        self.patient.save()
        self.assertIn('aiPostMissing', services.check_completeness(self.patient)['warnings'])
        self._session('HEALTHY')
        self.assertNotIn('aiPostMissing', services.check_completeness(self.patient)['warnings'])

    def test_soft_delete_clears_session_results(self):
        session = self._session('HEALTHY')
        services.delete_patient_with_files(self.patient)
        session.refresh_from_db()
        self.assertEqual(session.prediction, 'TODO')
        self.assertIsNone(session.ai_percentage_rp)
        self.assertEqual(session.ai_reasoning, '')

    def test_public_serializer_exposes_no_results(self):
        self._session('HEALTHY')
        data = PatientPublicSerializer(self.patient).data
        leaked = [
            key for key in data if any(s in key for s in ('prediction', 'ai_', 'gradcam', 'sessions'))
        ]
        self.assertEqual(leaked, [])
        self.assertNotIn('HEALTHY', str(dict(data)))
