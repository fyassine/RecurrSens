from django.contrib.admin.apps import AdminConfig


class RecurrsensAdminConfig(AdminConfig):
    default_site = 'patients.admin_site.RoleAdminSite'
