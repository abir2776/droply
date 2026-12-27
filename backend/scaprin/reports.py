from datetime import UTC, date, datetime, time, timedelta
from zoneinfo import ZoneInfo

from django.db.models import Count, Sum
from django.utils import timezone

from .http import ApiError, api, require_account
from .models import CompletedPrint
from .queue import get_owned

REPORT_ZONE = ZoneInfo("Asia/Dhaka")
PAGE_SIZE = 50


def report_dates(query):
    period = query.get("period", "month")
    today = timezone.localdate(timezone=REPORT_ZONE)
    if period == "week":
        start = today - timedelta(days=today.weekday())
        return start, start + timedelta(days=6)
    if period == "month":
        start = today.replace(day=1)
        next_month = (start + timedelta(days=32)).replace(day=1)
        return start, next_month - timedelta(days=1)
    if period == "year":
        return today.replace(month=1, day=1), today.replace(month=12, day=31)
    if period == "custom":
        ends = [query.get(key, "") for key in ("start", "end")]
        try:
            start, end = (date.fromisoformat(value) for value in ends)
            if start.isoformat() == ends[0] and end.isoformat() == ends[1] and start <= end:
                return start, end
        except ValueError:
            pass
        raise ApiError(400, "Choose a valid start date and end date.")
    raise ApiError(400, "Choose a valid reporting period.")


@api("GET")
def print_report(request):
    counter = get_owned(require_account(request))
    start, end = report_dates(request.GET)
    try:
        first = datetime.combine(start, time.min, REPORT_ZONE).astimezone(UTC)
        last = datetime.combine(end, time.max, REPORT_ZONE).astimezone(UTC)
    except OverflowError:
        raise ApiError(400, "Choose a valid start date and end date.") from None

    requested_page = request.GET.get("page", "1")
    if not requested_page.isascii() or not requested_page.isdecimal() or len(requested_page) > 10:
        raise ApiError(400, "Choose a valid report page.")

    records = CompletedPrint.objects.filter(counter=counter, completed_at__range=(first, last))
    totals = records.aggregate(documents=Count("pk"), printed_pages=Sum("printed_pages", default=0), income=Sum("charge", default=0))
    page_count = max(1, (totals["documents"] + PAGE_SIZE - 1) // PAGE_SIZE)
    page = min(max(1, int(requested_page)), page_count)
    offset = (page - 1) * PAGE_SIZE
    items = records.order_by("-completed_at", "-pk")[offset:offset + PAGE_SIZE]
    return {
        "start": start.isoformat(), "end": end.isoformat(), "page": page, "pageCount": page_count,
        "documents": totals["documents"], "printedPages": totals["printed_pages"], "income": str(totals["income"]),
        "items": [{
            "code": f"A-{item.number}", "name": item.name, "completedAt": item.completed_at.isoformat(),
            "printedPages": item.printed_pages, "settings": item.settings, "paper": item.paper, "charge": str(item.charge),
        } for item in items],
    }
