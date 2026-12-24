"""
DRF Serializers for the patients app.

Provides different serializer variants depending on the consumer:
- Admin endpoints get full detail serializers
- Patient-facing endpoints get restricted (public) serializers
- Create/update operations get dedicated serializers with validation
"""

from django.core.exceptions import ValidationError as DjangoValidationError
from django.db import transaction
from rest_framework import serializers
from rest_framework.exceptions import PermissionDenied

from . import schedule
from .models import (
    AudioFile,
    Center,
    Exercise,
    ExerciseSkip,
    Patient,
    PatientFeedback,
    RecordingSession,
)
from .permissions import _get_center, _get_role
from .services import create_patient, lock_patient, validate_manual_patient_id


def _field_errors(error: DjangoValidationError) -> serializers.ValidationError:
    return serializers.ValidationError(error.message_dict)

# =============================================================================
# Exercise Serializers
# =============================================================================


class ExerciseSerializer(serializers.ModelSerializer):
    """Read-only serializer for exercise configuration."""

    class Meta:
        model = Exercise
        fields = [
            'id',
            'exercise_id',
            'title',
            'description',
            'example_audio_url',
            'order',
            'is_active',
        ]
        read_only_fields = fields


# =============================================================================
# AudioFile Serializers
# =============================================================================


class RecordingSessionSerializer(serializers.ModelSerializer):
    """
    Serializer for recording sessions. For many=True pass `labels` (see
    schedule.visit_labels) in the context, or each label costs a query.
    """

    label = serializers.SerializerMethodField()
    state = serializers.SerializerMethodField()
    is_late = serializers.SerializerMethodField()

    def get_label(self, obj):
        labels = self.context.get('labels')
        return labels[obj.pk] if labels else schedule.visit_label(obj)

    def get_state(self, obj):
        return schedule.staff_state(obj)

    def get_is_late(self, obj):
        return schedule.is_late(obj)

    class Meta:
        model = RecordingSession
        fields = [
            'id',
            'phase',
            'session_number',
            'created_at',
            'visit_date',
            'visit_type',
            'label',
            'planned_date',
            'window_start',
            'window_end',
            'started_at',
            'completed_at',
            'skipped_at',
            'state',
            'is_late',
            'prediction',
            'ai_percentage_rp',
            'gradcam_prediction',
            'gradcam_percentage',
            'ai_reasoning',
            'ai_analyzed_at',
        ]
        read_only_fields = fields


class RecordingSessionVisitDateSerializer(serializers.ModelSerializer):
    """Serializer for updating a recording session's visit date (admin only)."""

    class Meta:
        model = RecordingSession
        fields = ['id', 'visit_date']
        read_only_fields = ['id']


class VisitDatesSerializer(serializers.Serializer):
    """Input for moving a visit."""

    planned_date = serializers.DateField()
    days_before = serializers.IntegerField(required=False, min_value=0, max_value=14)
    days_after = serializers.IntegerField(required=False, min_value=0, max_value=14)


class VisitCreateSerializer(VisitDatesSerializer):
    visit_type = serializers.ChoiceField(choices=['POD_1', 'POD_2', 'POD_7', 'FURTHER'])
    planned_date = serializers.DateField(required=False)


class AudioFileSerializer(serializers.ModelSerializer):
    """Full audio file metadata (admin view)."""

    class Meta:
        model = AudioFile
        fields = [
            'id',
            'patient',
            'session',
            'exercise_id',
            'phase',
            'storage_key',
            'device_info',
            'attempt_count',
            'rejected_attempts',
            'created_at',
        ]
        read_only_fields = ['id', 'created_at', 'attempt_count', 'rejected_attempts']


class AudioFileCompactSerializer(serializers.ModelSerializer):
    """Compact audio file info for nested display in patient views."""

    class Meta:
        model = AudioFile
        fields = [
            'id',
            'exercise_id',
            'phase',
            'session',
            'device_info',
            'attempt_count',
            'rejected_attempts',
            'created_at',
        ]
        read_only_fields = fields


# =============================================================================
# Feedback & Skips
# =============================================================================


class PatientFeedbackSerializer(serializers.ModelSerializer):
    """Read-only serializer for patient feedback entries."""

    class Meta:
        model = PatientFeedback
        fields = ['id', 'phase', 'rating', 'comment', 'skipped', 'created_at', 'updated_at']
        read_only_fields = fields


class PatientFeedbackCreateSerializer(serializers.ModelSerializer):
    """Serializer for creating/updating patient feedback."""

    class Meta:
        model = PatientFeedback
        fields = ['phase', 'rating', 'comment', 'skipped']

    def validate(self, attrs):
        skipped = attrs.get('skipped', False)
        rating = attrs.get('rating')

        if not skipped and rating is None:
            raise serializers.ValidationError('Bewertung ist erforderlich.')

        return attrs


class ExerciseSkipSerializer(serializers.ModelSerializer):
    """Serializer for skipped exercises."""

    class Meta:
        model = ExerciseSkip
        fields = ['id', 'phase', 'exercise_id', 'attempt_count', 'rejected_attempts', 'created_at']
        read_only_fields = fields


class ExerciseSkipCreateSerializer(serializers.ModelSerializer):
    """Serializer for creating skipped exercises."""

    class Meta:
        model = ExerciseSkip
        fields = ['phase', 'exercise_id']

    def validate_exercise_id(self, value):
        if not value or not value.strip():
            raise serializers.ValidationError('exercise_id ist erforderlich.')
        return value.strip()


# =============================================================================
# Center Serializers
# =============================================================================


class CenterSerializer(serializers.ModelSerializer):
    class Meta:
        model = Center
        fields = ['id', 'name', 'code']
        read_only_fields = fields


# =============================================================================
# Patient Serializers
# =============================================================================


class CurrentPredictionsMixin(serializers.Serializer):
    """Latest valid prediction per phase, for the admin dashboards."""

    current_prediction_pre = serializers.SerializerMethodField()
    current_prediction_post = serializers.SerializerMethodField()

    def get_current_prediction_pre(self, obj):
        return obj.current_prediction('PRE_OP')

    def get_current_prediction_post(self, obj):
        return obj.current_prediction('POST_OP')


class CenterInfoMixin(serializers.Serializer):
    """Display name and code of the patient's center (null for legacy patients)."""

    center_name = serializers.ReadOnlyField(source='center.name', default=None)
    center_code = serializers.ReadOnlyField(source='center.code', default=None)


class CurrentVisitMixin(serializers.Serializer):
    """The active visit, else the last completed one, and what can be released."""

    current_visit = serializers.SerializerMethodField()
    can_release_post_op = serializers.SerializerMethodField()
    waiting_for_surgery = serializers.SerializerMethodField()

    def get_can_release_post_op(self, obj):
        return schedule.can_release(obj)

    def get_waiting_for_surgery(self, obj):
        return schedule.waiting_for_surgery(obj)

    def get_current_visit(self, obj):
        sessions = list(obj.sessions.all())
        visit = schedule.active_visit(obj, sessions) or schedule.last_completed_visit(sessions)
        if visit is None:
            return None
        data = RecordingSessionSerializer(
            visit, context={'labels': schedule.visit_labels(sessions)}
        ).data
        keys = ('id', 'visit_type', 'label', 'state', 'planned_date', 'window_start')
        return {key: data[key] for key in (*keys, 'window_end', 'is_late')}


class PatientListSerializer(
    CenterInfoMixin, CurrentPredictionsMixin, CurrentVisitMixin, serializers.ModelSerializer
):
    """
    Compact serializer for patient list view (admin dashboard).
    Includes audio file counts instead of full audio data.
    """

    audio_count_pre = serializers.SerializerMethodField()
    audio_count_post = serializers.SerializerMethodField()
    last_activity = serializers.ReadOnlyField()
    access_code_formatted = serializers.ReadOnlyField()

    class Meta:
        model = Patient
        fields = [
            'id',
            'patient_id',
            'center',
            'center_name',
            'center_code',
            'status',
            'prediction_pre',
            'prediction_post',
            'current_prediction_pre',
            'current_prediction_post',
            'audio_count_pre',
            'audio_count_post',
            'current_visit',
            'can_release_post_op',
            'waiting_for_surgery',
            'pre_op_date',
            'post_op_date',
            'deleted_at',
            'created_at',
            'updated_at',
            'last_activity',
            'access_code_formatted',
        ]
        read_only_fields = fields

    # Counted in Python so that the prefetched audio_files are used.
    def get_audio_count_pre(self, obj):
        return sum(1 for f in obj.audio_files.all() if f.phase == 'PRE_OP')

    def get_audio_count_post(self, obj):
        return sum(1 for f in obj.audio_files.all() if f.phase == 'POST_OP')


class PatientDetailSerializer(
    CenterInfoMixin, CurrentPredictionsMixin, CurrentVisitMixin, serializers.ModelSerializer
):
    """
    Full patient detail serializer (admin view).
    Includes nested audio file data and computed fields.
    """

    audio_files = AudioFileCompactSerializer(many=True, read_only=True)
    audio_files_pre = serializers.SerializerMethodField()
    audio_files_post = serializers.SerializerMethodField()
    sessions = serializers.SerializerMethodField()
    surgery_date = serializers.SerializerMethodField()
    last_activity = serializers.ReadOnlyField()
    access_code_formatted = serializers.ReadOnlyField()

    class Meta:
        model = Patient
        fields = [
            'id',
            'patient_id',
            'center',
            'center_name',
            'center_code',
            'status',
            'access_code_formatted',
            'pre_op_date',
            'post_op_date',
            # Pre-OP AI
            'prediction_pre',
            'ai_percentage_rp_pre',
            'gradcam_prediction_pre',
            'gradcam_percentage_pre',
            'ai_reasoning_pre',
            # Post-OP AI
            'prediction_post',
            'ai_percentage_rp_post',
            'gradcam_prediction_post',
            'gradcam_percentage_post',
            'ai_reasoning_post',
            'current_prediction_pre',
            'current_prediction_post',
            # Metadata
            'deleted_at',
            'created_at',
            'updated_at',
            # Sessions & Audio
            'sessions',
            'current_visit',
            'can_release_post_op',
            'waiting_for_surgery',
            'surgery_date',
            'audio_files',
            'audio_files_pre',
            'audio_files_post',
            'last_activity',
        ]
        read_only_fields = ['id', 'center', 'updated_at', 'deleted_at']

    def get_sessions(self, obj):
        sessions = list(obj.sessions.all())
        return RecordingSessionSerializer(
            sessions, many=True, context={'labels': schedule.visit_labels(sessions)}
        ).data

    def get_surgery_date(self, obj):
        day = schedule.surgery_date(obj.sessions.all())
        return day.isoformat() if day else None

    def get_audio_files_pre(self, obj):
        pre_files = obj.audio_files.filter(phase='PRE_OP')
        return AudioFileCompactSerializer(pre_files, many=True).data

    def get_audio_files_post(self, obj):
        post_files = obj.audio_files.filter(phase='POST_OP')
        return AudioFileCompactSerializer(post_files, many=True).data


class PatientPublicSerializer(serializers.ModelSerializer):
    """
    Patient-facing serializer. Omits sensitive AI internals and admin-only fields.
    Used by the patient wizard (accessed via UUID token in URL).
    Completion and skip tracking are scoped to the active visit so that every
    visit starts with a clean slate.
    """

    completed_exercise_ids = serializers.SerializerMethodField()
    skipped_exercise_ids = serializers.SerializerMethodField()
    visit = serializers.SerializerMethodField()
    waiting_for_surgery = serializers.SerializerMethodField()
    feedback_due = serializers.SerializerMethodField()

    class Meta:
        model = Patient
        fields = [
            'status',
            'patient_id',
            'completed_exercise_ids',
            'skipped_exercise_ids',
            'visit',
            'waiting_for_surgery',
            'feedback_due',
            'created_at',
        ]
        read_only_fields = fields

    def get_completed_exercise_ids(self, obj):
        visit = schedule.active_visit(obj)
        return [f.exercise_id for f in obj.audio_files.all() if visit and f.session_id == visit.pk]

    def get_skipped_exercise_ids(self, obj):
        visit = schedule.active_visit(obj)
        return [s.exercise_id for s in obj.exercise_skips.all() if visit and s.session_id == visit.pk]

    def get_visit(self, obj):
        sessions = list(obj.sessions.all())
        visit = schedule.active_visit(obj, sessions)
        if visit is None:
            return None
        return {
            # Sent back with every recording, so an outdated tab cannot record into a newer visit.
            'id': str(visit.pk),
            'label': schedule.visit_labels(sessions)[visit.pk],
            'phase': visit.phase,
            'visit_type': visit.visit_type,
            'state': schedule.patient_state(visit),
            'started': visit.started_at is not None,
            'planned_date': visit.planned_date and visit.planned_date.isoformat(),
            'window_start': visit.window_start and visit.window_start.isoformat(),
            'window_end': visit.window_end and visit.window_end.isoformat(),
        }

    def get_waiting_for_surgery(self, obj):
        return schedule.waiting_for_surgery(obj)

    def get_feedback_due(self, obj):
        return schedule.feedback_due(obj)


class PatientCreateSerializer(serializers.ModelSerializer):
    """
    Serializer for creating a new patient.

    SUPER_ADMIN chooses the center; everyone else creates in their own center and
    a `center` in the request is ignored. A blank patient_id is numbered from the
    center's code.
    """

    patient_id = serializers.CharField(
        required=False, allow_blank=True, default='', max_length=100
    )
    start_post_op = serializers.BooleanField(
        default=False,
        write_only=True,
        help_text='When true, the patient is initialised directly as POST_OP_STARTED.',
    )
    start_visit = serializers.ChoiceField(
        choices=['POD_1', 'POD_2', 'POD_7'], default='POD_1', write_only=True
    )

    class Meta:
        model = Patient
        fields = ['id', 'patient_id', 'center', 'start_post_op', 'start_visit']
        read_only_fields = ['id', 'center']

    def validate(self, attrs):
        user = self.context['request'].user
        attrs['patient_id'] = attrs.get('patient_id', '').strip()
        if _get_role(user) == 'SUPER_ADMIN':
            attrs['center'] = self._requested_center()
            return attrs

        center = _get_center(user)
        if center is None:
            raise PermissionDenied(
                'Ihrem Benutzerkonto ist kein Zentrum zugeordnet. '
                'Bitte wenden Sie sich an die Verwaltung.'
            )
        if center.code and attrs['patient_id']:
            raise serializers.ValidationError(
                {'patient_id': ['Patienten-IDs werden für Ihr Zentrum automatisch vergeben.']}
            )
        attrs['center'] = center
        return attrs

    def _requested_center(self) -> Center:
        raw = self.initial_data.get('center')
        if not raw:
            raise serializers.ValidationError({'center': ['Bitte wählen Sie ein Zentrum.']})
        try:
            return Center.objects.get(pk=raw)
        except (Center.DoesNotExist, DjangoValidationError, ValueError, TypeError):
            raise serializers.ValidationError({'center': ['Zentrum nicht gefunden.']}) from None

    def create(self, validated_data):
        try:
            return create_patient(
                validated_data['center'],
                validated_data['patient_id'],
                validated_data['start_post_op'],
                validated_data['start_visit'],
            )
        except DjangoValidationError as e:
            raise _field_errors(e) from None


class PatientUpdateSerializer(serializers.ModelSerializer):
    """
    Serializer for updating patient demographics and status (admin only).

    Deliberately excludes the AI prediction fields, which are written exclusively
    by the inference task via the ORM.
    """

    patient_id = serializers.CharField(max_length=100)
    created_at = serializers.DateTimeField(required=False)

    class Meta:
        model = Patient
        fields = [
            'patient_id',
            'status',
            'pre_op_date',
            'post_op_date',
            'created_at',
        ]

    def validate_patient_id(self, value):
        value = value.strip()
        if not value:
            raise serializers.ValidationError('Patienten-ID darf nicht leer sein.')
        # Only a real rename is checked, so existing IDs stay as they are.
        instance = self.instance
        if instance and value == instance.patient_id:
            return value
        try:
            validate_manual_patient_id(
                value,
                instance.center if instance else None,
                exclude_pk=instance.pk if instance else None,
            )
        except DjangoValidationError as e:
            raise serializers.ValidationError(e.message_dict['patient_id']) from None
        return value

    def validate_status(self, value):
        # The status follows from the visits (see services.advance_patient_step).
        if self.instance and value != self.instance.status:
            raise serializers.ValidationError('Der Status kann nicht manuell geändert werden.')
        return value

    def update(self, instance, validated_data):
        import logging

        logger = logging.getLogger(__name__)

        validated_data.pop('status', None)
        with transaction.atomic():
            # Re-read under the lock: a full save of a stale row would undo a
            # status change made meanwhile.
            instance = lock_patient(instance.pk)
            old_patient_id = instance.patient_id
            old_created_at = instance.created_at
            instance = super().update(instance, validated_data)

        # ── Write audit log entries ──────────────────────────────────────────
        try:
            from .models import PatientAuditLog

            changed_fields = []
            if instance.patient_id != old_patient_id:
                changed_fields.append(f'Patienten-ID: {old_patient_id} → {instance.patient_id}')
            if 'created_at' in validated_data and validated_data['created_at'] is not None:
                new_created_at = validated_data['created_at']
                # Check if date has actually changed to avoid logging identical times or tz conversions
                if old_created_at.date() != new_created_at.date():
                    old_date_str = old_created_at.strftime('%d.%m.%Y')
                    new_date_str = new_created_at.strftime('%d.%m.%Y')
                    changed_fields.append(f'Erstellungsdatum: {old_date_str} → {new_date_str}')

            if changed_fields:
                PatientAuditLog.objects.create(
                    patient=instance,
                    event_type=PatientAuditLog.EventType.EDIT,
                    event='Patientendaten bearbeitet',
                    detail='; '.join(changed_fields),
                    files=[],
                    actor=PatientAuditLog.Actor.ADMIN,
                    actor_name='admin',
                )
        except Exception:
            logger.exception('Failed to write edit audit log for patient %s', instance.id)

        return instance


# =============================================================================
# Completeness Serializer (read-only response)
# =============================================================================


class CompletenessSerializer(serializers.Serializer):
    """Response serializer for patient completeness check."""

    complete = serializers.BooleanField()
    missing = serializers.ListField(child=serializers.CharField())
    warnings = serializers.ListField(child=serializers.CharField())
