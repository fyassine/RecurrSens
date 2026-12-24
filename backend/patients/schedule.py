"""
Visit schedule: visit dates, states and labels, and the rules that plan the next visit.

All dates are calendar days in Europe/Berlin (TIME_ZONE). Functions that write expect
the caller to hold the patient's row lock (services.lock_patient) in a transaction.
"""

import re
from datetime import date, timedelta

from django.utils import timezone

from .models import Patient, RecordingSession

VisitType = RecordingSession.VisitType
PRE_OP = RecordingSession.Phase.PRE_OP
POST_OP = RecordingSession.Phase.POST_OP

PODS = (VisitType.POD_1, VisitType.POD_2, VisitType.POD_7)
# Days after the operation
POD_DAY = {VisitType.POD_1: 1, VisitType.POD_2: 2, VisitType.POD_7: 7}
# (days before, days after) the planned day
WINDOWS = {
    VisitType.POD_1: (0, 1),
    VisitType.POD_2: (0, 1),
    VisitType.POD_7: (1, 2),
    VisitType.FURTHER: (1, 2),
}
BEFORE_PRE_OP_DONE = (Patient.Status.NEW, Patient.Status.CONSENT_GIVEN)
MAX_DAYS_AHEAD = 3650

MESSAGES = {
    'too_early': (
        'Diese Aufnahme ist noch nicht freigeschaltet. '
        'Bitte versuchen Sie es am vorgesehenen Tag erneut.'
    ),
    'no_visit': 'Zurzeit ist keine Aufnahme vorgesehen.',
    'incomplete': 'Bitte nehmen Sie zuerst alle Übungen auf oder überspringen Sie sie.',
    'not_started': 'Bitte starten Sie zuerst die Aufnahme.',
    'wrong_visit': (
        'Diese Aufnahme gehört nicht zum aktuellen Termin. Bitte laden Sie die Seite neu.'
    ),
    'feedback_not_due': 'Zurzeit ist kein Feedback vorgesehen.',
    'feedback_exists': 'Das Feedback wurde bereits abgegeben.',
}


class VisitError(ValueError):
    """A refused visit action; `code` is what the patient wizard reacts to."""

    def __init__(self, message: str = '', code: str = ''):
        self.code = code
        super().__init__(message or MESSAGES[code])


def refusal(code: str) -> VisitError:
    return VisitError(code=code)


# =============================================================================
# Reading
# =============================================================================


def is_open(visit) -> bool:
    return visit.completed_at is None and visit.skipped_at is None


def patient_state(visit, today: date | None = None) -> str:
    """TOO_EARLY / OPEN / LATE, as the patient link sees an open visit."""
    today = today or timezone.localdate()
    if visit.window_start and today < visit.window_start:
        return 'TOO_EARLY'
    if visit.window_end and today > visit.window_end:
        return 'LATE'
    return 'OPEN'


def staff_state(visit, today: date | None = None) -> str:
    if visit.skipped_at:
        return 'SKIPPED'
    if visit.completed_at:
        return 'COMPLETED'
    return {'TOO_EARLY': 'PLANNED', 'OPEN': 'OPEN', 'LATE': 'OVERDUE'}[patient_state(visit, today)]


def is_late(visit, today: date | None = None) -> bool:
    if not visit.window_end or visit.skipped_at:
        return False
    if visit.completed_at:
        return timezone.localdate(visit.completed_at) > visit.window_end
    return (today or timezone.localdate()) > visit.window_end


def visit_labels(sessions) -> dict:
    """Labels by session id; *sessions* must be all visits of one patient."""
    labels = {}
    further = 0
    for visit in sorted(sessions, key=lambda s: s.session_number):
        number = visit.session_number
        if visit.phase == PRE_OP:
            label = 'Prä-OP' if number == 1 else f'Prä-OP {number}'
        elif visit.visit_type in PODS:
            label = visit.get_visit_type_display()
        elif visit.visit_type == VisitType.FURTHER:
            further += 1
            label = f'Weitere Aufnahme {further}'
        else:
            label = f'Post-OP {number}'
        labels[visit.pk] = label
    return labels


def visit_label(visit) -> str:
    return visit_labels(RecordingSession.objects.filter(patient_id=visit.patient_id))[visit.pk]


def open_pre_op_visit(sessions):
    visits = [s for s in sessions if s.phase == PRE_OP and is_open(s)]
    return max(visits, key=lambda s: s.session_number, default=None)


def open_post_op_visit(sessions):
    """Started first, then the earliest planned day (unplanned before all), then number."""
    return min(
        (s for s in sessions if s.phase == POST_OP and is_open(s)),
        key=lambda s: (s.started_at is None, s.planned_date or date.min, s.session_number),
        default=None,
    )


def last_completed_visit(sessions, phase=None):
    return max(
        (s for s in sessions if s.completed_at and (phase is None or s.phase == phase)),
        key=lambda s: (s.completed_at, s.session_number),
        default=None,
    )


def active_visit(patient, sessions=None):
    """The visit the patient is to record next; the only place that decides this."""
    if sessions is None:
        sessions = list(patient.sessions.all())
    if patient.status in BEFORE_PRE_OP_DONE:
        return open_pre_op_visit(sessions)
    return open_post_op_visit(sessions)


def feedback_due(patient, sessions=None) -> bool:
    if sessions is None:
        sessions = patient.sessions.all()
    return any(s.visit_type == VisitType.POD_7 and s.completed_at for s in sessions) and not any(
        f.phase == POST_OP for f in patient.feedback_entries.all()
    )


def timeline_entries(center) -> list:
    """Open, planned post-op visits of one center (None: patients without a center)."""
    visits = (
        RecordingSession.objects.filter(
            phase=POST_OP,
            completed_at__isnull=True,
            skipped_at__isnull=True,
            hidden_at__isnull=True,
            planned_date__isnull=False,
            patient__deleted_at__isnull=True,
            patient__center=center,
        )
        .select_related('patient')
        .prefetch_related('patient__sessions')
        .order_by('planned_date', 'patient__patient_id', 'session_number')
    )
    number_of = _number_parser(center)
    today = timezone.localdate()
    labels: dict = {}
    entries = []
    for visit in visits:
        patient = visit.patient
        if visit.pk not in labels:
            labels.update(visit_labels(patient.sessions.all()))
        entries.append(
            {
                'session_id': str(visit.pk),
                'patient': str(patient.pk),
                'patient_id': patient.patient_id,
                'patient_number': number_of(patient.patient_id),
                'visit_type': visit.visit_type,
                'label': labels[visit.pk],
                'planned_date': visit.planned_date.isoformat(),
                'window_start': _iso(visit.window_start),
                'window_end': _iso(visit.window_end),
                'state': staff_state(visit, today),
            }
        )
    return entries


def release_entries(center) -> list:
    """Patients of one center (None: without a center) whose post-op can be released."""
    patients = (
        Patient.objects.filter(
            deleted_at__isnull=True, release_hidden_at__isnull=True, center=center
        )
        .exclude(status__in=BEFORE_PRE_OP_DONE)
        .prefetch_related('sessions', 'audio_files', 'exercise_skips')
    )
    number_of = _number_parser(center)
    entries = []
    for patient in patients:
        sessions = patient.sessions.all()
        if not can_release(patient, sessions):
            continue
        visit = last_completed_visit(sessions, PRE_OP)
        done = visit.completed_at if visit else patient.pre_op_date
        entries.append(
            {
                'patient': str(patient.pk),
                'patient_id': patient.patient_id,
                'patient_number': number_of(patient.patient_id),
                'pre_op_date': _iso(timezone.localdate(done) if done else None),
            }
        )
    # Longest waiting first, unknown dates last.
    entries.sort(
        key=lambda e: (e['pre_op_date'] is None, e['pre_op_date'] or '', e['patient_id'])
    )
    return entries


def _number_parser(center):
    """Maps a patient_id to its number within the center's code, else None."""
    pattern = re.compile(rf'{re.escape(center.code)}_([0-9]+)') if center and center.code else None

    def number_of(patient_id):
        match = pattern.fullmatch(patient_id) if pattern else None
        return match[1] if match else None

    return number_of


def _iso(day):
    return day.isoformat() if day else None


# =============================================================================
# Writing (caller holds the patient lock)
# =============================================================================


def visits_of(patient) -> list:
    return list(RecordingSession.objects.filter(patient=patient))


def create_visit(patient, phase: str, visit_type: str, **fields) -> RecordingSession:
    last = (
        RecordingSession.objects.filter(patient=patient, phase=phase)
        .order_by('-session_number')
        .first()
    )
    return RecordingSession.objects.create(
        patient=patient,
        phase=phase,
        visit_type=visit_type,
        session_number=(last.session_number + 1) if last else 1,
        **fields,
    )


def ensure_pre_op_visit(patient) -> RecordingSession:
    """For patients created before visits were planned at creation."""
    visit, _ = RecordingSession.objects.get_or_create(
        patient=patient,
        phase=PRE_OP,
        session_number=1,
        defaults={'visit_type': VisitType.PRE_OP},
    )
    return visit


def _dates(planned: date, before: int, after: int) -> dict:
    return {
        'planned_date': planned,
        'window_start': planned - timedelta(days=before),
        'window_end': planned + timedelta(days=after),
    }


def _pods(sessions) -> dict:
    return {s.visit_type: s for s in sessions if s.visit_type in PODS}


def _day(visit) -> date:
    """The day a POD visit counts from: recorded if it was, else planned."""
    if visit.completed_at:
        return timezone.localdate(visit.completed_at)
    return visit.planned_date or timezone.localdate(visit.created_at)


def surgery_date(sessions) -> date | None:
    """Derived from the first POD visit; nobody enters it."""
    pods = _pods(sessions)
    first = next((t for t in PODS if t in pods), None)
    return _day(pods[first]) - timedelta(days=POD_DAY[first]) if first else None


def plan_following(patient, visit) -> None:
    """
    Plan the POD visits after *visit*, or move those already planned.

    They count from the first POD visit. One that was started, or whose date staff
    set, stays where it is. None is planned for, or opens on, the day of the POD
    visit before it.
    """
    if visit.visit_type not in PODS:
        return
    pods = _pods(visits_of(patient))
    surgery = surgery_date(pods.values())
    start = PODS.index(visit.visit_type)
    previous = pods[visit.visit_type]
    for i in range(start + 1, len(PODS)):
        pod = PODS[i]
        existing = pods.get(pod)
        if existing is None and any(t in pods for t in PODS[i + 1 :]):
            continue
        if existing is None or (
            is_open(existing) and not existing.started_at and not existing.date_fixed
        ):
            earliest = _day(previous) + timedelta(days=1)
            dates = _dates(max(surgery + timedelta(days=POD_DAY[pod]), earliest), *WINDOWS[pod])
            dates['window_start'] = max(dates['window_start'], earliest)
            if existing is None:
                existing = pods[pod] = create_visit(patient, POST_OP, pod, **dates)
            else:
                for field, value in dates.items():
                    setattr(existing, field, value)
                existing.save(update_fields=list(dates))
        previous = existing


def create_post_op_start_visit(patient, visit_type: str) -> RecordingSession:
    visit = create_visit(
        patient,
        POST_OP,
        visit_type,
        started_at=timezone.now(),
        **_dates(timezone.localdate(), *WINDOWS[VisitType(visit_type)]),
    )
    plan_following(patient, visit)
    return visit


def can_release(patient, sessions=None) -> bool:
    """
    Whether staff can release the post-op recordings: pre-op is done and nothing was
    recorded after the operation yet. Further visits do not count.
    """
    if patient.deleted_at or patient.status in BEFORE_PRE_OP_DONE:
        return False
    if sessions is None:
        sessions = patient.sessions.all()
    further = set()
    for s in sessions:
        if s.visit_type == VisitType.FURTHER:
            further.add(s.pk)
        elif s.phase == POST_OP and (s.visit_type in PODS or s.completed_at):
            return False
    return not any(
        row.phase == POST_OP and row.session_id not in further
        for row in (*patient.audio_files.all(), *patient.exercise_skips.all())
    )


def waiting_for_surgery(patient, sessions=None) -> bool:
    """Pre-op is done, post-op is not released and nothing else is open."""
    if sessions is None:
        sessions = list(patient.sessions.all())
    return (
        patient.status == Patient.Status.PRE_OP_DONE
        and can_release(patient, sessions)
        and active_visit(patient, sessions) is None
    )


def release_post_op(patient) -> RecordingSession:
    """Staff release the post-op recordings: today is POD 1, the others count from it."""
    if patient.status in BEFORE_PRE_OP_DONE:
        raise VisitError('Die Prä-OP-Aufnahme ist noch nicht abgeschlossen.', 'invalid')
    if not can_release(patient, visits_of(patient)):
        raise VisitError(
            'Die Post-OP-Aufnahmen sind bereits freigeschaltet oder begonnen.', 'invalid'
        )
    # Empty visits from before the schedule would otherwise stay the active one.
    RecordingSession.objects.filter(
        patient=patient,
        phase=POST_OP,
        visit_type=VisitType.LEGACY,
        completed_at=None,
        skipped_at=None,
    ).update(skipped_at=timezone.now())
    visit = create_visit(
        patient,
        POST_OP,
        VisitType.POD_1,
        **_dates(timezone.localdate(), *WINDOWS[VisitType.POD_1]),
    )
    plan_following(patient, visit)
    sync_status(patient)
    return visit


def _check_planned_date(planned: date) -> None:
    today = timezone.localdate()
    if planned < today:
        raise VisitError('Das geplante Datum darf nicht in der Vergangenheit liegen.', 'invalid')
    if planned > today + timedelta(days=MAX_DAYS_AHEAD):
        raise VisitError('Das geplante Datum liegt zu weit in der Zukunft.', 'invalid')


def add_visit(patient, visit_type: str, planned=None, days_before=None, days_after=None):
    """A visit added by staff."""
    visit_type = VisitType(visit_type)
    if patient.status in BEFORE_PRE_OP_DONE:
        raise VisitError('Die Prä-OP-Aufnahme ist noch nicht abgeschlossen.', 'invalid')
    if visit_type in PODS:
        pods = [s for s in visits_of(patient) if s.visit_type in PODS]
        if any(s.visit_type == visit_type for s in pods):
            raise VisitError(f'{visit_type.label} existiert bereits.', 'invalid')
        if any(is_open(s) for s in pods):
            raise VisitError('Es ist noch ein anderer POD-Termin offen.', 'invalid')
        if any(PODS.index(s.visit_type) > PODS.index(visit_type) for s in pods):
            raise VisitError('Es existiert bereits ein späterer POD-Termin.', 'invalid')
    planned = planned or timezone.localdate()
    _check_planned_date(planned)
    before, after = WINDOWS[visit_type]
    before = before if days_before is None else days_before
    after = after if days_after is None else days_after
    visit = create_visit(
        patient, POST_OP, visit_type, date_fixed=True, **_dates(planned, before, after)
    )
    plan_following(patient, visit)
    return visit


def move_visit(patient, visit, planned: date, days_before=None, days_after=None) -> None:
    if visit.phase != POST_OP or not is_open(visit) or not visit.planned_date:
        raise VisitError('Nur offene, geplante Post-OP-Termine können verschoben werden.', 'invalid')
    _check_planned_date(planned)
    before, after = WINDOWS.get(visit.visit_type, (0, 0))
    if visit.window_start:
        before = (visit.planned_date - visit.window_start).days
    if visit.window_end:
        after = (visit.window_end - visit.planned_date).days
    before = before if days_before is None else days_before
    after = after if days_after is None else days_after
    for field, value in _dates(planned, before, after).items():
        setattr(visit, field, value)
    visit.date_fixed = True
    visit.hidden_at = None
    if patient_state(visit) == 'TOO_EARLY':
        visit.started_at = None
    visit.save(
        update_fields=[
            'planned_date',
            'window_start',
            'window_end',
            'started_at',
            'date_fixed',
            'hidden_at',
        ]
    )
    plan_following(patient, visit)
    sync_status(patient)


def skip_visit(patient, visit) -> None:
    if visit.phase != POST_OP or not is_open(visit):
        raise VisitError('Nur offene Post-OP-Termine können übersprungen werden.', 'invalid')
    visit.skipped_at = timezone.now()
    visit.save(update_fields=['skipped_at'])
    plan_following(patient, visit)
    sync_status(patient)


def post_op_status(patient) -> str | None:
    """Status following from the post-op visits, or None if none was started or completed."""
    visits = [s for s in visits_of(patient) if s.phase == POST_OP]
    if any(is_open(s) and s.started_at for s in visits):
        return Patient.Status.POST_OP_STARTED
    if any(s.completed_at for s in visits):
        return Patient.Status.POST_OP_DONE
    return None


def sync_status(patient) -> None:
    """Skipping or moving the started visit must not leave the patient 'started'."""
    if patient.status != Patient.Status.POST_OP_STARTED:
        return
    status = post_op_status(patient) or Patient.Status.PRE_OP_DONE
    if status != patient.status:
        patient.status = status
        patient.save(update_fields=['status', 'updated_at'])


def recording_visit(patient) -> RecordingSession:
    """The one visit the patient link may record into right now."""
    sessions = visits_of(patient)
    visit = active_visit(patient, sessions)
    if patient.status in BEFORE_PRE_OP_DONE:
        if visit is None and patient.status == Patient.Status.CONSENT_GIVEN:
            if not any(s.phase == PRE_OP for s in sessions):
                return ensure_pre_op_visit(patient)
        if visit is None:
            raise refusal('no_visit')
        return visit
    if visit is None:
        raise refusal('no_visit')
    if patient_state(visit) == 'TOO_EARLY':
        raise refusal('too_early')
    if visit.started_at is None:
        raise refusal('not_started')
    return visit
