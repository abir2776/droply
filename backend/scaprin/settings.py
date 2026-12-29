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
DATA_UPLOAD_MAX_MEMORY_SIZE = 8192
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
EMAIL_HOST = os.environ.get("EMAIL_HOST", "")
EMAIL_PORT = int(os.environ.get("EMAIL_PORT", "587"))
EMAIL_HOST_USER = os.environ.get("EMAIL_HOST_USER", "")
EMAIL_HOST_PASSWORD = os.environ.get("EMAIL_HOST_PASSWORD", "")
EMAIL_USE_TLS = os.environ.get("EMAIL_USE_TLS", "true") == "true"
EMAIL_USE_SSL = os.environ.get("EMAIL_USE_SSL", "false") == "true"
EMAIL_TIMEOUT = 6
DEFAULT_FROM_EMAIL = os.environ.get("DEFAULT_FROM_EMAIL") or "Scaprin <accounts@scaprin.com>"
ACCOUNT_EMAIL_ENABLED = bool(EMAIL_HOST or DEBUG)
EMAIL_BACKEND = "django.core.mail.backends.smtp.EmailBackend"
if DEBUG and not EMAIL_HOST:
    EMAIL_FILE_PATH = os.environ.get("SCAPRIN_DEV_EMAIL_DIR", "")
    EMAIL_BACKEND = "django.core.mail.backends." + ("filebased.EmailBackend" if EMAIL_FILE_PATH else "console.EmailBackend")
PASSWORD_RESET_TIMEOUT = 3600
