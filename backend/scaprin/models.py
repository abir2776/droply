import secrets

from django.conf import settings
from django.db import models


def counter_code():
    return secrets.token_hex(5).upper()


def job_id():
    return secrets.token_hex(16)


class GoogleIdentity(models.Model):
    user = models.OneToOneField(settings.AUTH_USER_MODEL, on_delete=models.CASCADE)
    subject = models.CharField(max_length=255, unique=True)


class PrinterGuideSeen(models.Model):
    user = models.OneToOneField(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, primary_key=True)


class Counter(models.Model):
    owner = models.OneToOneField(settings.AUTH_USER_MODEL, on_delete=models.CASCADE)
    code = models.CharField(max_length=10, default=counter_code, unique=True, editable=False)
    name = models.CharField(max_length=60)
    operator = models.CharField(max_length=60)
    phone = models.CharField(max_length=30)
    kind = models.CharField(max_length=6, default="shop", choices=[("shop", "Shop"), ("office", "Office")])
    paper = models.CharField(max_length=6, default="A4")
    sides = models.CharField(max_length=6, default="single")
    default_colour = models.CharField(max_length=6, default="bw")
    bw = models.DecimalField(max_digits=6, decimal_places=2, default=2)
    colour = models.DecimalField(max_digits=6, decimal_places=2, default=10)
    is_open = models.BooleanField(default=True)
    auto_print = models.BooleanField(default=False)
    station_digest = models.CharField(max_length=64, null=True, unique=True)
    pairing_digest = models.CharField(max_length=64, null=True, unique=True)
    pairing_expires = models.DateTimeField(null=True)
    station_seen = models.DateTimeField(null=True)
    printer_sizes = models.JSONField(default=list)
    auto_page_limit = models.PositiveSmallIntegerField(default=0)
    latitude = models.FloatField(null=True, db_index=True)
    longitude = models.FloatField(null=True)
    sequence = models.PositiveBigIntegerField(default=0)


class OfficeMember(models.Model):
    counter = models.ForeignKey(Counter, on_delete=models.CASCADE)
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE)

    class Meta:
        constraints = [models.UniqueConstraint(fields=["counter", "user"], name="office_member_unique")]


class Invitation(models.Model):
    counter = models.ForeignKey(Counter, on_delete=models.CASCADE)
    digest = models.CharField(max_length=64, unique=True)
    expires = models.DateTimeField()


class Job(models.Model):
    id = models.CharField(max_length=32, primary_key=True, default=job_id, editable=False)
    counter = models.ForeignKey(Counter, on_delete=models.CASCADE)
    submitter = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, null=True)
    number = models.PositiveBigIntegerField()
    request_key = models.UUIDField(null=True)
    name = models.CharField(max_length=160)
    size = models.PositiveIntegerField()
    sheet_files = models.JSONField(default=list, blank=True)
    pages = models.PositiveSmallIntegerField(null=True)
    received = models.BooleanField(default=False)
    operator_approved = models.BooleanField(default=False)
    download_requested = models.BooleanField(default=False)
    auto_pages = models.PositiveSmallIntegerField(default=0)
    auto_claimed_at = models.DateTimeField(null=True)
    file_error = models.CharField(max_length=200, blank=True)
    dispatch_id = models.CharField(max_length=32, blank=True)
    dispatch_state = models.CharField(max_length=12, blank=True)
    status = models.CharField(max_length=10, default="draft")
    settings = models.JSONField()
    paper = models.CharField(max_length=6)
    allow_edit = models.BooleanField(default=False)
    total = models.DecimalField(max_digits=9, decimal_places=2, default=0)
    created = models.DateTimeField(auto_now_add=True)
    expires = models.DateTimeField(db_index=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["counter", "request_key"], name="job_request_key_unique"),
        ]
        indexes = [models.Index(fields=["counter", "status"])]


class CompletedPrint(models.Model):
    counter = models.ForeignKey(Counter, on_delete=models.CASCADE)
    number = models.PositiveBigIntegerField()
    name = models.CharField(max_length=160)
    completed_at = models.DateTimeField()
    printed_pages = models.PositiveSmallIntegerField()
    paper = models.CharField(max_length=6)
    settings = models.JSONField()
    charge = models.DecimalField(max_digits=9, decimal_places=2)

    class Meta:
        constraints = [models.UniqueConstraint(fields=["counter", "number"], name="completed_print_number_unique")]
        indexes = [models.Index(fields=["counter", "-completed_at"], name="completed_print_date")]
