from django.contrib.auth import get_user_model
from rest_framework_simplejwt.serializers import TokenObtainPairSerializer
from rest_framework_simplejwt.views import TokenObtainPairView

from . import services
from .permissions import _get_center, _get_role


class CenterTokenObtainPairSerializer(TokenObtainPairSerializer):
    @classmethod
    def get_token(cls, user):
        token = super().get_token(user)
        center = _get_center(user)
        token['role'] = _get_role(user)
        token['center_id'] = str(center.id) if center else None
        return token


class CenterTokenObtainPairView(TokenObtainPairView):
    serializer_class = CenterTokenObtainPairSerializer

    def post(self, request, *args, **kwargs):
        response = super().post(request, *args, **kwargs)
        if response.status_code == 200:
            try:
                user = get_user_model().objects.get(username=request.data.get('username'))
                services.record_login(user, request)
            except Exception:
                pass
        return response
