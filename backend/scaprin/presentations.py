import os
from pathlib import Path

import requests
from django.http import HttpResponse
from django.utils import timezone

from .http import ApiError, api, bearer, limit
from .models import Job
from .queue import job_role, station_receives

MAX_INPUT = 20 * 1024 * 1024
MAX_OUTPUT = 32 * 1024 * 1024


@api("POST")
def convert(request, job_id):
    job = Job.objects.select_related("counter").filter(pk=job_id, status__in=("draft", "pending"), expires__gt=timezone.now()).first()
    if not job or not job.counter.is_open:
        raise ApiError(404, "Print request is no longer available.")
    role = job_role(job, request.user, bearer(request))
    if role != "station" and (role != "shop" or station_receives(job.counter)):
        raise ApiError(403, "Only the receiving print device can prepare this document.")
    limit(request, f"presentation:{job.id}", 4 * max(1, len(job.sheet_files)), window=120)
    limit(request, "presentations", 30)
    content_length = request.META.get("CONTENT_LENGTH") or "0"
    if not content_length.isascii() or not content_length.isdigit() or len(content_length) > 8 or int(content_length) > MAX_INPUT + 64 * 1024:
        raise ApiError(413, "File is too large. Maximum file size is 20 MB.")
    source = request.FILES.get("file")
    expected = {"name": job.name, "size": job.size}
    extensions = (".ppt", ".pptx")
    if job.sheet_files:
        index = request.POST.get("index", "")
        if len(index) != 1 or index not in "01234567" or int(index) >= len(job.sheet_files):
            raise ApiError(400, "Choose a valid document.")
        expected = job.sheet_files[int(index)]
        extensions += (".docx",)
    extension = Path(expected["name"]).suffix.lower()
    document_type = "Word" if extension == ".docx" else "PowerPoint"
    if not source or extension not in extensions or source.size != expected["size"] or source.size > MAX_INPUT:
        raise ApiError(400, f"Choose a valid {document_type} file.")
    url = os.environ.get("PRESENTATION_CONVERTER", "")
    if not url:
        raise ApiError(503, f"{document_type} conversion is unavailable. Try a PDF export.")
    try:
        with requests.post(f"{url}/{extension[1:]}", data=source, timeout=(3, 40), stream=True) as response:
            if response.status_code == 422:
                raise ApiError(422, f"Could not convert this {document_type}. Choose a valid, unlocked file.")
            response.raise_for_status()
            output = bytearray()
            for chunk in response.iter_content(65536):
                output.extend(chunk)
                if len(output) > MAX_OUTPUT:
                    raise ApiError(422, f"The {document_type} output is too large. Try a smaller file.")
    except requests.RequestException:
        raise ApiError(503, f"{document_type} conversion is busy. Retry or export the file as PDF.") from None
    if not output.startswith(b"%PDF-"):
        raise ApiError(422, f"Could not convert this {document_type}. Choose a valid, unlocked file.")
    return HttpResponse(bytes(output), content_type="application/pdf")
