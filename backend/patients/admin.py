"""
Django Admin configuration for the patients app.
Provides a rich admin interface for managing patients, audio files, exercises, and sessions.
"""

from django.contrib import admin, messages
from django.db import transaction

from . import schedule, services
from .models import (
    AudioFile,
    Center,
    Exercise,
    ExerciseSkip,
    LoginHistory,
    Patient,
    PatientAuditLog,
    PatientFeedback,
    RecordingSession,
    UserProfile,
)


class AudioFileInline(admin.TabularInline):
    """Inline display of audio files on the Patient admin page."""

    model = AudioFile
    extra = 0
    readonly_fields = ('id', 'storage_key', 'created_at')
    fields = ('exercise_id', 'phase', 'session', 'storage_key', 'created_at')


class RecordingSessionInline(admin.TabularInline):
    """Inline display of recording sessions on the Patient admin page."""

    model = RecordingSession
    extra = 0
    readonly_fields = ('id', 'phase', 'session_number', 'created_at', 'prediction')
    fields = ('phase', 'session_number', 'created_at', 'visit_date', 'prediction')


@admin.action(description='Audiodaten löschen (Soft Delete)')
def soft_delete_patients(modeladmin, request, queryset):
    """Soft-delete selected patients: remove audio data, keep metadata."""
    for patient in queryset.filter(deleted_at__isnull=True):
        services.delete_patient_with_files(patient)


@admin.action(description='Neue POST_OP Sitzung erstellen')
def create_postop_session(modeladmin, request, queryset):
    """Plan a further visit for today for the selected patients."""
    for patient in queryset:
        try:
            services.add_visit(patient, request.user.get_username(), 'FURTHER')
        except schedule.VisitError as e:
            modeladmin.message_user(request, f'{patient.patient_id}: {e}', messages.WARNING)


def _attempts_summary(obj) -> str:
    """'3 (too_quiet×2)' — attempts in the wizard and why earlier ones were not kept."""
    if obj.attempt_count is None:
        return '—'
    reasons = services.summarize_rejected_attempts(obj.rejected_attempts)
    return f'{obj.attempt_count} ({reasons})' if reasons else str(obj.attempt_count)


class PatientLockMixin:
    """
    Saving holds the patient's row lock, and edits a row read after taking it, so a
    concurrent upload or completion is not undone. Admin views are atomic.
    """

    def get_object(self, request, object_id, from_field=None):
        obj = super().get_object(request, object_id, from_field)
        if obj is not None and request.method == 'POST':
            # On Patient itself, `patient_id` is the pseudonym.
            services.lock_patient(obj.pk if isinstance(obj, Patient) else obj.patient_id)
            obj.refresh_from_db()
        return obj


@admin.register(Patient)
class PatientAdmin(PatientLockMixin, admin.ModelAdmin):
    """Admin configuration for Patient model."""

    list_display = (
        'patient_id',
        'center',
        'status',
        'prediction_pre',
        'prediction_post',
        'audio_count_pre',
        'audio_count_post',
        'session_count',
        'is_soft_deleted',
        'created_at',
    )
    list_filter = ('status', 'prediction_pre', 'prediction_post', 'deleted_at', 'center')
    search_fields = ('patient_id',)
    readonly_fields = ('id', 'status', 'created_at', 'updated_at', 'deleted_at')
    ordering = ('-created_at',)
    actions = [soft_delete_patients, create_postop_session]

    fieldsets = (
        ('Identifikation', {'fields': ('id', 'patient_id', 'center', 'status')}),
        (
            'Datenschutz',
            {
                'fields': ('deleted_at',),
            },
        ),
        (
            'Prä-OP KI-Ergebnisse (Altbestand, ohne Besuchszuordnung)',
            {
                'fields': (
                    'pre_op_date',
                    'prediction_pre',
                    'ai_percentage_rp_pre',
                    'gradcam_prediction_pre',
                    'gradcam_percentage_pre',
                    'ai_reasoning_pre',
                ),
                'classes': ('collapse',),
            },
        ),
        (
            'Post-OP KI-Ergebnisse (Altbestand, ohne Besuchszuordnung)',
            {
                'fields': (
                    'post_op_date',
                    'prediction_post',
                    'ai_percentage_rp_post',
                    'gradcam_prediction_post',
                    'gradcam_percentage_post',
                    'ai_reasoning_post',
                ),
                'classes': ('collapse',),
            },
        ),
        (
            'Zeitstempel',
            {
                'fields': ('created_at', 'updated_at'),
                'classes': ('collapse',),
            },
        ),
    )

    inlines = [RecordingSessionInline, AudioFileInline]

    def audio_count_pre(self, obj):
        return obj.audio_files.filter(phase='PRE_OP').count()

    audio_count_pre.short_description = 'Prä-OP'

    def audio_count_post(self, obj):
        return obj.audio_files.filter(phase='POST_OP').count()

    audio_count_post.short_description = 'Post-OP'

    def session_count(self, obj):
        return obj.sessions.count()

    session_count.short_description = 'Sitzungen'

    def is_soft_deleted(self, obj):
        return obj.deleted_at is not None

    is_soft_deleted.boolean = True
    is_soft_deleted.short_description = 'Gelöscht'


@admin.register(RecordingSession)
class RecordingSessionAdmin(PatientLockMixin, admin.ModelAdmin):
    """Admin configuration for RecordingSession model."""

    list_display = (
        'patient',
        'phase',
        'session_number',
        'created_at',
        'visit_date',
        'prediction',
        'ai_percentage_rp',
    )
    list_filter = ('phase', 'prediction')
    search_fields = ('patient__patient_id',)
    readonly_fields = (
        'id',
        'created_at',
        'prediction',
        'ai_percentage_rp',
        'gradcam_prediction',
        'gradcam_percentage',
        'ai_reasoning',
        'ai_analyzed_at',
        'visit_type',
        'date_fixed',
        'planned_date',
        'window_start',
        'window_end',
        'started_at',
        'completed_at',
        'skipped_at',
    )
    raw_id_fields = ('patient',)

    def save_model(self, request, obj, form, change):
        with transaction.atomic():
            services.lock_patient(obj.patient_id)
            obj.save()


@admin.register(AudioFile)
class AudioFileAdmin(PatientLockMixin, admin.ModelAdmin):
    """Admin configuration for AudioFile model."""

    list_display = (
        'patient',
        'exercise_id',
        'phase',
        'session',
        'device_summary',
        'attempts_summary',
        'storage_key',
        'created_at',
    )
    list_filter = ('phase', 'exercise_id')
    search_fields = ('patient__patient_id', 'exercise_id', 'storage_key')
    readonly_fields = ('id', 'created_at', 'attempt_count', 'rejected_attempts')
    raw_id_fields = ('patient', 'session')

    @admin.display(description='Gerät / Mikrofon')
    def device_summary(self, obj):
        return services.summarize_device_info(obj.device_info) or '—'

    @admin.display(description='Versuche', ordering='attempt_count')
    def attempts_summary(self, obj):
        return _attempts_summary(obj)


@admin.register(Exercise)
class ExerciseAdmin(admin.ModelAdmin):
    """Admin configuration for Exercise model."""

    list_display = ('exercise_id', 'title', 'order', 'is_active')
    list_filter = ('is_active',)
    list_editable = ('order', 'is_active')
    ordering = ('order',)


@admin.register(PatientFeedback)
class PatientFeedbackAdmin(admin.ModelAdmin):
    """Admin configuration for patient feedback entries."""

    list_display = ('patient', 'phase', 'rating', 'skipped', 'created_at')
    list_filter = ('phase', 'skipped')
    search_fields = ('patient__patient_id',)
    readonly_fields = ('id', 'created_at', 'updated_at')
    ordering = ('-created_at',)
    raw_id_fields = ('patient',)


@admin.register(ExerciseSkip)
class ExerciseSkipAdmin(admin.ModelAdmin):
    """Admin configuration for skipped exercises."""

    list_display = ('patient', 'phase', 'exercise_id', 'attempts_summary', 'created_at')
    list_filter = ('phase',)
    search_fields = ('patient__patient_id', 'exercise_id')
    readonly_fields = ('id', 'created_at', 'attempt_count', 'rejected_attempts')

    @admin.display(description='Versuche', ordering='attempt_count')
    def attempts_summary(self, obj):
        return _attempts_summary(obj)
    ordering = ('-created_at',)
    raw_id_fields = ('patient',)


@admin.register(Center)
class CenterAdmin(admin.ModelAdmin):
    list_display = ('name', 'code', 'created_at')
    fields = ('name', 'code', 'id', 'created_at')
    search_fields = ('name', 'code')
    readonly_fields = ('id', 'created_at')


@admin.register(UserProfile)
class UserProfileAdmin(admin.ModelAdmin):
    list_display = ('user', 'role', 'center')
    list_filter = ('role', 'center')
    search_fields = ('user__username',)


@admin.register(LoginHistory)
class LoginHistoryAdmin(admin.ModelAdmin):
    list_display = ('user', 'ip_address', 'short_user_agent', 'created_at')
    list_filter = ('created_at',)
    search_fields = ('user__username', 'ip_address')
    readonly_fields = ('user', 'ip_address', 'user_agent', 'created_at')
    ordering = ('-created_at',)

    def short_user_agent(self, obj):
        return (obj.user_agent[:60] + '…') if len(obj.user_agent) > 60 else obj.user_agent

    short_user_agent.short_description = 'User-Agent'

    def has_add_permission(self, request):
        return False

    def has_change_permission(self, request, obj=None):
        return False


@admin.register(PatientAuditLog)
class PatientAuditLogAdmin(admin.ModelAdmin):
    """Read-only audit log viewer."""

    list_display = ('patient', 'event_type', 'event', 'actor', 'actor_name', 'created_at')
    list_filter = ('event_type', 'actor', 'created_at')
    search_fields = ('patient__patient_id', 'event', 'actor_name')
    readonly_fields = (
        'id',
        'patient',
        'event_type',
        'event',
        'detail',
        'files',
        'actor',
        'actor_name',
        'created_at',
    )
    ordering = ('-created_at',)
    raw_id_fields = ('patient',)

    def has_add_permission(self, request):
        return False

    def has_change_permission(self, request, obj=None):
        return False


# Customize admin site branding
admin.site.site_header = 'Recurrensparese Diagnose — Administration'
admin.site.site_title = 'Recurrensparese Admin'
admin.site.index_title = 'Verwaltung'
