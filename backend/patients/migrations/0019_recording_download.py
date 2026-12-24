"""
Add per-center download marks and carry over what is known about past exports.

`Patient.last_exported_at` was only ever written by super-admin exports. So every
recording that existed at that time (created_at <= last_exported_at) is marked as
downloaded in the super-admin scope (center = NULL). No center scope is filled:
centers could not export before, so for them everything is new.
"""

import django.db.models.deletion
import django.utils.timezone
from django.conf import settings
from django.db import migrations, models


def mark_recordings_already_exported(apps, schema_editor):
    AudioFile = apps.get_model('patients', 'AudioFile')
    RecordingDownload = apps.get_model('patients', 'RecordingDownload')
    exported = AudioFile.objects.filter(
        created_at__lte=models.F('patient__last_exported_at')
    ).values_list('pk', 'patient__last_exported_at')
    RecordingDownload.objects.bulk_create(
        (
            RecordingDownload(audio_file_id=pk, downloaded_at=exported_at)
            for pk, exported_at in exported.iterator()
        ),
        batch_size=500,
    )


class Migration(migrations.Migration):

    dependencies = [
        ('patients', '0018_require_profile_for_access'),
        migrations.swappable_dependency(settings.AUTH_USER_MODEL),
    ]

    operations = [
        migrations.CreateModel(
            name='RecordingDownload',
            fields=[
                ('id', models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                ('downloaded_at', models.DateTimeField(default=django.utils.timezone.now, verbose_name='Heruntergeladen am')),
                ('audio_file', models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name='downloads', to='patients.audiofile', verbose_name='Audiodatei')),
                ('center', models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.CASCADE, related_name='+', to='patients.center', verbose_name='Zentrum')),
                ('user', models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.SET_NULL, related_name='+', to=settings.AUTH_USER_MODEL, verbose_name='Benutzer')),
            ],
            options={
                'verbose_name': 'Download',
                'verbose_name_plural': 'Downloads',
                'constraints': [models.UniqueConstraint(condition=models.Q(('center__isnull', False)), fields=('audio_file', 'center'), name='unique_download_per_center'), models.UniqueConstraint(condition=models.Q(('center__isnull', True)), fields=('audio_file',), name='unique_download_admin_scope')],
            },
        ),
        migrations.RunPython(mark_recordings_already_exported, migrations.RunPython.noop),
    ]
