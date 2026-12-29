import re
import secrets
from datetime import timedelta
from decimal import Decimal, InvalidOperation
from hashlib import sha256
from uuid import UUID

from django.contrib.auth import get_user_model
from django.db import transaction
from django.db.models import Sum
from django.http import JsonResponse
from django.utils import timezone
from django.utils.crypto import salted_hmac
from django.views.decorators.csrf import csrf_exempt

from .http import ApiError, api, bearer, limit, payload, require_account
from .discovery import coordinates
from .models import CompletedPrint, Counter, Invitation, Job, OfficeMember

ACTIVE = ("draft", "pending", "printing")
PAPER = ("A4", "Letter", "Legal", "A3")
COLOURS = ("bw", "colour")
SIDES = ("single", "double")
HOUR = timedelta(hours=1)
JOB_NAME = re.compile(r"[^\x00-\x1f\x7f]{1,160}\.(pdf|docx|pptx?|png|jpe?g|webp)$", re.IGNORECASE)
JOB_ID = re.compile(r"[0-9a-f]{32}")


def counter_info(counter, owner=False):
    result = {
        "code": counter.code, "name": counter.name, "kind": counter.kind, "open": counter.is_open,
        "paper": counter.paper, "sides": counter.sides, "defaultColour": counter.default_colour,
        "bw": float(counter.bw), "colour": float(counter.colour),
        "paperSizes": available_sizes(counter),
    }
    if owner:
        result.update(operator=counter.operator, phone=counter.phone, autoPrint=counter.auto_print,
                      autoPageLimit=counter.auto_page_limit, stationPaired=bool(counter.station_digest),
                      stationOnline=station_online(counter), printerSizes=counter.printer_sizes,
                      locationSaved=counter.latitude is not None)
    return result


def retryable(job, now):
    # An unanswered claim may have reached Windows. Ask the operator to check the queue before retrying.
    return (
        not job.dispatch_id or job.dispatch_state in ("failed", "unconfirmed")
        or (not job.dispatch_state and job.expires <= now + timedelta(minutes=58))
    )


def info(job):
    return {
        "id": job.id, "code": f"A-{job.number}", "shopCode": job.counter.code, "name": job.name,
        "size": job.size, "pages": job.pages, "received": job.received, "fileError": job.file_error,
        "status": job.status, "dispatchState": job.dispatch_state, "canRetryPrint": job.status == "printing" and retryable(job, timezone.now()), "allowEdit": job.allow_edit, "total": float(job.total),
        "settings": job.settings, "paper": job.paper, "created": int(job.created.timestamp() * 1000),
        "operatorApproved": job.operator_approved, "downloadRequested": job.download_requested,
        "sheetFiles": job.sheet_files,
    }


def token(job):
    return salted_hmac("scaprin.print-job", job.id, algorithm="sha256").hexdigest()


def get_counter(code, lock=False):
    query = Counter.objects.select_for_update() if lock else Counter.objects
    counter = query.filter(code=code).first()
    if counter is None:
        raise ApiError(404, "Shop code unavailable. Ask the operator for their current QR code.")
    return counter


def may_submit(user, counter):
    if counter.kind == "office":
        require_member(user, counter)


def require_member(user, counter):
    if not user.is_authenticated:
        raise ApiError(401, "Log in to print at this office.")
    if counter.owner_id != user.pk and not OfficeMember.objects.filter(counter=counter, user=user).exists():
        raise ApiError(403, "Ask the office admin for an invitation to print here.")


def get_owned(user):
    counter = Counter.objects.filter(owner=user).first()
    if counter is None:
        raise ApiError(404, "Create your shop or office profile first.")
    return counter


def station_online(counter):
    return bool(counter.station_digest and counter.station_seen and counter.station_seen > timezone.now() - timedelta(seconds=20))


def available_sizes(counter):
    if counter.station_digest:
        return counter.printer_sizes if station_online(counter) else []
    return [counter.paper]


def station_receives(counter):
    return bool(counter.is_open and counter.station_digest)


def require_size(counter, paper):
    if paper not in available_sizes(counter):
        raise ApiError(409, "This size printer is not available.")


def station_digest(secret):
    return sha256(secret.encode()).hexdigest() if re.fullmatch(r"[0-9a-f]{64}", secret) else None


def dispatch_token(job):
    return salted_hmac("scaprin.print-dispatch", f"{job.id}:{job.dispatch_id}", algorithm="sha256").hexdigest()


def job_role(job, user, secret):
    digest = station_digest(secret)
    if digest and station_receives(job.counter) and secrets.compare_digest(digest, job.counter.station_digest):
        return "station"
    if digest and secrets.compare_digest(secret, token(job)):
        if job.submitter_id is not None:
            if job.submitter_id != user.pk:
                raise ApiError(403, "Log in with the account that sent this file.")
            require_member(user, job.counter)
        return "customer"
    if user.is_authenticated and user.pk == job.counter.owner_id:
        return "shop"
    raise ApiError(403, "You do not have permission to access this request.")


def public_job_response(job, status):
    return JsonResponse({**info(job), "token": token(job)}, status=status)


def close_jobs(counter, **conditions):
    now = timezone.now()
    Job.objects.filter(counter=counter, status__in=ACTIVE, **conditions).update(status="expired", expires=now + HOUR)


def purge_expired():
    now = timezone.now()
    expired = Job.objects.filter(expires__lte=now)
    expired.exclude(status__in=ACTIVE).delete()
    expired.filter(status__in=ACTIVE).update(status="expired", expires=now + HOUR)
    Invitation.objects.filter(expires__lte=now).delete()


def text_field(data, key, length, message):
    value = data.get(key)
    if not isinstance(value, str) or not 1 <= len(value.strip()) <= length or re.search(r"[\x00-\x1f\x7f\ud800-\udfff]", value):
        raise ApiError(400, message)
    return value.strip()


def price(data, key):
    try:
        value = Decimal(str(data[key]))
        if not value.is_finite() or not 0 <= value <= 1000 or value != value.quantize(Decimal("0.01")):
            raise ValueError
        return value
    except (KeyError, ValueError, InvalidOperation):
        raise ApiError(400, "Enter page prices from 0 to 1,000 with up to two decimal places.") from None


@api("GET", "POST")
def profile(request):
    user = require_account(request)
    if request.method == "GET":
        counter = Counter.objects.filter(owner=user).first()
        return {
            "counter": counter_info(counter, owner=True) if counter else None,
            "offices": [counter_info(item.counter) for item in OfficeMember.objects.select_related("counter").filter(user=user, counter__kind="office")],
        }

    data = payload(request)
    location = data.get("location")
    if location is not None:
        if not isinstance(location, dict):
            raise ApiError(400, "The device returned an invalid location.")
        latitude, longitude = coordinates(location.get("latitude"), location.get("longitude"))
    fields = {
        "name": text_field(data, "name", 60, "Enter a shop or office name."),
        "operator": text_field(data, "operator", 60, "Enter the operator’s name."),
        "phone": text_field(data, "phone", 30, "Enter a contact phone number."),
        "kind": data.get("kind"), "paper": data.get("paper"), "sides": data.get("sides"),
        "default_colour": data.get("defaultColour"), "bw": price(data, "bw"), "colour": price(data, "colour"),
    }
    if not re.fullmatch(r"[+\d][\d .()+-]{5,29}", fields["phone"]):
        raise ApiError(400, "Enter a valid contact phone number.")
    if fields["kind"] not in ("shop", "office") or fields["paper"] not in PAPER or fields["sides"] not in SIDES or fields["default_colour"] not in COLOURS:
        raise ApiError(400, "Check your counter type and printer settings.")
    with transaction.atomic():
        # Serialize the first registration and later profile edits for this owner.
        get_user_model().objects.select_for_update().get(pk=user.pk)
        counter = Counter.objects.select_for_update().filter(owner=user).first()
        if counter is None:
            limit(request, "counter", 20)
            counter = Counter(owner=user, **fields)
        else:
            if counter.kind != fields["kind"]:
                close_jobs(counter)
                counter.auto_print = False
                counter.auto_page_limit = 0
            for key, value in fields.items():
                setattr(counter, key, value)
        if location is not None and counter.kind == "shop" and counter.latitude is None:
            counter.latitude, counter.longitude = latitude, longitude
        counter.save()
    return counter_info(counter, owner=True)


@api("POST")
@transaction.atomic
def counter_settings(request):
    user = require_account(request)
    counter = Counter.objects.select_for_update().filter(owner=user).first()
    if counter is None:
        raise ApiError(404, "Create your shop or office profile first.")
    data = payload(request)
    if not data or set(data) - {"open", "autoPrint", "autoPageLimit", "disconnect"} or any(
        type(data[key]) is not bool for key in ("open", "autoPrint", "disconnect") if key in data
    ):
        raise ApiError(400, "Check your counter settings.")
    if "open" in data:
        counter.is_open = data["open"]
        if not counter.is_open:
            counter.auto_print = False
            counter.auto_page_limit = 0
            close_jobs(counter)
    if data.get("autoPrint"):
        pages = data.get("autoPageLimit")
        if type(pages) is not int or not 1 <= pages <= 10:
            raise ApiError(400, "Set an automatic print limit from 1 to 10 pages per hour.")
        if not counter.is_open or not station_online(counter) or not counter.printer_sizes:
            raise ApiError(409, "Connect an available printer in Scaprin Print first.")
        counter.auto_print, counter.auto_page_limit = True, pages
    if data.get("autoPrint") is False or data.get("disconnect"):
        counter.auto_print = False
        counter.auto_page_limit = 0
    if data.get("disconnect"):
        counter.station_digest = None
        counter.pairing_digest = counter.pairing_expires = counter.station_seen = None
        counter.printer_sizes = []
    counter.save()
    return counter_info(counter, owner=True)


@api("POST")
@transaction.atomic
def start_station(request):
    user = require_account(request)
    counter = Counter.objects.select_for_update().filter(owner=user).first()
    if counter is None:
        raise ApiError(404, "Create your shop or office profile first.")
    limit(request, "pair-station", 15)
    manual = payload(request).get("manual") is True
    ticket = secrets.token_hex(6 if manual else 32)
    counter.pairing_digest = sha256(ticket.encode()).hexdigest()
    counter.pairing_expires = timezone.now() + timedelta(minutes=5 if manual else 2)
    counter.save(update_fields=["pairing_digest", "pairing_expires"])
    return {"ticket": ticket, "name": counter.name}


@csrf_exempt
@api("POST")
@transaction.atomic
def pair_station(request):
    limit(request, "redeem-station", 20)
    ticket = bearer(request)
    digest = sha256(ticket.encode()).hexdigest() if re.fullmatch(r"(?:[a-f0-9]{12}|[a-f0-9]{64})", ticket) else None
    counter = Counter.objects.select_for_update().filter(pairing_digest=digest, pairing_expires__gt=timezone.now()).first() if digest else None
    if counter is None:
        raise ApiError(403, "The printer connection expired. Select Connect again.")
    key = secrets.token_hex(32)
    counter.station_digest = station_digest(key)
    counter.pairing_digest = counter.pairing_expires = counter.station_seen = None
    counter.printer_sizes = []
    counter.auto_print, counter.auto_page_limit = False, 0
    counter.save()
    return {"key": key}


@csrf_exempt
@api("GET", "POST")
def station_queue(request):
    digest = station_digest(bearer(request))
    counter = Counter.objects.filter(station_digest=digest).first() if digest else None
    if counter is None:
        raise ApiError(403, "This printer connection has ended.")
    now = timezone.now()
    if request.method == "POST":
        sizes = payload(request).get("paperSizes")
        if not isinstance(sizes, list) or len(sizes) > len(PAPER) or any(size not in PAPER for size in sizes):
            raise ApiError(400, "Check your paper sizes in Scaprin Print.")
        sizes = [size for size in PAPER if size in sizes]
        if sizes != counter.printer_sizes or not counter.station_seen or counter.station_seen <= now - timedelta(seconds=5):
            Counter.objects.filter(pk=counter.pk, station_digest=digest).update(station_seen=now, printer_sizes=sizes)
            counter.station_seen, counter.printer_sizes = now, sizes
    jobs = Job.objects.filter(counter=counter, status__in=("draft", "pending", "printing"), expires__gt=now) if counter.is_open else Job.objects.none()
    used = Job.objects.filter(counter=counter, auto_claimed_at__gt=now - HOUR).aggregate(total=Sum("auto_pages"))["total"] or 0
    return {"counter": counter_info(counter), "jobs": [info(job) for job in jobs.select_related("counter").order_by("created")],
            "autoPagesRemaining": max(0, counter.auto_page_limit - used) if counter.auto_print else 0}


@csrf_exempt
@api("POST")
@transaction.atomic
def dispatch_report(request, job_id):
    secret = bearer(request)
    lock_job_counter(job_id)
    job = Job.objects.select_for_update().filter(pk=job_id).first()
    if not job or not job.dispatch_id or not station_digest(secret) or not secrets.compare_digest(secret, dispatch_token(job)):
        raise ApiError(403, "This print dispatch is unavailable.")
    state = payload(request).get("state")
    if state not in ("queued", "finished", "failed", "unconfirmed"):
        raise ApiError(400, "Invalid print status.")
    now = timezone.now()
    if job.status != "printing" or job.expires <= now:
        # A matching late or repeated receipt is acknowledged without reopening the request.
        return {"status": job.status}
    if (state == "queued" and job.dispatch_state in ("failed", "unconfirmed")) or (
        state == "unconfirmed" and job.dispatch_state == "failed"
    ):
        return {"status": job.status}
    job.dispatch_state = state
    if state == "finished":
        job.status, job.expires = "ready", now + HOUR
        CompletedPrint.objects.create(
            counter_id=job.counter_id, number=job.number, name=job.name,
            completed_at=now, paper=job.paper, settings=job.settings, charge=job.total,
            printed_pages=selected_pages(job.settings["range"], job.pages) * job.settings["copies"],
        )
    job.save(update_fields=["dispatch_state", "status", "expires"])
    return {"status": job.status}


@api("GET", "POST")
@transaction.atomic
def members(request):
    user = require_account(request)
    counter = Counter.objects.select_for_update().filter(owner=user, kind="office").first()
    if counter is None:
        raise ApiError(404, "Create an office profile first.")
    if request.method == "GET":
        return list(OfficeMember.objects.filter(counter=counter).values("id", "user__email").order_by("user__email"))
    data = payload(request)
    if data.get("action") == "invite":
        limit(request, "invitation", 30)
        invite = secrets.token_urlsafe(32)
        Invitation.objects.create(counter=counter, digest=sha256(invite.encode()).hexdigest(), expires=timezone.now() + timedelta(days=1))
        return {"invite": invite}
    if data.get("action") == "remove" and type(data.get("id")) is int:
        member = OfficeMember.objects.filter(counter=counter, pk=data["id"]).first()
        if member:
            close_jobs(counter, submitter_id=member.user_id)
            member.delete()
        return {"ok": True}
    raise ApiError(400, "Choose an office member action.")


@api("POST")
@transaction.atomic
def join_office(request):
    user = require_account(request)
    limit(request, "join-office", 25)
    code = payload(request).get("invite")
    if not isinstance(code, str) or not re.fullmatch(r"[A-Za-z0-9_-]{43}", code):
        raise ApiError(400, "The office invitation is invalid.")
    digest = sha256(code.encode()).hexdigest()
    query = Invitation.objects.filter(digest=digest, expires__gt=timezone.now())
    counter_id = query.values_list("counter_id", flat=True).first()
    counter = Counter.objects.select_for_update().filter(pk=counter_id, kind="office").first() if counter_id else None
    invitation = query.first() if counter else None
    if not invitation:
        raise ApiError(404, "This invitation expired or was already used. Ask the office admin for a new link.")
    if counter.owner_id != user.pk:
        OfficeMember.objects.get_or_create(counter=counter, user=user)
        invitation.delete()
    return counter_info(counter)


@api("GET")
def shop(request, code):
    counter = get_counter(code)
    may_submit(request.user, counter)
    return counter_info(counter)


def valid_pages(value):
    return type(value) is int and 1 <= value <= 100


@api("GET", "POST")
@transaction.atomic
def shop_jobs(request, code):
    counter = get_counter(code, lock=request.method == "POST")
    now = timezone.now()
    if request.method == "GET":
        if require_account(request).pk != counter.owner_id:
            raise ApiError(403, "Only the operator can view this print queue.")
        return [info(job) for job in Job.objects.filter(counter=counter, expires__gt=now).select_related("counter").order_by("created")]

    may_submit(request.user, counter)
    if not counter.is_open:
        raise ApiError(409, "This counter is closed. Ask the operator to reopen it.")
    limit(request, "draft", 30)
    data = payload(request, maximum=8192)
    item, status = make_draft(counter, data, request.user, now)
    return public_job_response(item, status)


@api("POST")
@transaction.atomic
def shop_batch(request, code):
    counter = get_counter(code, lock=True)
    may_submit(request.user, counter)
    if not counter.is_open:
        raise ApiError(409, "This counter is closed. Ask the operator to reopen it.")
    limit(request, "draft-batch", 8)
    data = payload(request, maximum=8192)
    files = data.get("files")
    if not isinstance(files, list) or not 2 <= len(files) <= 8 or any(not isinstance(item, dict) for item in files):
        raise ApiError(400, "Choose between 2 and 8 files.")
    now = timezone.now()
    result = []
    for entry in files:
        job, _ = make_draft(counter, {**entry, "paper": data.get("paper", counter.paper)}, request.user, now, allow_sheet=False)
        if any(item["id"] == job.id for item in result):
            raise ApiError(400, "Each file must have its own request key.")
        result.append({**info(job), "token": token(job)})
    return result


def file_details(data):
    name, size = data.get("name"), data.get("size")
    if not isinstance(name, str) or len(name) > 160 or not JOB_NAME.fullmatch(name) or re.search(r"[\ud800-\udfff]", name):
        raise ApiError(400, "Choose a PDF, Word, PowerPoint or image file with a valid filename.")
    if type(size) is not int or not 1 <= size <= 20 * 1024 * 1024:
        raise ApiError(413, "File is too large. Maximum file size is 20 MB.")
    return {"name": name, "size": size}


def make_draft(counter, data, user, now, allow_sheet=True):
    sheet_files = []
    if "sheetFiles" in data:
        files = data["sheetFiles"]
        if not allow_sheet or not isinstance(files, list) or not 2 <= len(files) <= 8 or any(not isinstance(file, dict) for file in files):
            raise ApiError(400, "Choose between 2 and 8 files.")
        sheet_files = [file_details(file) for file in files]
        name, size, pages = sheet_files[0]["name"], sum(file["size"] for file in sheet_files), 1
    else:
        file = file_details(data)
        name, size, pages = file["name"], file["size"], data.get("pages")
        if not valid_pages(pages) and not (pages is None and name.lower().endswith((".pdf", ".ppt", ".pptx"))):
            raise ApiError(400, "Choose a document with 1 to 100 pages.")
    paper = data.get("paper", counter.paper)
    if paper not in PAPER:
        raise ApiError(400, "Choose a paper size.")
    submitter_id = user.pk if counter.kind == "office" else None
    key = data.get("requestKey")
    if key is not None:
        try:
            if not isinstance(key, str) or str(UUID(key)) != key or UUID(key).version != 4:
                raise ValueError
        except ValueError:
            raise ApiError(400, "Invalid print request.") from None
        prior = Job.objects.filter(counter=counter, request_key=key).first()
        if prior:
            if prior.status != "draft" or prior.expires <= now or prior.name != name or prior.size != size or prior.paper != paper or (pages is not None and prior.pages != pages) or prior.submitter_id != submitter_id or prior.sheet_files != sheet_files:
                raise ApiError(409, "This request can no longer be opened. Try again.")
            return prior, 200
    require_size(counter, paper)
    if Job.objects.filter(counter=counter, status__in=ACTIVE, expires__gt=now).count() >= 20:
        raise ApiError(503, "This print queue is full. Try again shortly.")
    counter.sequence += 1
    counter.save(update_fields=["sequence"])
    item = Job.objects.create(
        counter=counter, submitter_id=submitter_id, number=counter.sequence, request_key=key,
        name=name, size=size, pages=pages, sheet_files=sheet_files, expires=now + timedelta(minutes=15), paper=paper,
        settings={"colour": counter.default_colour, "sides": "single" if sheet_files else counter.sides, "range": "all", "copies": 1},
    )
    return item, 201


def selected_pages(value, count):
    if value == "all":
        return count
    if not isinstance(value, str) or not 1 <= len(value) <= 500:
        raise ApiError(400, "Enter a page range, for example 1-3, 5.")
    result = set()
    for part in value.split(","):
        match = re.fullmatch(r"(\d+)(?:\s*-\s*(\d+))?", part.strip(), re.ASCII)
        if not match:
            raise ApiError(400, "Enter a valid page range, for example 1-3, 5.")
        first, last = int(match[1]), int(match[2] or match[1])
        if not 1 <= first <= last <= count:
            raise ApiError(400, f"Pages must be between 1 and {count}.")
        result.update(range(first, last + 1))
    return len(result)


def submit_job(job, data, now):
    require_size(job.counter, job.paper)
    if not job.received:
        raise ApiError(409, "Keep both devices open until the file reaches the shop.")
    colour, sides, copies, page_range, allow_edit = (data.get(key) for key in ("colour", "sides", "copies", "range", "allowEdit"))
    if colour not in COLOURS or sides not in SIDES or type(copies) is not int or not 1 <= copies <= 20 or type(allow_edit) is not bool:
        raise ApiError(400, "Check the print settings. Copies must be between 1 and 20.")
    if job.sheet_files and (sides != "single" or page_range != "all"):
        raise ApiError(400, "A combined sheet prints on one side with all pages included.")
    pages = selected_pages(page_range, job.pages) * copies
    if pages > 200:
        raise ApiError(400, "Use at most 200 printed pages including copies.")
    job.settings = {"colour": colour, "sides": sides, "copies": copies, "range": page_range}
    job.total = pages * getattr(job.counter, colour)
    job.allow_edit, job.status, job.expires = allow_edit, "pending", now + HOUR


def lock_job_counter(job_id):
    counter_id = Job.objects.filter(pk=job_id).values_list("counter_id", flat=True).first()
    if counter_id is not None:
        Counter.objects.select_for_update().filter(pk=counter_id).first()


@api("POST")
@transaction.atomic
def submit_batch(request, code):
    counter = get_counter(code, lock=True)
    may_submit(request.user, counter)
    data, now = payload(request), timezone.now()
    entries = data.get("jobs")
    if not isinstance(entries, list) or not 2 <= len(entries) <= 8 or any(
        not isinstance(entry, dict) or not isinstance(entry.get("id"), str) or not JOB_ID.fullmatch(entry["id"])
        or not isinstance(entry.get("token"), str) for entry in entries
    ):
        raise ApiError(400, "Invalid print request.")
    ids = [entry["id"] for entry in entries]
    jobs = Job.objects.select_for_update().filter(counter=counter, pk__in=ids, expires__gt=now).in_bulk()
    if len(jobs) != len(ids):
        raise ApiError(409, "This request can no longer be opened. Try again.")
    for entry in entries:
        job = jobs[entry["id"]]
        job.counter = counter
        if job_role(job, request.user, entry["token"]) != "customer":
            raise ApiError(403, "Only the customer can send these files.")
    # A response lost after submission can be recovered without opening another print request.
    if any(job.status == "draft" for job in jobs.values()):
        for job in jobs.values():
            if job.status != "draft" or not counter.is_open:
                raise ApiError(409, "This request is closed.")
            submit_job(job, data, now)
            job.save()
    return [info(jobs[id]) for id in ids]


@api("GET", "POST")
@transaction.atomic
def job_view(request, job_id, operation=None):
    if operation in ("original", "pages"):
        raise ApiError(410, "Files are available only in the shop browser.")
    query = Job.objects.select_related("counter").filter(pk=job_id)
    if request.method == "POST":
        lock_job_counter(job_id)
        query = query.select_for_update(of=("self",))
    job = query.first()
    if job is None:
        raise ApiError(404, "Print request is no longer available.")
    role = job_role(job, request.user, bearer(request))
    now = timezone.now()
    if job.expires <= now:
        if job.status not in ACTIVE:
            raise ApiError(410, "Print request expired.")
        job.status = "expired"
        job.expires = now + HOUR
        if request.method == "POST":
            job.save(update_fields=["status", "expires"])
    if operation is None and request.method == "GET":
        return info(job)
    if request.method != "POST" or operation is None:
        raise ApiError(405, "This method is unavailable.")
    if job.status not in ACTIVE:
        raise ApiError(409, "This request is closed.")

    data = payload(request)
    owner = role == "shop"
    station = role == "station"
    dispatch = None
    if station and operation != "received" and not (operation == "action" and data.get("action") in ("approve", "download")):
        raise ApiError(403, "This action is unavailable for this account or request.")
    if operation == "received" and (station or (owner and not station_receives(job.counter))):
        received, pages, error = data.get("received"), data.get("pages", job.pages), data.get("error", "")
        if type(received) is not bool or not isinstance(error, str) or len(error) > 200 or re.search(r"[\x00\ud800-\udfff]", error):
            raise ApiError(400, "Invalid receipt.")
        if received:
            if not valid_pages(pages):
                raise ApiError(400, "Choose a document with 1 to 100 pages.")
            if job.pages is not None and job.pages != pages:
                raise ApiError(409, "The page count does not match this print request.")
            job.pages = pages
        job.received, job.file_error = received, "" if received else error
    elif operation == "submit" and not owner and job.status == "draft":
        submit_job(job, data, now)
    elif operation == "permission" and not owner and type(data.get("allowEdit")) is bool:
        job.allow_edit = data["allowEdit"]
        if not job.allow_edit:
            job.download_requested = False
    elif operation == "action":
        action = data.get("action")
        if action == "cancel" and not owner and job.status in ("draft", "pending"):
            job.status, job.expires = "cancelled", now + HOUR
        elif action == "reject" and owner and job.status == "pending":
            job.status, job.expires = "rejected", now + HOUR
        elif action == "download" and job.allow_edit and job.received and station_receives(job.counter) and (
            (owner and station_online(job.counter)) or (station and job.download_requested)
        ):
            job.download_requested = owner
        elif action in ("approve", "retry") and owner and station_receives(job.counter) and job.received and (
            (action == "approve" and job.status == "pending") or (action == "retry" and job.status == "printing" and retryable(job, now))
        ):
            require_size(job.counter, job.paper)
            job.operator_approved = True
            if action == "retry":
                job.status, job.dispatch_id, job.dispatch_state = "pending", "", ""
        elif (
            action == "approve" and job.received and job.status == "pending"
            and (station or (owner and not station_receives(job.counter)))
        ) or (
            action == "retry" and owner and not station_receives(job.counter) and job.received
            and job.status == "printing" and retryable(job, now)
        ):
            if station:
                require_size(job.counter, job.paper)
                if not job.operator_approved:
                    pages = selected_pages(job.settings["range"], job.pages) * job.settings["copies"]
                    used = Job.objects.filter(counter=job.counter, auto_claimed_at__gt=now - HOUR).aggregate(total=Sum("auto_pages"))["total"] or 0
                    if not job.counter.auto_print or pages + used > job.counter.auto_page_limit:
                        raise ApiError(409, "This request needs operator approval before printing.")
                    job.auto_pages, job.auto_claimed_at = pages, now
            job.status, job.expires = "printing", now + HOUR
            job.dispatch_id, job.dispatch_state = secrets.token_hex(16), ""
            dispatch = {"id": job.dispatch_id, "token": dispatch_token(job)}
        else:
            raise ApiError(409, "This action is unavailable for the current request.")
    else:
        raise ApiError(403, "This action is unavailable for this account or request.")
    job.save()
    return {**info(job), "dispatch": dispatch} if dispatch else info(job)
