import json
from functools import wraps

from django.conf import settings
from django.core.cache import cache
from django.core.exceptions import RequestDataTooBig
from django.http import JsonResponse


class ApiError(Exception):
    def __init__(self, status, message):
        self.status = status
        super().__init__(message)


def api(*methods):
    def decorate(view):
        @wraps(view)
        def wrapped(request, *args, **kwargs):
            try:
                if request.method not in methods:
                    raise ApiError(405, "This method is unavailable.")
                data = view(request, *args, **kwargs)
                return JsonResponse(data, safe=False) if isinstance(data, (list, dict)) else data
            except RequestDataTooBig:
                return JsonResponse({"error": "Request metadata is too large."}, status=413)
            except ApiError as error:
                return JsonResponse({"error": str(error)}, status=error.status)
        return wrapped
    return decorate


def api_headers(get_response):
    def middleware(request):
        response = get_response(request)
        response["Cache-Control"] = "no-store, private"
        response["Referrer-Policy"] = "no-referrer"
        response["X-Content-Type-Options"] = "nosniff"
        return response
    return middleware


def csrf_failure(request, reason=""):
    return JsonResponse({"error": "Your session changed. Reload the page and try again."}, status=403)


def payload(request, maximum=4096):
    if request.content_type != "application/json":
        raise ApiError(415, "Use JSON metadata. Files transfer between devices.")
    if len(request.body) > maximum:
        raise RequestDataTooBig
    try:
        data = json.loads(request.body)
    except (ValueError, UnicodeDecodeError, RecursionError):
        raise ApiError(400, "Invalid request.") from None
    if not isinstance(data, dict):
        raise ApiError(400, "Invalid request.")
    return data


def limit(request, action, maximum, window=60):
    address = request.META.get("REMOTE_ADDR", "")
    if settings.TRUST_PROXY:
        address = request.headers.get("X-Real-IP") or request.headers.get("X-Forwarded-For", address).split(",")[-1].strip()
    key = f"limit:{action}:{address[:80]}"
    if not cache.add(key, 1, window):
        try:
            count = cache.incr(key)
        except ValueError:
            cache.add(key, 1, window)
            return
        if count > maximum:
            raise ApiError(429, "Too many requests. Try again shortly.")


def require_account(request):
    if not request.user.is_authenticated:
        raise ApiError(401, "Log in to continue.")
    return request.user


def bearer(request):
    return request.headers.get("Authorization", "").removeprefix("Bearer ")
