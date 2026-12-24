from django.conf import settings
from django.db import migrations, models


def give_existing_users_their_current_access(apps, schema_editor):
    """
    A user without a profile used to be treated as SUPER_ADMIN and now gets no
    access. Write that role down for the users who exist today.
    """
    User = apps.get_model(*settings.AUTH_USER_MODEL.split('.'))
    UserProfile = apps.get_model('patients', 'UserProfile')
    UserProfile.objects.bulk_create(
        UserProfile(user=user, role='SUPER_ADMIN', center=None)
        for user in User.objects.filter(profile__isnull=True)
    )


class Migration(migrations.Migration):

    dependencies = [
        ('patients', '0017_center_code_numbering'),
        migrations.swappable_dependency(settings.AUTH_USER_MODEL),
    ]

    operations = [
        migrations.AlterField(
            model_name='userprofile',
            name='role',
            field=models.CharField(choices=[('SUPER_ADMIN', 'Super Admin'), ('CENTER_USER', 'Zentrum-Benutzer')], default='CENTER_USER', max_length=20, verbose_name='Rolle'),
        ),
        migrations.RunPython(give_existing_users_their_current_access, migrations.RunPython.noop),
    ]
