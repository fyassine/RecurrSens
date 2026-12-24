"""
DRF Views for the patients app.

Endpoint summary:
    Admin (JWT required):
        GET    /api/patients/                  List all patients
        POST   /api/patients/                  Create a new patient
        GET    /api/patients/{token}/          Get patient details
        PATCH  /api/patients/{token}/          Update patient data
        DELETE /api/patients/{token}/          Delete patient + files
        POST   /api/patients/{token}/advance/  Advance workflow step
        GET    /api/patients/{token}/completeness/  Check data completeness
        GET    /api/patients/{token}/pdf/      Download QR code PDF
        POST   /api/patients/{token}/sessions/ Create a new recording session
        PATCH  /api/patients/{token}/sessions/{session_id}/  Update a recording session's visit date
        GET    /api/export/                    Export data as ZIP

    Patient-facing (UUID token, no JWT):
        GET    /api/p/code/{code}/             Resolve access code to UUID token
        GET    /api/p/{token}/                 Get public patient data
        PATCH  /api/p/{token}/                 Update patient demographics
        POST   /api/p/{token}/advance/         Advance workflow step
        POST   /api/p/{token}/audio/upload/    Upload audio (server-side)
        POST   /api/p/{token}/audio/presign/   Get pre-signed upload URL

    Public:
        GET    /api/exercises/                 List active exercises
        GET    /api/audio/{file_id}/           Stream audio file (proxy)
        GET    /api/audio/{file_id}/url/       Get pre-signed download URL
"""

import logging
import re
import uuid
from collections.abc import Mapping
from datetime import datetime, timedelta

from django.core.exceptions import ValidationError
from django.db import transaction
from django.http import HttpResponse, StreamingHttpResponse
from django.utils import timezone
from django.utils.http import content_disposition_header
from rest_framework import generics, status, viewsets
from rest_framework.decorators import action
from rest_framework.permissions import AllowAny, IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView
from rest_framework_simplejwt.authentication import JWTAuthentication

from . import schedule, services, signals
from .audio_validation import (
    ALLOWED_EXTENSIONS,
    extension_for_content_type,
    validate_audio_upload,
)
from .models import (
    ACCESS_CODE_LENGTH,
    AudioFile,
    Center,
    Exercise,
    ExerciseSkip,
    Patient,
    PatientAuditLog,
    PatientFeedback,
    RecordingSession,
)
from .permissions import (
    SUPER_ADMIN,
    HasDashboardRole,
    IsAdminOrPatientToken,
    IsPatientTokenValid,
    IsSuperAdmin,
    _get_center,
    _get_role,
    scope_to_center,
)
from .serializers import (
    CenterSerializer,
    CompletenessSerializer,
    ExerciseSerializer,
    ExerciseSkipCreateSerializer,
    ExerciseSkipSerializer,
    PatientCreateSerializer,
    PatientDetailSerializer,
    PatientFeedbackCreateSerializer,
    PatientFeedbackSerializer,
    PatientListSerializer,
    PatientPublicSerializer,
    PatientUpdateSerializer,
    RecordingSessionSerializer,
    RecordingSessionVisitDateSerializer,
    VisitCreateSerializer,
    VisitDatesSerializer,
)

logger = logging.getLogger(__name__)


def _audio_for_user(user, file_id):
    """Return the AudioFile if *user* may access it, else None.

    SUPER_ADMIN may access every file; anyone else is restricted to files
    belonging to patients in their own center. Returning None lets callers
    respond with 404 without leaking whether the file exists in another center.
    """
    qs = AudioFile.objects.select_related('patient')
    return scope_to_center(qs, user, field='patient__center').filter(id=file_id).first()


def _patient_for_upload(user, token):
    """Return the Patient if *user* may upload audio for it, else None.

    Anonymous callers (patient link) and SUPER_ADMIN may reach every patient; other
    logged-in users are restricted to patients in their own center.
    """
    qs = Patient.objects.all()
    if user.is_authenticated:
        qs = scope_to_center(qs, user)
    return qs.filter(id=token).first()


def _may_not_replace(user) -> bool:
    """Staff below SUPER_ADMIN may only fill empty slots; the patient link may re-record."""
    return user.is_authenticated and _get_role(user) != SUPER_ADMIN


def _staff_username(user) -> str | None:
    return user.get_username() if user.is_authenticated else None


def _find_session(session_id, **filters):
    """RecordingSession by a client-supplied id; None if unknown or malformed."""
    try:
        return RecordingSession.objects.filter(id=session_id, **filters).first()
    except (ValidationError, ValueError, TypeError):
        return None


def _recording_conflict(message):
    return Response({'error': message}, status=status.HTTP_409_CONFLICT)


def _refused(error: schedule.VisitError):
    return Response(
        {'error': str(error), 'code': error.code}, status=status.HTTP_409_CONFLICT
    )


def _session_not_found(code=status.HTTP_400_BAD_REQUEST):
    return Response({'error': 'Sitzung nicht gefunden.'}, status=code)


def _optional_uuid(value):
    """None if not sent; raises ValueError if it is not a UUID."""
    if value is None or value == '':
        return None
    return uuid.UUID(str(value))


def _patient_link_visit(patient, session_id, phase=None):
    """The visit the patient link records into; the request may not name another one."""
    visit = schedule.recording_visit(patient)
    if (session_id and session_id != visit.pk) or (phase and phase != visit.phase):
        raise schedule.refusal('wrong_visit')
    return visit


def _upload_slot(request, patient):
    """
    (phase, session) an upload goes into, or an error response. Runs under the
    patient lock. Staff may name any visit.
    """
    try:
        session_id = _optional_uuid(request.data.get('session_id'))
    except ValueError:
        return _session_not_found()

    if not request.user.is_authenticated:
        try:
            visit = _patient_link_visit(patient, session_id, request.data.get('phase'))
        except schedule.VisitError as e:
            return _refused(e)
        return visit.phase, visit

    if session_id:
        session = _find_session(session_id, patient=patient)
        return (session.phase, session) if session else _session_not_found()
    visit = schedule.active_visit(patient)
    if visit:
        return visit.phase, visit
    is_post_op = patient.status in (
        Patient.Status.POST_OP_STARTED,
        Patient.Status.POST_OP_DONE,
    )
    phase = 'POST_OP' if is_post_op else 'PRE_OP'
    return phase, services.get_active_session(patient, phase)


def _audio_storage_key(patient_id, phase, session, exercise_id, extension):
    """Build the S3 key; the session folder keeps follow-up visits from overwriting each other."""
    folder = 'post' if phase == 'POST_OP' else 'pre'
    if session:
        folder = f'{folder}_{session.session_number}'
    return f'{patient_id}/{folder}/{exercise_id}.{extension}'


def _parse_audio_storage_key(key, patient_id, exercise_id, phase):
    """Check that *key* has the shape `_audio_storage_key` builds for these values.

    Returns (is_valid, session_number); session_number is None for a folder
    without a number.
    """
    if not isinstance(key, str):
        return False, None
    parts = key.split('/')
    if len(parts) != 3 or parts[0] != str(patient_id):
        return False, None
    prefix = 'post' if phase == 'POST_OP' else 'pre'
    folder = re.fullmatch(rf'{prefix}(?:_([1-9][0-9]{{0,8}}))?', parts[1])
    extension = parts[2].rsplit('.', 1)[-1]
    if not folder or extension not in ALLOWED_EXTENSIONS:
        return False, None
    if parts[2] != f'{exercise_id}.{extension}':
        return False, None
    return True, int(folder[1]) if folder[1] else None


# =============================================================================
# Admin Patient ViewSet (JWT required)
# =============================================================================


class PatientViewSet(viewsets.ModelViewSet):
    """
    Admin-facing patient CRUD endpoints.
    Requires JWT authentication.
    """

    permission_classes = [HasDashboardRole]
    pagination_class = None
    lookup_field = 'pk'

    def get_queryset(self):
        qs = Patient.objects.select_related('center').prefetch_related(
            'audio_files', 'feedback_entries', 'exercise_skips'
        )
        if self.action in ('list', 'retrieve'):
            # Reads only: actions that create visits must not see a stale prefetch.
            qs = qs.prefetch_related('sessions')
        return scope_to_center(qs, self.request.user)

    def update(self, request, *args, **kwargs):
        # Also serves PATCH. Below SUPER_ADMIN only the operation dates are editable.
        if _get_role(request.user) != SUPER_ADMIN:
            self.get_object()  # 404 for other centers before anything else
            data = request.data
            if isinstance(data, Mapping) and set(data) - {'pre_op_date', 'post_op_date'}:
                return Response(
                    {'detail': 'Sie dürfen nur das Prä-OP- und Post-OP-Datum ändern.'},
                    status=status.HTTP_403_FORBIDDEN,
                )
        return super().update(request, *args, **kwargs)

    def destroy(self, request, *args, **kwargs):
        if _get_role(request.user) != SUPER_ADMIN:
            return Response(
                {'error': 'Nur Super-Admins dürfen Patienten löschen.'},
                status=status.HTTP_403_FORBIDDEN,
            )
        return super().destroy(request, *args, **kwargs)

    def get_serializer_class(self):
        if self.action == 'list':
            return PatientListSerializer
        if self.action == 'create':
            return PatientCreateSerializer
        if self.action in ('update', 'partial_update'):
            return PatientUpdateSerializer
        return PatientDetailSerializer

    def perform_destroy(self, instance):
        """Delete patient along with S3 audio files."""
        services.delete_patient_with_files(instance)

    # --- Custom actions ---

    @action(detail=True, methods=['post'], url_path='advance')
    def advance(self, request, pk=None):
        """Advance patient to the next workflow step."""
        patient = self.get_object()
        try:
            patient = services.advance_patient_step(patient, actor=request.user.get_username())
            return Response(
                PatientDetailSerializer(patient).data,
                status=status.HTTP_200_OK,
            )
        except ValueError as e:
            # ValueError carries a deliberate, user-facing validation message.
            return Response(
                {'error': str(e)},
                status=status.HTTP_400_BAD_REQUEST,
            )

    @action(detail=True, methods=['post'], url_path='release-post-op')
    def release_post_op(self, request, pk=None):
        """Release the post-op recordings: today becomes POD 1, POD 2 and POD 7 follow."""
        patient = self.get_object()
        try:
            services.release_post_op(patient, request.user.get_username())
        except schedule.VisitError as e:
            return Response({'error': str(e)}, status=status.HTTP_400_BAD_REQUEST)
        return Response(PatientDetailSerializer(self.get_object()).data)

    @action(detail=True, methods=['post'], url_path='hide-from-timeline')
    def hide_from_timeline(self, request, pk=None):
        """Body: {"session_ids": [...]}, or empty to hide the release suggestion."""
        patient = self.get_object()
        session_ids = request.data.get('session_ids')
        try:
            if session_ids is not None:
                if not isinstance(session_ids, list) or not session_ids:
                    raise ValueError
                session_ids = [uuid.UUID(str(i)) for i in session_ids]
        except ValueError:
            return Response({'error': 'Ungültige Termine.'}, status=status.HTTP_400_BAD_REQUEST)
        try:
            services.hide_from_timeline(patient, session_ids, request.user.get_username())
        except schedule.VisitError as e:
            return Response({'error': str(e)}, status=status.HTTP_400_BAD_REQUEST)
        return Response(status=status.HTTP_204_NO_CONTENT)

    @action(detail=True, methods=['get'], url_path='completeness')
    def completeness(self, request, pk=None):
        """Check data completeness for a patient."""
        patient = self.get_object()
        result = services.check_completeness(patient)
        return Response(
            CompletenessSerializer(result).data,
            status=status.HTTP_200_OK,
        )

    @action(detail=True, methods=['get'], url_path='pdf')
    def pdf(self, request, pk=None):
        """Generate and download the patient QR code PDF."""
        patient = self.get_object()
        try:
            pdf_bytes = services.generate_patient_pdf(patient)
            response = HttpResponse(pdf_bytes, content_type='application/pdf')
            response['Content-Disposition'] = (
                f'attachment; filename="patient_{patient.patient_id}.pdf"'
            )
            return response
        except Exception as e:
            logger.error(f'PDF generation failed for {patient.patient_id}: {e}')
            return Response(
                {'error': 'PDF-Erstellung fehlgeschlagen.'},
                status=status.HTTP_500_INTERNAL_SERVER_ERROR,
            )

    @action(detail=True, methods=['post'], url_path='sessions')
    def create_session(self, request, pk=None):
        """Plan a further visit for a patient."""
        patient = self.get_object()
        serializer = VisitCreateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = dict(serializer.validated_data)
        data['planned'] = data.pop('planned_date', None)
        try:
            visit = services.add_visit(
                patient, request.user.get_username(), data.pop('visit_type'), **data
            )
        except schedule.VisitError as e:
            return Response({'error': str(e)}, status=status.HTTP_400_BAD_REQUEST)
        # TODO: Send email notification with QR code / recording link to patient
        return Response(
            RecordingSessionSerializer(visit).data, status=status.HTTP_201_CREATED
        )

    def _visit_action(self, action_func, session_id, **kwargs):
        patient = self.get_object()
        try:
            visit = action_func(patient, session_id, self.request.user.get_username(), **kwargs)
        except RecordingSession.DoesNotExist:
            return _session_not_found(status.HTTP_404_NOT_FOUND)
        except schedule.VisitError as e:
            return Response({'error': str(e)}, status=status.HTTP_400_BAD_REQUEST)
        return Response(RecordingSessionSerializer(visit).data)

    @action(
        detail=True, methods=['post'], url_path=r'sessions/(?P<session_id>[^/.]+)/reschedule'
    )
    def reschedule_session(self, request, pk=None, session_id=None):
        self.get_object()  # 404 for other centers before validating anything
        serializer = VisitDatesSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = dict(serializer.validated_data)
        data['planned'] = data.pop('planned_date')
        return self._visit_action(services.move_visit, session_id, **data)

    @action(detail=True, methods=['post'], url_path=r'sessions/(?P<session_id>[^/.]+)/skip')
    def skip_session(self, request, pk=None, session_id=None):
        return self._visit_action(services.skip_visit, session_id)

    @action(detail=True, methods=['post'], url_path=r'sessions/(?P<session_id>[^/.]+)/complete')
    def complete_session(self, request, pk=None, session_id=None):
        return self._visit_action(services.complete_visit, session_id)

    @action(detail=True, methods=['patch'], url_path=r'sessions/(?P<session_id>[^/.]+)')
    def update_session(self, request, pk=None, session_id=None):
        """Update a recording session's visit date (admin only)."""
        patient = self.get_object()
        with transaction.atomic():
            services.lock_patient(patient.pk)
            session = _find_session(session_id, patient=patient)
            if session is None:
                return _session_not_found(status.HTTP_404_NOT_FOUND)

            serializer = RecordingSessionVisitDateSerializer(
                session, data=request.data, partial=True
            )
            serializer.is_valid(raise_exception=True)
            old_visit_date = session.visit_date
            serializer.save()

        if session.visit_date != old_visit_date:
            try:
                old_str = old_visit_date.strftime('%d.%m.%Y') if old_visit_date else '–'
                new_str = session.visit_date.strftime('%d.%m.%Y') if session.visit_date else '–'
                PatientAuditLog.objects.create(
                    patient=patient,
                    event_type=PatientAuditLog.EventType.EDIT,
                    event='Besuchsdatum bearbeitet',
                    detail=f'{schedule.visit_label(session)}: {old_str} → {new_str}',
                    files=[],
                    actor=PatientAuditLog.Actor.ADMIN,
                    actor_name=request.user.get_username(),
                )
            except Exception:
                logger.exception('Failed to write visit_date audit log for session %s', session.id)

        return Response(serializer.data, status=status.HTTP_200_OK)

    @action(detail=True, methods=['get'], url_path='activity')
    def activity(self, request, pk=None):
        """
        Return a list of activity events for the patient timeline.

        Combines database audit log entries (PatientAuditLog) with filtered
        synthesised legacy events (for actions preceding the first audit log entry,
        or for de-duplicating patient creation).
        """
        import uuid as _uuid

        patient = self.get_object()

        # Retrieve real database audit logs
        # Expiry no longer exists; old entries stay in the table but are not shown.
        audit_qs = (
            PatientAuditLog.objects.filter(patient=patient)
            .exclude(event_type=PatientAuditLog.EventType.EXPIRY)
            .order_by('-created_at')
        )

        db_events = [
            {
                'id': str(entry.id),
                'type': entry.event_type,
                'event': entry.event,
                'detail': entry.detail,
                'files': entry.files,
                'actor': entry.actor,
                'actor_name': entry.actor_name,
                'timestamp': entry.created_at.isoformat(),
            }
            for entry in audit_qs
        ]

        db_event_types = {entry.event_type for entry in audit_qs}
        earliest_db_ts = min(entry.created_at for entry in audit_qs) if audit_qs.exists() else None

        fallback_events = []

        # 1. Patient creation (if not already logged in DB)
        if 'create' not in db_event_types:
            fallback_events.append(
                {
                    'id': f'create-{patient.id}',
                    'type': 'create',
                    'event': 'Patient angelegt',
                    'detail': 'Neuer Patienteneintrag erstellt',
                    'files': [],
                    'actor': 'admin',
                    'actor_name': 'admin',
                    'timestamp': patient.created_at,
                }
            )

        # 2. Audio file uploads (preceding the earliest DB log)
        from collections import defaultdict

        audio_files = patient.audio_files.select_related('session').order_by('created_at')
        upload_groups = defaultdict(list)
        for af in audio_files:
            day_key = af.created_at.date().isoformat()
            upload_groups[(af.phase, day_key)].append(af)

        for (phase, day_key), files in upload_groups.items():
            group_ts = min(af.created_at for af in files)
            if earliest_db_ts and group_ts >= earliest_db_ts:
                continue
            phase_label = 'Prä-OP' if phase == 'PRE_OP' else 'Post-OP'
            count = len(files)
            file_labels = [
                f'Aufnahme {i + 1}' + (f' [{af.exercise_id.upper()}]' if af.exercise_id else '')
                for i, af in enumerate(files)
            ]
            fallback_events.append(
                {
                    'id': f'upload-{phase}-{day_key}-{_uuid.uuid4().hex[:6]}',
                    'type': 'upload',
                    'event': f'{phase_label} Aufnahmen hochgeladen',
                    'detail': f'{count} Aufnahme{"n" if count != 1 else ""} hinzugefügt',
                    'files': file_labels,
                    'actor': 'patient',
                    'actor_name': f'{patient.patient_id} (Patient)',
                    'timestamp': group_ts,
                }
            )

        # 3. Last export (preceding the earliest DB log)
        if patient.last_exported_at:
            if not earliest_db_ts or patient.last_exported_at < earliest_db_ts:
                fallback_events.append(
                    {
                        'id': f'export-{patient.id}',
                        'type': 'export',
                        'event': 'Patientendaten exportiert',
                        'detail': 'Vollständiger Datenexport (ZIP)',
                        'files': [],
                        'actor': 'admin',
                        'actor_name': 'admin',
                        'timestamp': patient.last_exported_at,
                    }
                )

        # 4. Soft deletion (preceding the earliest DB log)
        if patient.deleted_at:
            if not earliest_db_ts or patient.deleted_at < earliest_db_ts:
                fallback_events.append(
                    {
                        'id': f'delete-{patient.id}',
                        'type': 'delete',
                        'event': 'Patient gelöscht',
                        'detail': 'Audiodaten wurden entfernt (Soft-Löschung)',
                        'files': [],
                        'actor': 'admin',
                        'actor_name': 'admin',
                        'timestamp': patient.deleted_at,
                    }
                )

        # Format timestamps to ISO strings for fallback events
        for e in fallback_events:
            e['timestamp'] = e['timestamp'].isoformat()

        combined_events = db_events + fallback_events
        combined_events.sort(key=lambda e: e['timestamp'], reverse=True)
        return Response(combined_events, status=status.HTTP_200_OK)


# =============================================================================
# Patient-Facing Views (UUID token auth, no JWT)
# =============================================================================


class PatientCodeResolveView(APIView):
    """
    Resolves a short access code (fallback for when QR scanning fails) to the
    patient's UUID token, so the frontend can redirect into the normal
    token-based wizard flow.
    """

    authentication_classes = []
    permission_classes = [AllowAny]
    throttle_scope = 'access_code_lookup'

    def get(self, request, code):
        normalized = ''.join(ch for ch in code.upper() if ch.isalnum())
        if len(normalized) != ACCESS_CODE_LENGTH:
            return Response(
                {'error': 'Ungültiger Zugangscode.'},
                status=status.HTTP_404_NOT_FOUND,
            )
        try:
            patient = Patient.objects.get(access_code=normalized)
        except Patient.DoesNotExist:
            return Response(
                {'error': 'Ungültiger Zugangscode.'},
                status=status.HTTP_404_NOT_FOUND,
            )
        return Response({'token': str(patient.id)})


class PatientPublicView(APIView):
    """
    Patient-facing endpoint accessed via UUID token in the URL.
    Read-only: workflow transitions go through PatientPublicAdvanceView so the
    state machine (and its side effects) are never bypassed.
    """

    authentication_classes = []  # No session/JWT — UUID token in URL
    permission_classes = [IsPatientTokenValid]

    def get(self, request, token):
        """Get public patient data."""
        try:
            patient = Patient.objects.prefetch_related(
                'audio_files', 'exercise_skips', 'feedback_entries', 'sessions'
            ).get(id=token)
        except Patient.DoesNotExist:
            return Response(
                {'error': 'Patient nicht gefunden.'},
                status=status.HTTP_404_NOT_FOUND,
            )
        self._log_access(request, patient)
        serializer = PatientPublicSerializer(patient)
        return Response(serializer.data)

    def _log_access(self, request, patient):
        """
        Record a 'view' audit log entry the first time a patient accesses their
        link within a session window. The wizard polls this endpoint repeatedly
        after every action, so we throttle to avoid flooding the timeline.
        """
        try:
            recent_cutoff = timezone.now() - timedelta(minutes=30)
            already_logged = PatientAuditLog.objects.filter(
                patient=patient,
                event_type=PatientAuditLog.EventType.VIEW,
                created_at__gte=recent_cutoff,
            ).exists()
            if already_logged:
                return

            ua_info = services.parse_user_agent(request.META.get('HTTP_USER_AGENT', ''))
            device_parts = [
                part
                for part in (
                    ua_info.get('device_type'),
                    ua_info.get('browser'),
                    ua_info.get('os'),
                )
                if part
            ]
            detail = ' · '.join(device_parts)

            PatientAuditLog.objects.create(
                patient=patient,
                event_type=PatientAuditLog.EventType.VIEW,
                event='Link aufgerufen',
                detail=detail,
                files=[],
                actor=PatientAuditLog.Actor.PATIENT,
                actor_name=f'{patient.patient_id} (Patient)',
            )
        except Exception:
            logger.exception('Failed to write access audit log for patient %s', patient.id)


class PatientPublicAdvanceView(APIView):
    """Advance patient workflow step (accessed via UUID token)."""

    authentication_classes = []  # No session/JWT — UUID token in URL
    permission_classes = [IsPatientTokenValid]

    def post(self, request, token):
        try:
            patient = Patient.objects.get(id=token)
        except Patient.DoesNotExist:
            return Response(
                {'error': 'Patient nicht gefunden.'},
                status=status.HTTP_404_NOT_FOUND,
            )
        try:
            patient = services.advance_patient_step(patient, by_patient=True)
        except schedule.VisitError as e:
            return _refused(e)
        return Response(PatientPublicSerializer(patient).data, status=status.HTTP_200_OK)


class PatientFeedbackView(APIView):
    """Create or query feedback entries (UUID token auth)."""

    authentication_classes = []
    permission_classes = [IsPatientTokenValid]

    def get(self, request, token):
        phase = request.query_params.get('phase')
        if phase not in ('PRE_OP', 'POST_OP'):
            return Response(
                {'error': 'Phase muss PRE_OP oder POST_OP sein.'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        exists = PatientFeedback.objects.filter(patient_id=token, phase=phase).exists()
        return Response({'exists': exists}, status=status.HTTP_200_OK)

    def post(self, request, token):
        try:
            patient = Patient.objects.get(id=token)
        except Patient.DoesNotExist:
            return Response(
                {'error': 'Patient nicht gefunden.'},
                status=status.HTTP_404_NOT_FOUND,
            )

        serializer = PatientFeedbackCreateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        data = serializer.validated_data
        if data['phase'] != 'POST_OP':
            return _refused(schedule.refusal('feedback_not_due'))
        with transaction.atomic():
            patient = services.lock_patient(patient.pk)
            if patient.feedback_entries.filter(phase='POST_OP').exists():
                return _refused(schedule.refusal('feedback_exists'))
            if not schedule.feedback_due(patient):
                return _refused(schedule.refusal('feedback_not_due'))
            feedback = PatientFeedback.objects.create(
                patient=patient,
                phase=data['phase'],
                rating=data.get('rating'),
                comment=data.get('comment', ''),
                skipped=data.get('skipped', False),
            )

        try:
            if feedback.skipped:
                detail_str = 'Feedback für Post-OP übersprungen'
            else:
                rating_val = feedback.rating
                detail_str = f'Bewertung: {rating_val}/5 Sterne'
                if feedback.comment:
                    comment_trunc = (
                        (feedback.comment[:60] + '...')
                        if len(feedback.comment) > 63
                        else feedback.comment
                    )
                    detail_str += f' — "{comment_trunc}"'

            PatientAuditLog.objects.create(
                patient=patient,
                event_type=PatientAuditLog.EventType.EDIT,
                event='Feedback eingereicht',
                detail=detail_str,
                files=[],
                actor=PatientAuditLog.Actor.PATIENT,
                actor_name=f'{patient.patient_id} (Patient)',
            )
        except Exception:
            logger.exception(
                'Failed to write patient feedback audit log for patient %s', patient.id
            )

        return Response(
            PatientFeedbackSerializer(feedback).data, status=status.HTTP_201_CREATED
        )


class ExerciseSkipView(APIView):
    """Persist a skipped exercise (UUID token auth)."""

    authentication_classes = []
    permission_classes = [IsPatientTokenValid]

    def post(self, request, token):
        try:
            patient = Patient.objects.get(id=token)
        except Patient.DoesNotExist:
            return Response(
                {'error': 'Patient nicht gefunden.'},
                status=status.HTTP_404_NOT_FOUND,
            )

        serializer = ExerciseSkipCreateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        data = serializer.validated_data
        try:
            session_id = _optional_uuid(request.data.get('session_id'))
        except ValueError:
            return _session_not_found()
        attempt_count, rejected_attempts = services.parse_recording_attempts(
            request.data.get('recording_attempts')
        )
        defaults = {'phase': data['phase'], 'rejected_attempts': rejected_attempts}
        if attempt_count is not None:
            defaults['attempt_count'] = attempt_count
        with transaction.atomic():
            patient = services.lock_patient(patient.pk)
            try:
                visit = _patient_link_visit(patient, session_id, data['phase'])
            except schedule.VisitError as e:
                return _refused(e)
            skip, created = ExerciseSkip.objects.get_or_create(
                patient=patient,
                session=visit,
                exercise_id=data['exercise_id'],
                defaults=defaults,
            )

        if created:
            try:
                exercise = Exercise.objects.filter(exercise_id=data['exercise_id']).first()
                exercise_title = exercise.title if exercise else data['exercise_id']
                PatientAuditLog.objects.create(
                    patient=patient,
                    event_type=PatientAuditLog.EventType.EDIT,
                    event='Übung übersprungen',
                    detail=f'Übung {exercise_title} übersprungen — {schedule.visit_label(visit)}',
                    files=[],
                    actor=PatientAuditLog.Actor.PATIENT,
                    actor_name=f'{patient.patient_id} (Patient)',
                )
            except Exception:
                logger.exception(
                    'Failed to write exercise skip audit log for patient %s', patient.id
                )

        return Response(
            ExerciseSkipSerializer(skip).data,
            status=status.HTTP_201_CREATED if created else status.HTTP_200_OK,
        )


# =============================================================================
# Audio Upload Views
# =============================================================================


class AudioUploadView(APIView):
    """
    Server-side audio file upload.
    For clients that can't use pre-signed URLs directly.
    """

    authentication_classes = [
        JWTAuthentication
    ]  # JWT for admin, or UUID token via IsAdminOrPatientToken
    permission_classes = [IsAdminOrPatientToken]
    throttle_scope = 'audio_upload'

    def post(self, request, token):
        patient = _patient_for_upload(request.user, token)
        if patient is None:
            return Response(
                {'error': 'Patient nicht gefunden.'},
                status=status.HTTP_404_NOT_FOUND,
            )

        file = request.FILES.get('file')
        exercise_id = request.data.get('exerciseId') or request.data.get('exercise_id')

        if not file or not exercise_id:
            return Response(
                {'error': 'Datei und exerciseId sind erforderlich.'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        if not Exercise.objects.filter(exercise_id=exercise_id).exists():
            return Response(
                {'error': f'Unbekannte Übung: {exercise_id}.'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        try:
            extension, content_type = validate_audio_upload(file)
        except ValidationError as e:
            return Response(
                {'error': e.message if hasattr(e, 'message') else str(e)},
                status=status.HTTP_400_BAD_REQUEST,
            )

        with transaction.atomic(), signals.staff_actor(_staff_username(request.user)):
            patient = services.lock_patient(patient.pk)
            return self._store(request, token, patient, file, exercise_id, extension, content_type)

    def _store(self, request, token, patient, file, exercise_id, extension, content_type):
        """Write the recording into its slot. Runs under the patient's row lock."""
        slot = _upload_slot(request, patient)
        if isinstance(slot, Response):
            return slot
        phase, session = slot

        key = _audio_storage_key(token, phase, session, exercise_id, extension)

        if _may_not_replace(request.user) and services.recording_exists(
            patient, phase, session, exercise_id, key
        ):
            return _recording_conflict(services.RECORDING_EXISTS_MESSAGE)

        # Upload to S3
        try:
            file_data = file.read()
            services.upload_audio_to_s3(file_data, key, content_type)
        except Exception as e:
            logger.error(f'S3 upload failed for {key}: {e}')
            return Response(
                {'error': 'Datei-Upload fehlgeschlagen.'},
                status=status.HTTP_500_INTERNAL_SERVER_ERROR,
            )

        device_info_raw = request.data.get('device_info')
        ua_header = request.META.get('HTTP_USER_AGENT', '')
        device_info = services.enrich_device_info(device_info_raw, ua_header)
        attempt_count, rejected_attempts = services.parse_recording_attempts(
            request.data.get('recording_attempts')
        )
        attempt_fields = {'rejected_attempts': rejected_attempts}
        if attempt_count is not None:
            # The kept recording is itself an attempt, so never below 1.
            attempt_fields['attempt_count'] = max(1, attempt_count)

        reason = 'staff_replace' if request.user.is_authenticated else 'rerecord'
        try:
            # Savepoint, so a failed insert also keeps the replaced record and
            # leaves the surrounding transaction usable for the cleanup.
            with transaction.atomic():
                # Replace any existing record for this exercise/phase/session.
                with signals.deletion_reason(reason):
                    AudioFile.objects.filter(
                        patient=patient,
                        exercise_id=exercise_id,
                        phase=phase,
                        session=session,
                    ).delete()
                audio_file = AudioFile.objects.create(
                    patient=patient,
                    session=session,
                    exercise_id=exercise_id,
                    phase=phase,
                    storage_key=key,
                    device_info=device_info,
                    **attempt_fields,
                )
        except Exception as e:
            # Cleanup S3 if DB save fails
            logger.error(f'DB save failed for {key}, cleaning up S3: {e}')
            services.delete_unreferenced_audio(key)
            return Response(
                {'error': 'Datenbank-Fehler bei Datei-Upload.'},
                status=status.HTTP_500_INTERNAL_SERVER_ERROR,
            )

        return Response(
            {'id': str(audio_file.id), 'storage_key': key},
            status=status.HTTP_201_CREATED,
        )


class AudioPresignView(APIView):
    """
    Generate a pre-signed URL for direct client upload to S3/MinIO.
    The client uploads the file directly, then confirms by calling
    the upload endpoint to create the DB record.
    """

    # JWT only, like the upload: an admin-site session must not count as staff.
    authentication_classes = [JWTAuthentication]
    permission_classes = [IsAdminOrPatientToken]
    throttle_scope = 'audio_upload'

    def post(self, request, token):
        patient = _patient_for_upload(request.user, token)
        if patient is None:
            return Response(
                {'error': 'Patient nicht gefunden.'},
                status=status.HTTP_404_NOT_FOUND,
            )

        exercise_id = request.data.get('exerciseId') or request.data.get('exercise_id')
        content_type = request.data.get('contentType', 'audio/webm')

        if not exercise_id:
            return Response(
                {'error': 'exerciseId ist erforderlich.'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        if not Exercise.objects.filter(exercise_id=exercise_id).exists():
            return Response(
                {'error': f'Unbekannte Übung: {exercise_id}.'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        with transaction.atomic():
            patient = services.lock_patient(patient.pk)
            slot = _upload_slot(request, patient)
        if isinstance(slot, Response):
            return slot
        phase, session = slot

        extension = extension_for_content_type(content_type)
        if extension is None:
            return Response(
                {'error': 'Nicht unterstütztes Audioformat.'},
                status=status.HTTP_400_BAD_REQUEST,
            )
        key = _audio_storage_key(token, phase, session, exercise_id, extension)

        # The URL lets the client write to S3, so refuse before handing it out.
        if _may_not_replace(request.user) and services.recording_exists(
            patient, phase, session, exercise_id, key
        ):
            return _recording_conflict(services.RECORDING_EXISTS_MESSAGE)

        try:
            upload_url = services.generate_presigned_upload_url(key, content_type)
        except Exception as e:
            logger.error(f'Pre-sign URL generation failed for {key}: {e}')
            return Response(
                {'error': 'URL-Generierung fehlgeschlagen.'},
                status=status.HTTP_500_INTERNAL_SERVER_ERROR,
            )

        return Response(
            {
                'upload_url': upload_url,
                'storage_key': key,
                'phase': phase,
                'exercise_id': exercise_id,
            }
        )


class AudioPresignConfirmView(APIView):
    """
    Confirm a pre-signed upload: create the DB record after the client
    has successfully uploaded the file directly to S3.
    """

    authentication_classes = [JWTAuthentication]
    permission_classes = [IsAdminOrPatientToken]

    def post(self, request, token):
        patient = _patient_for_upload(request.user, token)
        if patient is None:
            return Response(
                {'error': 'Patient nicht gefunden.'},
                status=status.HTTP_404_NOT_FOUND,
            )

        storage_key = request.data.get('storage_key')
        exercise_id = request.data.get('exerciseId') or request.data.get('exercise_id')
        phase = request.data.get('phase', 'PRE_OP')

        if not storage_key or not exercise_id:
            return Response(
                {'error': 'storage_key und exerciseId sind erforderlich.'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        if phase not in ('PRE_OP', 'POST_OP'):
            return Response(
                {'error': 'Phase muss PRE_OP oder POST_OP sein.'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        if not Exercise.objects.filter(exercise_id=exercise_id).exists():
            return Response(
                {'error': f'Unbekannte Übung: {exercise_id}.'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        # The key comes from the client, so it must point into this patient's
        # own folder for exactly this exercise and phase.
        is_valid, session_number = _parse_audio_storage_key(
            storage_key, patient.id, exercise_id, phase
        )
        if not is_valid:
            return Response(
                {'error': 'Ungültiger storage_key.'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        device_info_raw = request.data.get('device_info')
        ua_header = request.META.get('HTTP_USER_AGENT', '')
        device_info = services.enrich_device_info(device_info_raw, ua_header)

        with transaction.atomic(), signals.staff_actor(_staff_username(request.user)):
            patient = services.lock_patient(patient.pk)

            session = None
            if session_number is not None:
                session = RecordingSession.objects.filter(
                    patient=patient, phase=phase, session_number=session_number
                ).first()
                if session is None:
                    return Response(
                        {'error': 'Sitzung nicht gefunden.'},
                        status=status.HTTP_400_BAD_REQUEST,
                    )

            from_link = not request.user.is_authenticated
            if from_link:
                try:
                    session_id = _optional_uuid(request.data.get('session_id'))
                    if session != _patient_link_visit(patient, session_id, phase):
                        raise schedule.refusal('wrong_visit')
                except schedule.VisitError as e:
                    return _refused(e)
                except ValueError:
                    return _session_not_found()

            if _may_not_replace(request.user) and services.recording_exists(
                patient, phase, session, exercise_id, storage_key
            ):
                return _recording_conflict(services.RECORDING_EXISTS_MESSAGE)

            # Verify the client actually uploaded the object before creating the DB
            # record. Without this, a client could confirm phantom files that break
            # export and completeness checks.
            if not services.audio_object_exists(storage_key):
                return Response(
                    {'error': 'Datei wurde nicht in S3 gefunden.'},
                    status=status.HTTP_400_BAD_REQUEST,
                )

            if from_link:
                # A retry or a re-recording takes the slot over instead of adding a row.
                with signals.deletion_reason('rerecord'):
                    AudioFile.objects.filter(
                        patient=patient, session=session, phase=phase, exercise_id=exercise_id
                    ).delete()
            audio_file = AudioFile.objects.create(
                patient=patient,
                session=session,
                exercise_id=exercise_id,
                phase=phase,
                storage_key=storage_key,
                device_info=device_info,
            )

        return Response(
            {'id': str(audio_file.id), 'storage_key': storage_key},
            status=status.HTTP_201_CREATED,
        )


# =============================================================================
# Audio File Reassignment (admin)
# =============================================================================


class AudioFileReassignView(APIView):
    """
    PATCH /api/audio/<file_id>/reassign/
    Reassign an audio recording to a different phase/session.
    Requires JWT (admin only).

    The S3 object is physically moved (copy + delete) to a new key that
    reflects the new phase/session, and the DB record's storage_key, phase,
    and session fields are all updated atomically so that future exports and
    streaming always resolve to the correct file location.
    """

    permission_classes = [HasDashboardRole]

    def patch(self, request, file_id):
        audio_file = _audio_for_user(request.user, file_id)
        if audio_file is None:
            return Response(
                {'error': 'Datei nicht gefunden.'},
                status=status.HTTP_404_NOT_FOUND,
            )

        new_phase = request.data.get('phase')
        new_session_id = request.data.get('session')  # UUID string or null

        if new_phase not in ('PRE_OP', 'POST_OP'):
            return Response(
                {'error': 'Phase muss PRE_OP oder POST_OP sein.'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        with transaction.atomic():
            services.lock_patient(audio_file.patient_id)
            # Re-read under the lock: a concurrent upload may have replaced it.
            audio_file = _audio_for_user(request.user, file_id)
            if audio_file is None:
                return Response(
                    {'error': 'Datei nicht gefunden.'},
                    status=status.HTTP_404_NOT_FOUND,
                )
            return self._move(audio_file, new_phase, new_session_id)

    def _move(self, audio_file, new_phase, new_session_id):
        """Move the recording to its new slot. Runs under the patient's row lock."""
        # Validate the session belongs to this patient and matches the phase
        if new_session_id:
            new_session = _find_session(
                new_session_id, patient=audio_file.patient, phase=new_phase
            )
            if new_session is None:
                return Response(
                    {'error': 'Sitzung nicht gefunden oder gehört nicht zu diesem Patienten.'},
                    status=status.HTTP_400_BAD_REQUEST,
                )
        else:
            new_session = None

        # ------------------------------------------------------------------
        # Derive the new S3 storage key so the object location always matches
        # the phase/session stored in the DB.
        #
        # Key format (mirrors AudioUploadView):
        #   {patient_uuid}/pre/{exercise}.{ext}          ← PRE_OP, no session
        #   {patient_uuid}/pre_{n}/{exercise}.{ext}      ← PRE_OP, session n
        #   {patient_uuid}/post/{exercise}.{ext}         ← POST_OP, no session
        #   {patient_uuid}/post_{n}/{exercise}.{ext}     ← POST_OP, session n
        # ------------------------------------------------------------------
        old_key = audio_file.storage_key
        ext = old_key.rsplit('.', 1)[-1] if '.' in old_key else 'webm'
        new_key = _audio_storage_key(
            audio_file.patient.id, new_phase, new_session, audio_file.exercise_id, ext
        )

        # Never move onto another recording, neither its slot nor its S3 object.
        moving = (
            new_phase != audio_file.phase
            or (new_session.pk if new_session else None) != audio_file.session_id
            or new_key != old_key
        )
        if moving and services.recording_exists(
            audio_file.patient,
            new_phase,
            new_session,
            audio_file.exercise_id,
            new_key,
            exclude_pk=audio_file.pk,
        ):
            return _recording_conflict(services.TARGET_OCCUPIED_MESSAGE)

        # Move the S3 object when the key changes
        if new_key != old_key:
            moved = services.move_audio_in_s3(old_key, new_key)
            if not moved:
                return Response(
                    {'error': 'Datei konnte nicht in S3 verschoben werden.'},
                    status=status.HTTP_500_INTERNAL_SERVER_ERROR,
                )

        audio_file.storage_key = new_key
        audio_file.phase = new_phase
        audio_file.session = new_session
        audio_file.save(update_fields=['storage_key', 'phase', 'session'])

        from .serializers import AudioFileCompactSerializer

        return Response(
            AudioFileCompactSerializer(audio_file).data,
            status=status.HTTP_200_OK,
        )


# =============================================================================
# Audio Streaming / Download
# =============================================================================


class AudioStreamUrlView(APIView):
    """Mint a short-lived signed URL for streaming an audio file.

    JWT required and center-scoped. The returned URL embeds a signed token that
    AudioStreamView validates, so native <audio> elements (which cannot send an
    Authorization header) can play the file without exposing it publicly.
    """

    permission_classes = [HasDashboardRole]

    def get(self, request, file_id):
        audio_file = _audio_for_user(request.user, file_id)
        if audio_file is None:
            return Response(
                {'error': 'Datei nicht gefunden.'},
                status=status.HTTP_404_NOT_FOUND,
            )
        token = services.sign_audio_stream_token(audio_file.id)
        return Response({'url': f'/api/audio/{audio_file.id}/?t={token}'})


class AudioStreamView(APIView):
    """
    Proxy audio file from S3/MinIO for playback.
    Authorised via a short-lived signed token (query param `t`) minted by
    AudioStreamUrlView, since <audio> elements cannot send auth headers.
    """

    permission_classes = [AllowAny]

    def get(self, request, file_id):
        token = request.query_params.get('t', '')
        if not services.verify_audio_stream_token(file_id, token):
            return Response(
                {'error': 'Ungültiger oder abgelaufener Zugriffstoken.'},
                status=status.HTTP_403_FORBIDDEN,
            )

        try:
            audio_file = AudioFile.objects.get(id=file_id)
        except AudioFile.DoesNotExist:
            return Response(
                {'error': 'Datei nicht gefunden.'},
                status=status.HTTP_404_NOT_FOUND,
            )

        data = services.get_audio_from_s3(audio_file.storage_key)
        if data is None:
            return Response(
                {'error': 'Datei konnte nicht geladen werden.'},
                status=status.HTTP_500_INTERNAL_SERVER_ERROR,
            )

        # Determine MIME type
        mime_types = {
            'mp3': 'audio/mpeg',
            'wav': 'audio/wav',
            'webm': 'audio/webm',
            'ogg': 'audio/ogg',
            'm4a': 'audio/mp4',
            'aac': 'audio/aac',
            'flac': 'audio/flac',
        }
        ext = audio_file.storage_key.rsplit('.', 1)[-1].lower()
        content_type = mime_types.get(ext, 'audio/mpeg')

        response = HttpResponse(data, content_type=content_type)
        response['Content-Length'] = len(data)
        response['Accept-Ranges'] = 'bytes'
        response['Cache-Control'] = 'public, max-age=31536000, immutable'
        return response


class AudioDownloadUrlView(APIView):
    """Get a pre-signed download URL for an audio file."""

    permission_classes = [HasDashboardRole]

    def get(self, request, file_id):
        audio_file = _audio_for_user(request.user, file_id)
        if audio_file is None:
            return Response(
                {'error': 'Datei nicht gefunden.'},
                status=status.HTTP_404_NOT_FOUND,
            )

        try:
            url = services.generate_presigned_download_url(audio_file.storage_key)
            return Response({'url': url})
        except Exception as e:
            logger.error(f'Download URL generation failed: {e}')
            return Response(
                {'error': 'URL-Generierung fehlgeschlagen.'},
                status=status.HTTP_500_INTERNAL_SERVER_ERROR,
            )


# =============================================================================
# Exercise List
# =============================================================================


class ExerciseListView(generics.ListAPIView):
    """List all active voice exercises. Public endpoint."""

    permission_classes = [AllowAny]
    serializer_class = ExerciseSerializer
    queryset = Exercise.objects.filter(is_active=True)
    pagination_class = None  # No pagination for exercises


# =============================================================================
# Data Export
# =============================================================================


class CenterListView(generics.ListAPIView):
    """Centers to choose from when a super admin creates a patient."""

    permission_classes = [IsSuperAdmin]
    serializer_class = CenterSerializer
    queryset = Center.objects.all()
    pagination_class = None


class TimelineView(APIView):
    """
    Open post-op visits of one center.

    Query params (SUPER_ADMIN only, required): center=<uuid> or center=none for
    patients without a center. Everyone else always gets their own center.
    """

    permission_classes = [HasDashboardRole]

    def get(self, request):
        if _get_role(request.user) == SUPER_ADMIN:
            raw = request.query_params.get('center', '').strip()
            if not raw:
                return Response(
                    {'error': 'Bitte wählen Sie ein Zentrum.'},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            center = None
            if raw != 'none':
                try:
                    center = Center.objects.get(pk=uuid.UUID(raw))
                except (Center.DoesNotExist, ValueError):
                    return Response(
                        {'error': 'Zentrum nicht gefunden.'},
                        status=status.HTTP_404_NOT_FOUND,
                    )
        else:
            center = _get_center(request.user)
            if center is None:
                return Response(
                    {'error': 'Ihrem Benutzerkonto ist kein Zentrum zugeordnet.'},
                    status=status.HTTP_403_FORBIDDEN,
                )
        return Response(
            {
                'today': timezone.localdate().isoformat(),
                'center': CenterSerializer(center).data if center else None,
                'entries': schedule.timeline_entries(center),
                'to_release': schedule.release_entries(center),
            }
        )


class MeView(APIView):
    """Return the current user's role and center info."""

    permission_classes = [IsAuthenticated]

    def get(self, request):
        role = _get_role(request.user)
        center = _get_center(request.user)
        return Response(
            {
                'username': request.user.username,
                'role': role,
                'center_id': str(center.id) if center else None,
                'center_name': center.name if center else None,
                'center_code': center.code if center else None,
            }
        )


class AccountInfoView(APIView):
    """Return full account info: profile, current session, and login history."""

    permission_classes = [IsAuthenticated]

    def get(self, request):
        return Response(services.get_account_info(request.user, request))


class ExportView(APIView):
    """Export the caller's patient data as a ZIP file.

    Query params:
        ids: Optional comma-separated list of patient UUIDs to export.
             When omitted, exports all patients the caller may see.
        new: "1" exports only recordings not yet downloaded by the caller's
             center (super admins share one scope); 204 if there are none.
    """

    permission_classes = [HasDashboardRole]

    def get(self, request):
        import uuid as _uuid

        ids_param = request.query_params.get('ids', '').strip()
        new_only = request.query_params.get('new') == '1'
        patient_ids = None

        if ids_param:
            patient_ids = []
            for raw in ids_param.split(','):
                raw = raw.strip()
                try:
                    patient_ids.append(str(_uuid.UUID(raw)))
                except ValueError:
                    return Response(
                        {'error': f'Ungültige Patienten-ID: {raw}'},
                        status=status.HTTP_400_BAD_REQUEST,
                    )

        patients = scope_to_center(Patient.objects.filter(deleted_at__isnull=True), request.user)
        if patient_ids is not None:
            patients = patients.filter(id__in=patient_ids)
            if not patients.exists():
                return Response(
                    {'error': 'Keine Patienten gefunden.'},
                    status=status.HTTP_404_NOT_FOUND,
                )

        scope = services.download_scope(request.user)
        try:
            selection = services.select_export(patients, scope, new_only)
            if new_only and not selection:
                return Response(status=status.HTTP_204_NO_CONTENT)
            bundle = services.build_export_zip(selection)
        except Exception as e:
            logger.error(f'Export failed: {e}')
            return Response(
                {'error': 'Export fehlgeschlagen.'},
                status=status.HTTP_500_INTERNAL_SERVER_ERROR,
            )

        if bundle.failures and not bundle.written_ids:
            bundle.file.close()
            return Response(
                {'error': 'Die Aufnahmen konnten nicht geladen werden. Bitte versuchen Sie es erneut.'},
                status=status.HTTP_502_BAD_GATEWAY,
            )

        today = datetime.now().strftime('%Y-%m-%d')
        if new_only:
            filename = f'neue_sprachproben_{today}.zip'
            detail = f'Neue Sprachproben exportiert (ZIP) — {filename}'
        else:
            # Named after a patient only if that patient is really in the caller's ZIP.
            if patient_ids and len(patient_ids) == 1:
                prefix = f'{services.safe_filename(selection[0][0].patient_id)}_export'
            else:
                prefix = 'patienten_export'
            filename = f'{prefix}_{today}.zip'
            detail = f'Datenexport (ZIP) — {filename}'

        def on_complete():
            # A HEAD request transfers nothing.
            if request.method == 'GET':
                services.record_download(bundle, scope, request.user, detail)

        response = StreamingHttpResponse(
            services.ExportStream(bundle.file, on_complete), content_type='application/zip'
        )
        response['Content-Length'] = str(bundle.size)
        response['Content-Disposition'] = content_disposition_header(True, filename)
        response['X-Export-Filename'] = filename
        if bundle.failures:
            response['X-Export-Failed'] = str(bundle.failures)
        return response
