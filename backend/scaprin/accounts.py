import secrets
from urllib.parse import urlencode

import requests
from django.conf import settings
from django.contrib.auth import authenticate, get_user_model, login, logout
from django.contrib.auth.password_validation import validate_password
from django.core.exceptions import ValidationError
from django.core.validators import validate_email
from django.db import IntegrityError, transaction
from django.http import HttpResponseRedirect
from django.middleware.csrf import get_token
from google.auth.exceptions import GoogleAuthError
from google.auth.transport.requests import Request
from google.oauth2 import id_token

from .http import ApiError, api, limit, payload, require_account
from .models import GoogleIdentity, PrinterGuideSeen

User = get_user_model()


def account_state(request):
    user = request.user
    return {
        "email": user.email if user.is_authenticated else None,
        "csrf": get_token(request),
        "google": bool(settings.GOOGLE_CLIENT_ID and settings.GOOGLE_CLIENT_SECRET),
        "printerGuideSeen": user.is_authenticated and PrinterGuideSeen.objects.filter(user_id=user.pk).exists(),
    }


@api("GET")
def session(request):
    return account_state(request)


@api("POST")
def dismiss_printer_guide(request):
    user = require_account(request)
    PrinterGuideSeen.objects.get_or_create(user_id=user.pk)
    return account_state(request)


def credentials(request):
    data = payload(request)
    if not isinstance(data.get("email"), str) or not isinstance(data.get("password"), str):
        raise ApiError(400, "Enter your email and password.")
    email, password = data["email"].strip().lower(), data["password"]
    if len(email) > 150 or len(password) > 128:
        raise ApiError(400, "Check your email and password length.")
    try:
        validate_email(email)
    except ValidationError:
        raise ApiError(400, "Enter a valid email address.") from None
    return email, password


@api("POST")
def register(request):
    limit(request, "register", 15)
    email, password = credentials(request)
    user = User(username=email, email=email)
    try:
        validate_password(password, user)
        user.set_password(password)
        user.save(force_insert=True)
    except ValidationError as error:
        raise ApiError(400, " ".join(error.messages)) from None
    except IntegrityError:
        raise ApiError(409, "An account already uses this email. Log in to continue.") from None
    login(request, user)
    return account_state(request)


@api("POST")
def sign_in(request):
    limit(request, "login", 20)
    email, password = credentials(request)
    user = authenticate(request, username=email, password=password)
    if user is None:
        raise ApiError(401, "The email or password is incorrect.")
    login(request, user)
    return account_state(request)


@api("POST")
def sign_out(request):
    logout(request)
    return account_state(request)


@api("GET")
def google_start(request):
    if not settings.GOOGLE_CLIENT_ID or not settings.GOOGLE_CLIENT_SECRET:
        raise ApiError(503, "Google sign-in is not configured.")
    limit(request, "google", 20)
    state, nonce = secrets.token_urlsafe(32), secrets.token_urlsafe(32)
    request.session["google_flow"] = {"state": state, "nonce": nonce, "user": request.user.pk}

    query = urlencode({
        "client_id": settings.GOOGLE_CLIENT_ID,
        "redirect_uri": settings.GOOGLE_REDIRECT_URI,
        "response_type": "code",
        "scope": "openid email",
        "state": state,
        "nonce": nonce,
        "prompt": "select_account",
    })
    return HttpResponseRedirect(f"https://accounts.google.com/o/oauth2/v2/auth?{query}")


@api("GET")
def google_callback(request):
    flow = request.session.pop("google_flow", None)
    state, code = request.GET.get("state", ""), request.GET.get("code", "")
    if not flow or flow["state"] != state or flow["user"] != request.user.pk or not code:
        return HttpResponseRedirect("/?account=google_cancelled")
    try:
        result = requests.post("https://oauth2.googleapis.com/token", data={
            "code": code,
            "client_id": settings.GOOGLE_CLIENT_ID,
            "client_secret": settings.GOOGLE_CLIENT_SECRET,
            "redirect_uri": settings.GOOGLE_REDIRECT_URI,
            "grant_type": "authorization_code",
        }, timeout=10)
        result.raise_for_status()
        info = id_token.verify_oauth2_token(result.json()["id_token"], Request(), settings.GOOGLE_CLIENT_ID)
        subject, email = info["sub"], info["email"].strip().lower()
        validate_email(email)
        if not subject or len(subject) > 255 or len(email) > 150 or info.get("email_verified") is not True or info.get("nonce") != flow["nonce"]:
            raise ValueError("Invalid Google identity")
    except (GoogleAuthError, requests.RequestException, ValidationError, KeyError, ValueError, TypeError):
        return HttpResponseRedirect("/?account=google_failed")

    new_account = False
    try:
        with transaction.atomic():
            identity = GoogleIdentity.objects.select_related("user").filter(subject=subject).first()
            if identity:
                user = identity.user
                if flow["user"] and user.pk != flow["user"]:
                    return HttpResponseRedirect("/?account=google_conflict")
            elif request.user.is_authenticated:
                user = request.user
                if GoogleIdentity.objects.filter(user=user).exists():
                    return HttpResponseRedirect("/?account=google_conflict")
                GoogleIdentity.objects.create(user=user, subject=subject)
            else:
                if User.objects.filter(username=email).exists():
                    return HttpResponseRedirect("/?account=google_link")
                user = User(username=email, email=email)
                user.set_unusable_password()
                user.save(force_insert=True)
                GoogleIdentity.objects.create(user=user, subject=subject)
                new_account = True
    except IntegrityError:
        return HttpResponseRedirect("/?account=google_conflict")
    if not user.is_active:
        return HttpResponseRedirect("/?account=google_failed")
    login(request, user)
    return HttpResponseRedirect("/?account=google_new" if new_account else "/?account=google_ok")
