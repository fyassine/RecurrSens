import django.core.validators
from django.db import migrations, models


def set_mri_code(apps, schema_editor):
    """Only the center named exactly "MRI" gets a code; all others stay empty."""
    Center = apps.get_model('patients', 'Center')
    Center.objects.filter(name='MRI').update(code='MRI')


class Migration(migrations.Migration):

    dependencies = [
        ('patients', '0016_recordingsession_ai_results'),
    ]

    operations = [
        migrations.AddField(
            model_name='center',
            name='code',
            field=models.CharField(blank=True, help_text='Kürzel für automatische Patienten-IDs, z. B. MRI → MRI_001, MRI_002. Ohne Kürzel müssen IDs von Hand eingegeben werden. Vorhandene IDs werden bei einer Änderung nicht umbenannt.', max_length=10, null=True, unique=True, validators=[django.core.validators.RegexValidator('^[A-Z0-9]{2,10}\\Z', '2 bis 10 Zeichen, nur A–Z und 0–9.')], verbose_name='Kürzel'),
        ),
        migrations.AddField(
            model_name='center',
            name='last_patient_number',
            field=models.PositiveIntegerField(default=0, editable=False),
        ),
        migrations.RunPython(set_mri_code, migrations.RunPython.noop),
    ]
