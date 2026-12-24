"""GET /api/timeline/: open post-op visits and pending releases of one center."""

from datetime import date

from django.db import connection
from django.test.utils import CaptureQueriesContext
from rest_framework.test import APIClient

from patients import services
from patients.models import Patient, RecordingSession

from .test_schedule import _Base

URL = '/api/timeline/'


class TimelineTest(_Base):
    def _post_op(self, center=None, patient_id='', start_visit='POD_1'):
        return services.create_patient(
            center or self.center, patient_id, start_post_op=True, start_visit=start_visit
        )

    def test_entries(self):
        late = self._post_op()  # AA_002, planned today
        manual = self._post_op(patient_id='manual', start_visit='POD_7')
        self.clock.day(14)
        planned = self._post_op(start_visit='POD_2')
        services.add_visit(planned, 'x', 'FURTHER', planned=date(2027, 1, 20))
        deleted = self._post_op()
        Patient.objects.filter(pk=deleted.pk).update(deleted_at=self.clock.now)
        self._post_op(self.other_center)

        data = self.staff.get(URL).data
        self.assertEqual(data['today'], '2027-01-14')
        self.assertEqual(
            data['center'], {'id': str(self.center.pk), 'name': 'A', 'code': 'AA'}
        )
        self.assertEqual(
            [
                (e['patient_id'], e['patient_number'], e['label'], e['planned_date'], e['state'])
                for e in data['entries']
            ],
            [
                ('AA_002', '002', 'POD 1', '2027-01-11', 'OVERDUE'),
                ('manual', None, 'POD 7', '2027-01-11', 'OVERDUE'),
                ('AA_002', '002', 'POD 2', '2027-01-12', 'OVERDUE'),
                ('AA_003', '003', 'POD 2', '2027-01-14', 'OPEN'),
                ('AA_002', '002', 'POD 7', '2027-01-17', 'PLANNED'),
                ('AA_003', '003', 'POD 7', '2027-01-19', 'PLANNED'),
                ('AA_003', '003', 'Weitere Aufnahme 1', '2027-01-20', 'PLANNED'),
            ],
        )
        first = data['entries'][0]
        self.assertEqual(first['patient'], str(late.pk))
        self.assertEqual(first['session_id'], str(late.sessions.get(visit_type='POD_1').pk))
        self.assertEqual(
            (first['visit_type'], first['window_start'], first['window_end']),
            ('POD_1', '2027-01-11', '2027-01-12'),
        )
        self.assertNotIn(str(manual.sessions.get().pk), str(data['entries'][0]))

    def test_hide(self):
        patient = self._post_op()
        visit = patient.sessions.get(visit_type='POD_1')
        url = f'/api/patients/{patient.pk}/hide-from-timeline/'

        def shown():
            return [e['visit_type'] for e in self.staff.get(URL).data['entries']]

        for bad in ([], ['x'], 'x'):
            self.assertEqual(
                self.staff.post(url, {'session_ids': bad}, format='json').status_code, 400
            )
        other = self._client(self.boss)
        self.assertIn('POD_1', shown())
        response = self.staff.post(url, {'session_ids': [str(visit.pk)]}, format='json')
        self.assertEqual(response.status_code, 204)
        self.assertNotIn('POD_1', shown())
        visit.refresh_from_db()
        self.assertIsNone(visit.skipped_at)
        self.assertTrue(patient.audit_logs.filter(event='Aus der Zeitleiste ausgeblendet').exists())

        # Moving the visit brings it back.
        services.move_visit(patient, visit.pk, 'x', planned=date(2027, 1, 20))
        self.assertIn('POD_1', shown())

        foreign = self._post_op(self.other_center)
        url = f'/api/patients/{foreign.pk}/hide-from-timeline/'
        self.assertEqual(self.staff.post(url).status_code, 404)
        self.assertEqual(other.post(url).status_code, 204)

    def test_hide_release(self):
        patient = Patient.objects.create(patient_id='r-1', status='PRE_OP_DONE', center=self.center)
        self.assertEqual(len(self.staff.get(URL).data['to_release']), 1)
        self.staff.post(f'/api/patients/{patient.pk}/hide-from-timeline/')
        self.assertEqual(self.staff.get(URL).data['to_release'], [])
        # Still releasable from the patient's page.
        self.assertEqual(
            self.staff.post(f'/api/patients/{patient.pk}/release-post-op/').status_code, 200
        )

    def test_center_rules(self):
        self._post_op()
        other = self._post_op(self.other_center)
        homeless = Patient.objects.create(patient_id='none-1', status='PRE_OP_DONE')
        services.add_visit(homeless, 'x', 'POD_1')

        def ids(client, query=''):
            entries = client.get(URL + query).data['entries']
            return [e['patient_id'] for e in entries if e['visit_type'] == 'POD_1']

        # A center user's parameter is ignored.
        for query in ('', f'?center={self.other_center.pk}', '?center=none', '?center=junk'):
            self.assertEqual(ids(self.staff, query), ['AA_002'])

        boss = self._client(self.boss)
        self.assertEqual(ids(boss, f'?center={self.other_center.pk}'), [other.patient_id])
        self.assertEqual(ids(boss, '?center=none'), ['none-1'])
        self.assertIsNone(boss.get(URL + '?center=none').data['center'])
        self.assertEqual(boss.get(URL).status_code, 400)
        for unknown in ('junk', '00000000-0000-0000-0000-000000000000'):
            self.assertEqual(boss.get(f'{URL}?center={unknown}').status_code, 404)

        nobody = self._client(self._user('lost', 'CENTER_USER', None))
        self.assertEqual(nobody.get(URL + f'?center={self.center.pk}').status_code, 403)
        self.assertEqual(APIClient().get(URL).status_code, 401)

    def _pre_op_done(self, center=None, patient_id=''):
        patient = services.create_patient(center or self.center, patient_id)
        self.assertEqual(self.advance(patient).status_code, 200)
        for exercise_id in ('a_n', 'i_n'):
            self.assertEqual(
                self.upload(exercise_id=exercise_id, patient=patient).status_code, 201
            )
        self.assertEqual(self.advance(patient).status_code, 200)
        return patient

    def test_to_release(self):
        legacy = Patient.objects.create(
            center=self.center, patient_id='legacy', status='PRE_OP_DONE'
        )
        RecordingSession.objects.create(
            patient=legacy, phase='POST_OP', visit_type='LEGACY', session_number=1
        )
        second = self._pre_op_done()  # AA_002, 11 January
        self.clock.day(12, hour=0, minute=30)  # still the 11th in UTC
        third = self._pre_op_done()
        services.create_patient(self.center)  # pre-op not done
        self._post_op()  # already released
        deleted = self._pre_op_done()
        Patient.objects.filter(pk=deleted.pk).update(deleted_at=self.clock.now)
        self._pre_op_done(self.other_center)

        rows = self.staff.get(URL).data['to_release']
        self.assertEqual(
            [(r['patient_id'], r['patient_number'], r['pre_op_date']) for r in rows],
            [
                ('AA_002', '002', '2027-01-11'),
                (third.patient_id, third.patient_id[3:], '2027-01-12'),
                ('legacy', None, None),
            ],
        )
        self.assertEqual(rows[0]['patient'], str(second.pk))

        self.release(13, patient=second)
        data = self.staff.get(URL).data
        self.assertNotIn('AA_002', [r['patient_id'] for r in data['to_release']])
        self.assertIn(str(second.pk), [e['patient'] for e in data['entries']])

    def test_queries_do_not_grow_with_entries(self):
        def queries():
            with CaptureQueriesContext(connection) as captured:
                self.assertEqual(self.staff.get(URL).status_code, 200)
            return len(captured)

        self._post_op()
        self._pre_op_done()
        queries()
        before = queries()
        for _ in range(4):
            services.add_visit(self._post_op(), 'x', 'FURTHER')
            self._pre_op_done()
        self.assertEqual(len(self.staff.get(URL).data['to_release']), 5)
        self.assertGreater(before, 0)
        self.assertEqual(queries(), before)
