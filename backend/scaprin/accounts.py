import re
import secrets
import smtplib
from urllib.parse import urlencode

import requests
from django.conf import settings
from django.contrib.auth import authenticate, get_user_model, login, logout
from django.contrib.auth.password_validation import validate_password
from django.contrib.auth.tokens import default_token_generator
from django.core import signing
from django.core.exceptions import ValidationError
from django.core.mail import send_mail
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


def email_address(data):
    email = data.get("email")
    if not isinstance(email, str) or len(email) > 150:
        raise ApiError(400, "Enter a valid email address.")
    email = email.strip().lower()
    try:
        validate_email(email)
    except ValidationError:
        raise ApiError(400, "Enter a valid email address.") from None
    return email


def password_value(data):
    password = data.get("password")
    if not isinstance(password, str) or not 1 <= len(password) <= 128:
        raise ApiError(400, "Check your password length.")
    return password


def set_password(user, password):
    try:
        validate_password(password, user)
    except ValidationError as error:
        raise ApiError(400, " ".join(error.messages)) from None
    user.set_password(password)


def send_account_link(email, action, token, subject):
    if not settings.ACCOUNT_EMAIL_ENABLED:
        raise ApiError(503, "Account email is temporarily unavailable.")
    url = settings.PUBLIC_ORIGIN + "/#" + urlencode({"action": action, "token": token})
    try:
        if not send_mail(subject, f"{subject}\n\n{url}\n\nIf you did not request this email, you can ignore it.",
                         settings.DEFAULT_FROM_EMAIL, [email]):
            raise OSError("No email was delivered.")
    except (OSError, smtplib.SMTPException):
        raise ApiError(503, "Email could not be sent. Try again shortly.") from None


@api("POST")
def register(request):
    limit(request, "register", 15)
    data = payload(request)
    email = email_address(data)
    names = [data.get("firstName"), data.get("lastName")]
    if any(not isinstance(name, str) or not 1 <= len(name.strip()) <= 150 or re.search(r"[\x00-\x1f\ud800-\udfff]", name) for name in names):
        raise ApiError(400, "Enter your first and last names.")
    if User.objects.filter(username=email).exists():
        raise ApiError(409, "An account already uses this email. Log in to continue.")
    token = signing.dumps([email, *(name.strip() for name in names)], salt="scaprin.register", compress=True)
    send_account_link(email, "verify", token, "Verify your Scaprin email")
    return account_state(request)


@api("POST")
def verify_email(request):
    limit(request, "verify-email", 20)
    data = payload(request)
    token = data.get("token")
    if not isinstance(token, str):
        raise ApiError(400, "Open the link from your verification email.")
    try:
        email, first, last = signing.loads(token, salt="scaprin.register", max_age=3600)
    except signing.BadSignature:
        raise ApiError(400, "This verification link expired or is invalid. Register again.") from None
    user = User(username=email, email=email, first_name=first, last_name=last)
    set_password(user, password_value(data))
    try:
        with transaction.atomic():
            user.save(force_insert=True)
    except IntegrityError:
        raise ApiError(409, "An account already uses this email. Log in to continue.") from None
    login(request, user)
    return account_state(request)


@api("POST")
def forgot_password(request):
    limit(request, "forgot-password", 8)
    email = email_address(payload(request))
    if not settings.ACCOUNT_EMAIL_ENABLED:
        raise ApiError(503, "Account email is temporarily unavailable.")
    user = User.objects.filter(username=email, email=email, is_active=True).first()
    if user and user.has_usable_password():
        token = default_token_generator.make_token(user)
        send_account_link(email, "reset", f"{user.pk}:{token}", "Reset your Scaprin password")
    return account_state(request)


@api("POST")
@transaction.atomic
def reset_password(request):
    limit(request, "reset-password", 15)
    data = payload(request)
    value = data.get("token")
    user_id, _, token = value.partition(":") if isinstance(value, str) else ("", "", "")
    user = User.objects.select_for_update().filter(pk=int(user_id), is_active=True).first() if (
        user_id.isascii() and user_id.isdecimal() and len(user_id) <= 10
    ) else None
    if not user or not user.has_usable_password() or not default_token_generator.check_token(user, token):
        raise ApiError(400, "This password reset link expired or is invalid. Request a new link.")
    set_password(user, password_value(data))
    user.save(update_fields=["password"])
    return account_state(request)


@api("POST")
def sign_in(request):
    limit(request, "login", 20)
    data = payload(request)
    email, password = email_address(data), password_value(data)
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
