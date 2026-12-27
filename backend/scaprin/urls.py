from django.db import connection
from django.http import JsonResponse
from django.urls import path, re_path

from . import accounts, queue, reports
from .http import api


@api("GET")
def health(request):
    with connection.cursor() as cursor:
        cursor.execute("SELECT 1")
    return JsonResponse({"status": "ok", "service": "scaprin", "backend": "django"})


urlpatterns = [
    path("api/health", health),
    path("api/account/session", accounts.session),
    path("api/account/register", accounts.register),
    path("api/account/login", accounts.sign_in),
    path("api/account/logout", accounts.sign_out),
    path("api/account/printer-guide/seen", accounts.dismiss_printer_guide),
    path("api/account/google", accounts.google_start),
    path("api/account/google/callback", accounts.google_callback),
    path("api/print/profile", queue.profile),
    path("api/print/profile/settings", queue.counter_settings),
    path("api/print/profile/station", queue.start_station),
    path("api/print/profile/reports", reports.print_report),
    path("api/print/station", queue.station_queue),
    re_path(r"^api/print/jobs/(?P<job_id>[a-f0-9]{32})/dispatch$", queue.dispatch_report),
    path("api/print/office/members", queue.members),
    path("api/print/office/join", queue.join_office),
    re_path(r"^api/print/shops/(?P<code>[A-F0-9]{10})$", queue.shop),
    re_path(r"^api/print/shops/(?P<code>[A-F0-9]{10})/jobs$", queue.shop_jobs),
    re_path(r"^api/print/jobs/(?P<job_id>[a-f0-9]{32})$", queue.job_view),
    re_path(r"^api/print/jobs/(?P<job_id>[a-f0-9]{32})/(?P<operation>received|submit|permission|action|original|pages)(?:/\d+)?$", queue.job_view),
]
