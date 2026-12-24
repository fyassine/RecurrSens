"""
Custom DRF permissions for the patients app.

Two access patterns:
1. Admin (JWT-authenticated users) — full CRUD access, role-gated
2. Patient (UUID token in URL) — limited access to own data only

Role helpers:
  _get_role(user)   → 'SUPER_ADMIN' | 'CENTER_USER' | None (no profile: no access)
  _get_center(user) → Center instance or None
  scope_to_center(qs, user) → qs restricted to what the user may see

Restrict with `!= 'SUPER_ADMIN'`, never `== 'CENTER_USER'`, so that an unknown or
missing role gets the restricted behaviour.
"""

from django.core.exceptions import ObjectDoesNotExist
from rest_framework.permissions import BasePermission, IsAuthenticated

SUPER_ADMIN = 'SUPER_ADMIN'
NO_ROLE_MESSAGE = (
    'Ihrem Benutzerkonto ist keine Rolle zugewiesen. Bitte wenden Sie sich an die Verwaltung.'
)


def _get_role(user) -> str | None:
    """Django superusers are always SUPER_ADMIN; otherwise the profile decides."""
    if not user.is_authenticated:
        return None
    if user.is_superuser:
        return SUPER_ADMIN
    try:
        return user.profile.role
    except ObjectDoesNotExist:
        return None


def _get_center(user):
    """Return the user's Center instance, or None."""
    try:
        return user.profile.center
    except ObjectDoesNotExist:
        return None


def scope_to_center(qs, user, field: str = 'center'):
    """SUPER_ADMIN sees all; anyone else only their own center; no center, nothing."""
    role = _get_role(user)
    if role == SUPER_ADMIN:
        return qs
    center = _get_center(user) if role else None
    if center is None:
        return qs.none()
    return qs.filter(**{field: center})


class IsAdminUser(IsAuthenticated):
    """
    Standard JWT-authenticated admin user.
    Inherits from IsAuthenticated — requires valid JWT token.
    """

    pass


class HasDashboardRole(IsAuthenticated):
    """Authenticated and assigned a role. For every dashboard endpoint except /me/."""

    message = NO_ROLE_MESSAGE

    def has_permission(self, request, view):
        return super().has_permission(request, view) and _get_role(request.user) is not None


class IsSuperAdmin(IsAuthenticated):
    """Only SUPER_ADMIN role."""

    message = 'Nur Super-Admins dürfen diese Aktion ausführen.'

    def has_permission(self, request, view):
        if not super().has_permission(request, view):
            return False
        return _get_role(request.user) == SUPER_ADMIN


class IsPatientTokenValid(BasePermission):
    """
    Allows access if the request contains a valid patient UUID token.
    Used for patient-facing endpoints (wizard, audio upload).
    The token is passed as a URL parameter, not as an auth header.
    """

    def has_permission(self, request, view):
        from .models import Patient

        token = view.kwargs.get('token')
        if not token:
            return False
        return Patient.objects.filter(id=token).exists()


class IsAdminOrPatientToken(BasePermission):
    """
    Allows access if either:
    - The request has a valid JWT token (admin), OR
    - The request contains a valid patient UUID token in the URL

    Authenticated users are further limited to their center by the view.
    """

    def has_permission(self, request, view):
        # Check JWT auth first
        if request.user and request.user.is_authenticated:
            return True
        # Fall back to patient token
        return IsPatientTokenValid().has_permission(request, view)
