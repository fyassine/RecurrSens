"""
DRF Serializers for the patients app.

Provides different serializer variants depending on the consumer:
- Admin endpoints get full detail serializers
- Patient-facing endpoints get restricted (public) serializers
- Create/update operations get dedicated serializers with validation
"""

from django.core.exceptions import ValidationError as DjangoValidationError
from rest_framework import serializers
from rest_framework.exceptions import PermissionDenied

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
from .services import (
    create_patient,
    get_active_session,
    trigger_inference,
    validate_manual_patient_id,
)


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
    """Serializer for recording sessions."""

    class Meta:
        model = RecordingSession
        fields = [
            'id',
            'phase',
            'session_number',
            'created_at',
            'visit_date',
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


class PatientListSerializer(
    CenterInfoMixin, CurrentPredictionsMixin, serializers.ModelSerializer
):
    """
    Compact serializer for patient list view (admin dashboard).
    Includes audio file counts instead of full audio data.
    """

    audio_count_pre = serializers.SerializerMethodField()
    audio_count_post = serializers.SerializerMethodField()
    current_post_op_session_number = serializers.SerializerMethodField()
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
            'current_post_op_session_number',
            'pre_op_date',
            'post_op_date',
            'deleted_at',
            'expires_at',
            'created_at',
            'updated_at',
            'last_activity',
            'access_code_formatted',
        ]
        read_only_fields = fields

    def get_audio_count_pre(self, obj):
        return obj.audio_files.filter(phase='PRE_OP').count()

    def get_audio_count_post(self, obj):
        return obj.audio_files.filter(phase='POST_OP').count()

    def get_current_post_op_session_number(self, obj):
        session = get_active_session(obj, 'POST_OP')
        return session.session_number if session else None


class PatientDetailSerializer(
    CenterInfoMixin, CurrentPredictionsMixin, serializers.ModelSerializer
):
    """
    Full patient detail serializer (admin view).
    Includes nested audio file data and computed fields.
    """

    audio_files = AudioFileCompactSerializer(many=True, read_only=True)
    audio_files_pre = serializers.SerializerMethodField()
    audio_files_post = serializers.SerializerMethodField()
    sessions = RecordingSessionSerializer(many=True, read_only=True)
    current_post_op_session_number = serializers.SerializerMethodField()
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
            'expires_at',
            'created_at',
            'updated_at',
            # Sessions & Audio
            'sessions',
            'current_post_op_session_number',
            'audio_files',
            'audio_files_pre',
            'audio_files_post',
            'last_activity',
        ]
        read_only_fields = ['id', 'center', 'updated_at', 'deleted_at']

    def get_audio_files_pre(self, obj):
        pre_files = obj.audio_files.filter(phase='PRE_OP')
        return AudioFileCompactSerializer(pre_files, many=True).data

    def get_audio_files_post(self, obj):
        post_files = obj.audio_files.filter(phase='POST_OP')
        return AudioFileCompactSerializer(post_files, many=True).data

    def get_current_post_op_session_number(self, obj):
        session = get_active_session(obj, 'POST_OP')
        return session.session_number if session else None


class PatientPublicSerializer(serializers.ModelSerializer):
    """
    Patient-facing serializer. Omits sensitive AI internals and admin-only fields.
    Used by the patient wizard (accessed via UUID token in URL).
    Completion and skip tracking are scoped to the active session so that
    longitudinal follow-up sessions always start with a clean slate.
    """

    completed_exercise_ids_pre = serializers.SerializerMethodField()
    completed_exercise_ids_post = serializers.SerializerMethodField()
    skipped_exercise_ids_pre = serializers.SerializerMethodField()
    skipped_exercise_ids_post = serializers.SerializerMethodField()
    feedback_submitted_pre = serializers.SerializerMethodField()
    feedback_submitted_post = serializers.SerializerMethodField()
    current_post_op_session_number = serializers.SerializerMethodField()

    class Meta:
        model = Patient
        fields = [
            'status',
            'patient_id',
            'completed_exercise_ids_pre',
            'completed_exercise_ids_post',
            'skipped_exercise_ids_pre',
            'skipped_exercise_ids_post',
            'feedback_submitted_pre',
            'feedback_submitted_post',
            'current_post_op_session_number',
            'created_at',
        ]
        read_only_fields = fields

    def get_completed_exercise_ids_pre(self, obj):
        session = get_active_session(obj, 'PRE_OP')
        if not session:
            return []
        return list(obj.audio_files.filter(session=session).values_list('exercise_id', flat=True))

    def get_completed_exercise_ids_post(self, obj):
        session = get_active_session(obj, 'POST_OP')
        if not session:
            return []
        return list(obj.audio_files.filter(session=session).values_list('exercise_id', flat=True))

    def get_skipped_exercise_ids_pre(self, obj):
        session = get_active_session(obj, 'PRE_OP')
        if not session:
            return []
        return list(
            obj.exercise_skips.filter(session=session).values_list('exercise_id', flat=True)
        )

    def get_skipped_exercise_ids_post(self, obj):
        session = get_active_session(obj, 'POST_OP')
        if not session:
            return []
        return list(
            obj.exercise_skips.filter(session=session).values_list('exercise_id', flat=True)
        )

    def get_feedback_submitted_pre(self, obj):
        return obj.feedback_entries.filter(phase='PRE_OP').exists()

    def get_feedback_submitted_post(self, obj):
        return obj.feedback_entries.filter(phase='POST_OP').exists()

    def get_current_post_op_session_number(self, obj):
        session = get_active_session(obj, 'POST_OP')
        return session.session_number if session else None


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

    class Meta:
        model = Patient
        fields = ['id', 'patient_id', 'center', 'start_post_op']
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
    expires_at = serializers.DateTimeField(required=False)

    class Meta:
        model = Patient
        fields = [
            'patient_id',
            'status',
            'pre_op_date',
            'post_op_date',
            'created_at',
            'expires_at',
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

    def update(self, instance, validated_data):
        import logging

        from django.utils import timezone

        logger = logging.getLogger(__name__)

        old_status = instance.status
        old_patient_id = instance.patient_id
        old_created_at = instance.created_at
        old_expires_at = instance.expires_at

        new_status = validated_data.get('status', old_status)

        instance = super().update(instance, validated_data)

        # ── Write audit log entries ──────────────────────────────────────────
        try:
            from .models import PatientAuditLog

            changed_fields = []
            if new_status != old_status:
                status_labels = {
                    'NEW': 'Neu',
                    'CONSENT_GIVEN': 'Einwilligung erteilt',
                    'PRE_OP_DONE': 'Prä-OP abgeschlossen',
                    'POST_OP_STARTED': 'Post-OP begonnen',
                    'POST_OP_DONE': 'Post-OP abgeschlossen',
                }
                old_label = status_labels.get(old_status, old_status)
                new_label = status_labels.get(new_status, new_status)
                PatientAuditLog.objects.create(
                    patient=instance,
                    event_type=PatientAuditLog.EventType.EDIT,
                    event='Status geändert',
                    detail=f'{old_label} → {new_label}',
                    files=[],
                    actor=PatientAuditLog.Actor.ADMIN,
                    actor_name='admin',
                )
            if instance.patient_id != old_patient_id:
                changed_fields.append(f'Patienten-ID: {old_patient_id} → {instance.patient_id}')
            if 'created_at' in validated_data and validated_data['created_at'] is not None:
                new_created_at = validated_data['created_at']
                # Check if date has actually changed to avoid logging identical times or tz conversions
                if old_created_at.date() != new_created_at.date():
                    old_date_str = old_created_at.strftime('%d.%m.%Y')
                    new_date_str = new_created_at.strftime('%d.%m.%Y')
                    changed_fields.append(f'Erstellungsdatum: {old_date_str} → {new_date_str}')
            if 'expires_at' in validated_data and validated_data['expires_at'] is not None:
                new_expires_at = validated_data['expires_at']
                if old_expires_at.date() != new_expires_at.date():
                    old_exp_str = old_expires_at.strftime('%d.%m.%Y')
                    new_exp_str = new_expires_at.strftime('%d.%m.%Y')
                    changed_fields.append(f'Ablaufdatum: {old_exp_str} → {new_exp_str}')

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

        if new_status != old_status:
            # Handle status transition side effects
            if new_status == Patient.Status.CONSENT_GIVEN:
                RecordingSession.objects.get_or_create(
                    patient=instance,
                    phase=RecordingSession.Phase.PRE_OP,
                    session_number=1,
                )
            elif new_status == Patient.Status.POST_OP_STARTED:
                RecordingSession.objects.get_or_create(
                    patient=instance,
                    phase=RecordingSession.Phase.POST_OP,
                    session_number=1,
                )

            # Update dates if not set
            now = timezone.now()
            if new_status == Patient.Status.PRE_OP_DONE and not instance.pre_op_date:
                instance.pre_op_date = now
                instance.save(update_fields=['pre_op_date'])
            elif new_status == Patient.Status.POST_OP_DONE and not instance.post_op_date:
                instance.post_op_date = now
                instance.save(update_fields=['post_op_date'])

            # Trigger inference if appropriate
            if new_status in (Patient.Status.PRE_OP_DONE, Patient.Status.POST_OP_DONE):
                phase = 'PRE_OP' if new_status == Patient.Status.PRE_OP_DONE else 'POST_OP'
                trigger_inference(instance, phase)

        return instance


# =============================================================================
# Completeness Serializer (read-only response)
# =============================================================================


class CompletenessSerializer(serializers.Serializer):
    """Response serializer for patient completeness check."""

    complete = serializers.BooleanField()
    missing = serializers.ListField(child=serializers.CharField())
    warnings = serializers.ListField(child=serializers.CharField())
