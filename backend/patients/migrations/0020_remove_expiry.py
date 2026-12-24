"""
Retire data expiry: drop the scheduled check and relabel the unused columns.

The DatabaseScheduler keeps its own copy of beat entries, so removing the entry
from the settings is not enough. The columns stay (expires_at is NOT NULL).
"""

from django.db import migrations, models


def delete_expiry_schedule(apps, schema_editor):
    PeriodicTask = apps.get_model('django_celery_beat', 'PeriodicTask')
    PeriodicTask.objects.filter(task='patients.tasks.check_data_expiry').delete()


class Migration(migrations.Migration):

    dependencies = [
        ('patients', '0019_recording_download'),
        ('django_celery_beat', '0001_initial'),
    ]

    operations = [
        migrations.AlterField(
            model_name='patient',
            name='expires_at',
            field=models.DateTimeField(help_text='Nicht mehr verwendet', verbose_name='Läuft ab am'),
        ),
        migrations.AlterField(
            model_name='patient',
            name='last_exported_at',
            field=models.DateTimeField(blank=True, help_text='Zeitpunkt des letzten ZIP-Exports', null=True, verbose_name='Zuletzt exportiert am'),
        ),
        migrations.AlterField(
            model_name='patient',
            name='notification_sent_at',
            field=models.DateTimeField(blank=True, help_text='Nicht mehr verwendet', null=True, verbose_name='Benachrichtigung gesendet am'),
        ),
        migrations.RunPython(delete_expiry_schedule, migrations.RunPython.noop),
    ]
