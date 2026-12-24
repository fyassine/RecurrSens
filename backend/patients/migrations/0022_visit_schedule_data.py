"""Give existing recording sessions a visit type and a completion state. Plans no dates."""

from django.db import migrations
from django.db.models import Max

PRE_OP_FINISHED = ('PRE_OP_DONE', 'POST_OP_STARTED', 'POST_OP_DONE')


def forwards(apps, schema_editor):
    RecordingSession = apps.get_model('patients', 'RecordingSession')
    db = schema_editor.connection.alias
    manager = RecordingSession.objects.using(db)

    highest_post_op = dict(
        manager.filter(phase='POST_OP')
        .values_list('patient_id')
        .annotate(number=Max('session_number'))
        .order_by()
    )
    newest_audio = dict(
        manager.values_list('pk').annotate(newest=Max('audio_files__created_at')).order_by()
    )

    changed = []
    for session in manager.select_related('patient').iterator(chunk_size=500):
        patient = session.patient
        pre_op = session.phase == 'PRE_OP'
        if pre_op:
            session.visit_type = 'PRE_OP'
            completed = patient.status in PRE_OP_FINISHED
            started = patient.status == 'CONSENT_GIVEN'
        else:
            started = (
                patient.status == 'POST_OP_STARTED'
                and session.session_number == highest_post_op[session.patient_id]
            )
            completed = not started

        if completed:
            operation_date = patient.pre_op_date if pre_op else patient.post_op_date
            session.completed_at = (
                newest_audio.get(session.pk)
                or session.visit_date
                or (operation_date if session.session_number == 1 else None)
                or session.created_at
            )
        elif started:
            session.started_at = session.created_at
        changed.append(session)

    manager.bulk_update(changed, ['visit_type', 'started_at', 'completed_at'], batch_size=500)


class Migration(migrations.Migration):
    dependencies = [('patients', '0021_visit_schedule')]

    operations = [migrations.RunPython(forwards, migrations.RunPython.noop)]
