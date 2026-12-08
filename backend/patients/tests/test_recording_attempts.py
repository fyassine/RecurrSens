"""
Recording-attempt history sent by the patient wizard with each upload and skip:
how many takes an exercise needed and why the earlier ones were not kept.
"""

import json
from unittest.mock import patch

from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import TestCase
from rest_framework import status
from rest_framework.test import APIClient

from patients import services
from patients.models import AudioFile, Exercise, ExerciseSkip, Patient

WEBM = b'\x1a\x45\xdf\xa3' + b'\x00' * 28

QUALITY = {
    'speech_dbfs': -33.1,
    'noise_dbfs': -40.2,
    'snr_db': 7.1,
    'speech_seconds': 2.2,
    'clipped_ratio': 0,
    'duration_seconds': 5.6,
}

ATTEMPTS = {
    'attempt_count': 3,
    'rejected_attempts': [
        {'reason': 'too_noisy', 'at': '2026-12-08T10:00:00.000Z', 'quality': QUALITY},
        {'reason': 'too_short_press', 'at': '2026-12-08T10:00:20.000Z'},
    ],
}


class ParseRecordingAttemptsTest(TestCase):
    def test_parses_json_string(self):
        count, rejected = services.parse_recording_attempts(json.dumps(ATTEMPTS))
        self.assertEqual(count, 3)
        self.assertEqual(rejected, ATTEMPTS['rejected_attempts'])

    def test_missing_or_malformed_input_means_not_tracked(self):
        for raw in (None, '', 'not json', '[]', {'attempt_count': 'x'}, {'attempt_count': -1}):
            count, _ = services.parse_recording_attempts(raw)
            self.assertIsNone(count, raw)

    def test_drops_unknown_reasons_and_junk_values(self):
        _, rejected = services.parse_recording_attempts({
            'attempt_count': 2,
            'rejected_attempts': [
                {'reason': 'hacked'},
                'nope',
                {'reason': 'too_quiet', 'quality': {'speech_dbfs': 'loud', 'snr_db': None, 'x': 1}},
            ],
        })
        self.assertEqual(rejected, [{'reason': 'too_quiet', 'quality': {'snr_db': None}}])

    def test_caps_history_length(self):
        many = {'attempt_count': 500, 'rejected_attempts': [{'reason': 'too_quiet'}] * 500}
        _, rejected = services.parse_recording_attempts(many)
        self.assertEqual(len(rejected), services.MAX_REJECTED_ATTEMPTS)

    def test_summary(self):
        self.assertEqual(
            services.summarize_rejected_attempts(
                [{'reason': 'too_quiet'}, {'reason': 'too_quiet'}, {'reason': 'discarded'}]
            ),
            'too_quiet×2, discarded',
        )
        self.assertEqual(services.summarize_rejected_attempts([]), '')


class RecordingAttemptsAPITest(TestCase):
    def setUp(self):
        Exercise.objects.create(exercise_id='a_n', title='Vokal A', description='Test', order=1)
        self.patient = Patient.objects.create(patient_id='ATT-001', status='PRE_OP_STARTED')
        self.client = APIClient()

    def _upload(self, **extra):
        payload = {
            'file': SimpleUploadedFile('recording.webm', WEBM, content_type='audio/webm'),
            'exercise_id': 'a_n',
            **extra,
        }
        with patch('patients.services.upload_audio_to_s3'):
            return self.client.post(
                f'/api/p/{self.patient.id}/audio/upload/', payload, format='multipart'
            )

    def test_upload_stores_attempt_history(self):
        response = self._upload(recording_attempts=json.dumps(ATTEMPTS))
        self.assertEqual(response.status_code, status.HTTP_201_CREATED)

        audio = AudioFile.objects.get(id=response.data['id'])
        self.assertEqual(audio.attempt_count, 3)
        self.assertEqual([a['reason'] for a in audio.rejected_attempts], ['too_noisy', 'too_short_press'])
        self.assertEqual(audio.rejected_attempts[0]['quality']['snr_db'], 7.1)

    def test_upload_without_history_is_not_tracked(self):
        # Admin uploads and older clients send nothing: leave it empty
        # rather than claim the recording passed first time.
        response = self._upload()
        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        audio = AudioFile.objects.get(id=response.data['id'])
        self.assertIsNone(audio.attempt_count)
        self.assertEqual(audio.rejected_attempts, [])

    def test_upload_never_counts_below_one(self):
        response = self._upload(recording_attempts=json.dumps({'attempt_count': 0}))
        self.assertEqual(AudioFile.objects.get(id=response.data['id']).attempt_count, 1)

    def test_malformed_history_does_not_block_upload(self):
        response = self._upload(recording_attempts='{broken')
        self.assertEqual(response.status_code, status.HTTP_201_CREATED)

    def test_skip_stores_attempt_history(self):
        response = self.client.post(
            f'/api/p/{self.patient.id}/skips/',
            {'phase': 'PRE_OP', 'exercise_id': 'a_n', 'recording_attempts': ATTEMPTS},
            format='json',
        )
        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        skip = ExerciseSkip.objects.get(patient=self.patient, exercise_id='a_n')
        self.assertEqual(skip.attempt_count, 3)
        self.assertEqual(len(skip.rejected_attempts), 2)
        self.assertEqual(response.data['attempt_count'], 3)
