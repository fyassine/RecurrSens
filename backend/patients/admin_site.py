"""Django admin restricted to the application's super admins."""

from django.contrib import admin

from .permissions import SUPER_ADMIN, _get_role


class RoleAdminSite(admin.AdminSite):
    """
    Center staff must not reach /admin/ at all: it is not scoped to a center, so
    `is_staff` plus model permissions would expose every center's patients.
    """

    def has_permission(self, request):
        return super().has_permission(request) and _get_role(request.user) == SUPER_ADMIN
