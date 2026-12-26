import os
from urllib.parse import urlsplit

from django.core.exceptions import ImproperlyConfigured

DEBUG = os.environ.get("DJANGO_DEBUG") == "true"
SECRET_KEY = os.environ.get("DJANGO_SECRET_KEY", "scaprin-local-development-only" if DEBUG else "")
if not SECRET_KEY:
    raise ImproperlyConfigured("Set DJANGO_SECRET_KEY.")

ORIGINS = [
    origin.strip().rstrip("/")
    for origin in os.environ.get("APP_ORIGIN", "http://localhost:3001").split(",")
    if origin.strip()
]
PUBLIC_ORIGIN = ORIGINS[0]
ALLOWED_HOSTS = list({urlsplit(origin).hostname for origin in ORIGINS} | {"localhost", "127.0.0.1", "backend"})
CSRF_TRUSTED_ORIGINS = ORIGINS
TRUST_PROXY = os.environ.get("TRUST_PROXY") == "true"
if TRUST_PROXY:
    SECURE_PROXY_SSL_HEADER = ("HTTP_X_FORWARDED_PROTO", "https")
SESSION_COOKIE_SECURE = CSRF_COOKIE_SECURE = PUBLIC_ORIGIN.startswith("https://")
SESSION_COOKIE_NAME = "scaprin_session"
SESSION_COOKIE_AGE = 60 * 60 * 24 * 14
CSRF_FAILURE_VIEW = "scaprin.http.csrf_failure"
DATA_UPLOAD_MAX_MEMORY_SIZE = 4096
USE_TZ = True
DEFAULT_AUTO_FIELD = "django.db.models.BigAutoField"
ROOT_URLCONF = "scaprin.urls"
INSTALLED_APPS = ["django.contrib.auth", "django.contrib.contenttypes", "django.contrib.sessions", "scaprin"]
MIDDLEWARE = [
    "django.middleware.security.SecurityMiddleware",
    "scaprin.http.api_headers",
    "django.contrib.sessions.middleware.SessionMiddleware",
    "django.middleware.csrf.CsrfViewMiddleware",
    "django.contrib.auth.middleware.AuthenticationMiddleware",
]
DATABASES = {"default": {
    "ENGINE": "django.db.backends.postgresql",
    "NAME": os.environ.get("POSTGRES_DB", "scaprin"),
    "USER": os.environ.get("POSTGRES_USER", "scaprin"),
    "PASSWORD": os.environ.get("POSTGRES_PASSWORD", ""),
    "HOST": os.environ.get("POSTGRES_HOST", "127.0.0.1"),
    "PORT": os.environ.get("POSTGRES_PORT", "5432"),
}}
AUTH_PASSWORD_VALIDATORS = [
    {"NAME": "django.contrib.auth.password_validation.UserAttributeSimilarityValidator"},
    {"NAME": "django.contrib.auth.password_validation.MinimumLengthValidator", "OPTIONS": {"min_length": 10}},
    {"NAME": "django.contrib.auth.password_validation.CommonPasswordValidator"},
    {"NAME": "django.contrib.auth.password_validation.NumericPasswordValidator"},
]
GOOGLE_CLIENT_ID = os.environ.get("GOOGLE_CLIENT_ID", "")
GOOGLE_CLIENT_SECRET = os.environ.get("GOOGLE_CLIENT_SECRET", "")
GOOGLE_REDIRECT_URI = PUBLIC_ORIGIN + "/api/account/google/callback"
