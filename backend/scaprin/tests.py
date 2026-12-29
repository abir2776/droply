from datetime import UTC, date, datetime
from decimal import Decimal
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit
from uuid import uuid4

from django.core import mail
from django.core.cache import cache
from django.test import Client, TestCase, override_settings
from django.utils import timezone

from .models import CompletedPrint, Counter, Job
from .queue import purge_expired


@override_settings(ACCOUNT_EMAIL_ENABLED=True)
class PrintApiTests(TestCase):
    def setUp(self):
        cache.clear()
        self.owner = Client(enforce_csrf_checks=True)
        self.customer = Client(enforce_csrf_checks=True)
        self.register(self.owner, "owner@example.com")
        self.profile = {
            "name": "Campus Printer", "operator": "Shop Operator", "phone": "+8801700000000",
            "kind": "shop", "paper": "A4", "sides": "single", "defaultColour": "bw",
            "bw": "2.25", "colour": "9.50",
        }

    def post(self, client, url, data, **headers):
        csrf = client.get("/api/account/session").json()["csrf"]
        return client.post(url, data, content_type="application/json", HTTP_X_CSRFTOKEN=csrf, **headers)

    def mail_token(self, action):
        url = mail.outbox[-1].body.splitlines()[2]
        fragment = parse_qs(urlsplit(url).fragment)
        self.assertEqual(fragment["action"], [action])
        return fragment["token"][0]

    def register(self, client, email):
        response = self.post(client, "/api/account/register", {"email": email, "firstName": "Print", "lastName": "Operator"})
        self.assertEqual(response.status_code, 200)
        self.assertIsNone(response.json()["email"])
        response = self.post(client, "/api/account/verify", {"token": self.mail_token("verify"), "password": "Print!Desk-534-pw"})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["email"], email)

    def test_email_verification_and_password_reset_links_are_single_use(self):
        email = "owner@example.com"
        verify = self.mail_token("verify")
        self.assertEqual(self.post(self.customer, "/api/account/verify", {"token": verify, "password": "Another-print!534"}).status_code, 409)
        self.assertEqual(self.post(self.customer, "/api/account/forgot", {"email": email}).status_code, 200)
        token = self.mail_token("reset")
        password = "Another-print!534"
        self.assertEqual(self.post(self.customer, "/api/account/reset", {"token": token, "password": password}).status_code, 200)
        self.assertEqual(self.post(self.customer, "/api/account/reset", {"token": token, "password": password}).status_code, 400)
        self.assertEqual(self.owner.get("/api/print/profile").status_code, 401)
        result = self.post(self.customer, "/api/account/login", {"email": email, "password": password})
        self.assertEqual(result.status_code, 200)

    def create_profile(self, kind="shop"):
        response = self.post(self.owner, "/api/print/profile", {**self.profile, "kind": kind})
        self.assertEqual(response.status_code, 200)
        return response.json()["code"]

    def pair_station(self, sizes=("A4",), manual=False):
        issue = self.post(self.owner, "/api/print/profile/station", {"manual": manual}).json()
        self.assertEqual(len(issue["ticket"]), 12 if manual else 64)
        station = Client(enforce_csrf_checks=True)
        ticket = {"HTTP_AUTHORIZATION": f"Bearer {issue['ticket']}"}
        redeemed = station.post("/api/print/station/pair", **ticket)
        self.assertEqual(redeemed.status_code, 200)
        self.assertEqual(station.post("/api/print/station/pair", **ticket).status_code, 403)
        key = {"HTTP_AUTHORIZATION": f"Bearer {redeemed.json()['key']}"}
        self.assertEqual(station.post("/api/print/station", {"paperSizes": list(sizes)}, content_type="application/json", **key).status_code, 200)
        return station, key

    def test_manual_pairing_enables_automatic_printing_without_a_browser_session_at_station(self):
        self.create_profile()
        station, key = self.pair_station(manual=True)
        profile = self.post(self.owner, "/api/print/profile/settings", {"autoPrint": True, "autoPageLimit": 5})
        self.assertTrue(profile.json()["autoPrint"])
        self.assertEqual(station.get("/api/print/station", **key).json()["autoPagesRemaining"], 5)

    def test_permanent_counter_requires_account_and_survives_login_and_reopening(self):
        self.assertEqual(self.post(self.customer, "/api/print/profile", self.profile).status_code, 401)
        code = self.create_profile()
        self.assertEqual(Counter.objects.count(), 1)
        self.assertNotIn("phone", self.customer.get(f"/api/print/shops/{code}").json())
        self.assertEqual(self.owner.post("/api/print/profile/settings", {"open": False}).status_code, 403)
        self.assertFalse(self.post(self.owner, "/api/print/profile/settings", {"open": False}).json()["open"])
        self.post(self.owner, "/api/account/logout", {})
        self.assertEqual(self.owner.get("/api/print/profile").status_code, 401)
        self.post(self.owner, "/api/account/login", {"email": "owner@example.com", "password": "Print!Desk-534-pw"})
        self.assertEqual(self.owner.get("/api/print/profile").json()["counter"]["code"], code)
        self.assertTrue(self.post(self.owner, "/api/print/profile/settings", {"open": True}).json()["open"])
        saved = self.post(self.owner, "/api/print/profile", {**self.profile, "name": "New name"}).json()
        self.assertEqual(saved["code"], code)

    def test_printer_guide_dismissal_is_per_account_and_survives_sign_in(self):
        path = "/api/account/printer-guide/seen"
        self.assertFalse(self.owner.get("/api/account/session").json()["printerGuideSeen"])
        self.assertEqual(self.post(self.customer, path, {}).status_code, 401)
        self.assertEqual(self.owner.post(path).status_code, 403)
        self.assertTrue(self.post(self.owner, path, {}).json()["printerGuideSeen"])
        self.assertTrue(self.post(self.owner, path, {}).json()["printerGuideSeen"])
        self.post(self.owner, "/api/account/logout", {})
        self.assertFalse(self.owner.get("/api/account/session").json()["printerGuideSeen"])
        reply = self.post(self.owner, "/api/account/login", {
            "email": "owner@example.com", "password": "Print!Desk-534-pw",
        })
        self.assertTrue(reply.json()["printerGuideSeen"])
        self.register(self.customer, "another@example.com")
        self.assertFalse(self.customer.get("/api/account/session").json()["printerGuideSeen"])

    def test_metadata_only_queue_approval_and_retry(self):
        code = self.create_profile()
        url = f"/api/print/shops/{code}/jobs"
        csrf = self.customer.get("/api/account/session").json()["csrf"]
        self.assertEqual(self.customer.post(url, {"file": "sentinel"}, HTTP_X_CSRFTOKEN=csrf).status_code, 415)
        data = {"name": "document.pdf", "size": 20 * 1024 * 1024, "pages": None, "requestKey": str(uuid4())}
        self.assertEqual(self.post(self.customer, url, {**data, "size": data["size"] + 1}).status_code, 413)
        draft = self.post(self.customer, url, data)
        self.assertEqual(draft.status_code, 201)
        item = draft.json()
        self.assertEqual(self.post(self.customer, url, data).json(), item)
        self.assertEqual(Job.objects.count(), 1)
        route = f"/api/print/jobs/{item['id']}"
        auth = {"HTTP_AUTHORIZATION": f"Bearer {item['token']}"}
        self.assertEqual(self.customer.get(route).status_code, 403)
        self.assertEqual(self.customer.get(f"{route}/original", **auth).status_code, 410)
        self.assertEqual(self.post(self.customer, f"{route}/received", {"received": True, "pages": 3}, **auth).status_code, 403)
        self.assertEqual(self.post(self.owner, f"{route}/received", {"received": True, "pages": 3}).status_code, 200)
        settings = {"colour": "bw", "sides": "double", "copies": 2, "range": "1-2", "allowEdit": False}
        submitted = self.post(self.customer, f"{route}/submit", settings, **auth)
        self.assertEqual(submitted.json()["total"], 9)
        self.assertEqual(self.post(self.customer, f"{route}/action", {"action": "approve"}, **auth).status_code, 409)
        station_client, station_auth = self.pair_station()
        self.assertFalse(self.owner.get("/api/print/profile").json()["counter"]["autoPrint"])
        self.assertEqual(station_client.get("/api/print/station", **station_auth).json()["jobs"][0]["id"], item["id"])
        self.assertEqual(self.post(station_client, f"{route}/action", {"action": "approve"}, **station_auth).status_code, 409)
        self.assertTrue(self.post(self.owner, f"{route}/action", {"action": "approve"}).json()["operatorApproved"])
        self.assertEqual(self.post(station_client, f"{route}/action", {"action": "reject"}, **station_auth).status_code, 403)
        approved = self.post(station_client, f"{route}/action", {"action": "approve"}, **station_auth).json()
        self.assertEqual(approved["status"], "printing")
        self.assertEqual(self.post(station_client, f"{route}/action", {"action": "approve"}, **station_auth).status_code, 409)
        self.assertEqual(self.post(self.owner, f"{route}/action", {"action": "complete"}).status_code, 409)
        self.assertEqual(self.post(self.customer, f"{route}/action", {"action": "cancel"}, **auth).status_code, 409)
        self.assertEqual(self.post(station_client, f"{route}/dispatch", {"state": "finished"}, **station_auth).status_code, 403)
        dispatch_auth = {"HTTP_AUTHORIZATION": f"Bearer {approved['dispatch']['token']}"}
        self.assertEqual(self.post(station_client, f"{route}/dispatch", {"state": "queued"}, **dispatch_auth).json()["status"], "printing")
        self.assertFalse(CompletedPrint.objects.exists())
        self.post(self.owner, "/api/print/profile/settings", {"autoPrint": False})
        self.assertEqual(station_client.get("/api/print/station", **station_auth).status_code, 200)
        self.post(self.owner, "/api/print/profile/settings", {"disconnect": True})
        self.assertEqual(station_client.get("/api/print/station", **station_auth).status_code, 403)
        self.assertEqual(self.post(station_client, f"{route}/dispatch", {"state": "finished"}, **dispatch_auth).json()["status"], "ready")
        self.assertEqual(self.post(station_client, f"{route}/dispatch", {"state": "finished"}, **dispatch_auth).json()["status"], "ready")
        self.assertEqual(self.post(station_client, f"{route}/dispatch", {"state": "queued"}, **dispatch_auth).json()["status"], "ready")
        self.assertEqual(self.customer.get(route, **auth).json()["status"], "ready")
        another = self.post(self.customer, url, {**data, "requestKey": str(uuid4())}).json()
        cancelled = self.post(
            self.customer, f"/api/print/jobs/{another['id']}/action", {"action": "cancel"},
            HTTP_AUTHORIZATION=f"Bearer {another['token']}",
        )
        self.assertEqual(cancelled.json()["status"], "cancelled")
        Job.objects.filter(pk=item["id"]).update(expires=timezone.now())
        purge_expired()
        self.assertFalse(Job.objects.filter(pk=item["id"]).exists())
        report = self.owner.get("/api/print/profile/reports", {"period": "year"}).json()
        self.assertEqual((report["documents"], report["printedPages"], Decimal(report["income"])), (1, 4, Decimal("9")))
        self.assertEqual(report["items"][0]["code"], item["code"])

    def test_batch_paper_and_quota_are_enforced_for_guest_requests(self):
        code = self.create_profile()
        station, auth = self.pair_station(("A3", "A4"))
        settings = "/api/print/profile/settings"
        self.assertEqual(self.post(self.owner, settings, {"autoPrint": True}).status_code, 400)
        self.assertTrue(self.post(self.owner, settings, {"autoPrint": True, "autoPageLimit": 5}).json()["autoPrint"])
        path = f"/api/print/shops/{code}/batch"
        files = [dict(name=name, size=42, pages=pages, requestKey=str(uuid4())) for name, pages in (("a.pptx", None), ("b.png", 3))]
        self.assertEqual(self.post(self.customer, path, {"files": files, "paper": "Legal"}).status_code, 409)
        self.assertEqual(Job.objects.count(), 0)
        entries = self.post(self.customer, path, {"files": files, "paper": "A3"}).json()
        self.assertEqual(entries, self.post(self.customer, path, {"files": files, "paper": "A3"}).json())
        self.assertEqual([job["paper"] for job in entries], ["A3", "A3"])
        self.assertEqual(Job.objects.count(), 2)
        actions = [f"/api/print/jobs/{job['id']}/action" for job in entries]
        submit = {"jobs": entries, "colour": "bw", "sides": "single", "copies": 1, "range": "all", "allowEdit": False}
        self.assertEqual(self.post(self.customer, f"{path}/submit", submit).status_code, 409)
        for job in entries:
            received = self.post(station, f"/api/print/jobs/{job['id']}/received", {"received": True, "pages": 3}, **auth)
            self.assertEqual(received.status_code, 200)
        self.assertEqual(self.post(self.customer, f"{path}/submit", submit).status_code, 200)
        self.assertEqual(self.post(station, actions[0], {"action": "approve"}, **auth).status_code, 200)
        self.assertEqual(self.post(station, actions[1], {"action": "approve"}, **auth).status_code, 409)
        self.assertEqual(station.get("/api/print/station", **auth).json()["autoPagesRemaining"], 2)
        self.assertEqual(self.post(self.owner, actions[1], {"action": "approve"}).status_code, 200)
        self.assertEqual(self.post(station, actions[1], {"action": "approve"}, **auth).status_code, 200)

    def test_combined_sheet_uses_one_draft_and_one_printed_page_per_copy(self):
        code = self.create_profile()
        Counter.objects.filter(code=code).update(sides="double")
        path = f"/api/print/shops/{code}/jobs"
        files = [{"name": "cover.png", "size": 100}, {"name": "handout.pdf", "size": 200}]
        data = {"sheetFiles": files, "requestKey": str(uuid4())}
        self.assertEqual(self.post(self.customer, path, {"sheetFiles": files[:1]}).status_code, 400)
        oversized = [{"name": "cover.png", "size": 20 * 1024 * 1024 + 1}, files[1]]
        self.assertEqual(self.post(self.customer, path, {"sheetFiles": oversized}).status_code, 413)
        created = self.post(self.customer, path, data)
        self.assertEqual(created.status_code, 201)
        job = created.json()
        self.assertEqual((job["sheetFiles"], job["pages"], job["settings"]["sides"]), (files, 1, "single"))
        self.assertEqual(self.post(self.customer, path, data).json(), job)
        self.assertEqual(self.post(self.customer, path, {**data, "sheetFiles": files[::-1]}).status_code, 409)
        self.assertEqual(Job.objects.count(), 1)
        route = f"/api/print/jobs/{job['id']}"
        auth = {"HTTP_AUTHORIZATION": f"Bearer {job['token']}"}
        self.assertEqual(self.post(self.owner, f"{route}/received", {"received": True, "pages": 2}).status_code, 409)
        self.assertEqual(self.post(self.owner, f"{route}/received", {"received": True, "pages": 1}).status_code, 200)
        settings = {"colour": "bw", "sides": "single", "copies": 3, "range": "all", "allowEdit": False}
        self.assertEqual(self.post(self.customer, f"{route}/submit", {**settings, "sides": "double"}, **auth).status_code, 400)
        self.assertEqual(self.post(self.customer, f"{route}/submit", settings, **auth).json()["total"], 6.75)

    def test_nearby_only_shows_public_counters_within_five_km_and_keeps_the_first_shop_location(self):
        origin = {"latitude": 23.75, "longitude": 90.40}
        profile = self.post(self.owner, "/api/print/profile", {**self.profile, "location": origin}).json()
        self.assertTrue(profile["locationSaved"])
        changed = {"latitude": 23.90, "longitude": 90.4}
        self.post(self.owner, "/api/print/profile", {**self.profile, "location": changed})
        nearby = self.post(self.customer, "/api/print/nearby", {"latitude": 23.76, "longitude": 90.4}).json()
        self.assertEqual([(item["code"], item["distance"]) for item in nearby], [(profile["code"], 1.11)])
        self.assertNotIn("latitude", nearby[0])
        self.assertEqual(self.post(self.customer, "/api/print/nearby", changed).json(), [])
        self.post(self.owner, "/api/print/profile", {**self.profile, "kind": "office"})
        self.assertEqual(self.post(self.customer, "/api/print/nearby", origin).json(), [])

    def test_reports_filter_on_local_completion_dates_and_only_show_owned_records(self):
        code = self.create_profile()
        own_id = Counter.objects.get(code=code).id
        self.register(self.customer, "other-shop@example.com")
        other_code = self.post(self.customer, "/api/print/profile", self.profile).json()["code"]
        other_id = Counter.objects.get(code=other_code).id
        route = "/api/print/profile/reports"
        self.assertEqual(Client().get(route).status_code, 401)
        data = {"name": "same-name.pdf", "paper": "A4", "settings": {"range": "all"}, "printed_pages": 2, "charge": Decimal("4.50")}
        included = datetime(2025, 12, 26, 18, 0, tzinfo=UTC)
        excluded = datetime(2025, 12, 26, 17, 59, 59, tzinfo=UTC)
        CompletedPrint.objects.create(**data, number=1, counter_id=own_id, completed_at=included)
        CompletedPrint.objects.create(**data, number=2, counter_id=own_id, completed_at=excluded)
        CompletedPrint.objects.create(**data, number=3, counter_id=other_id, completed_at=included)
        options = {"period": "custom", "start": "2025-12-27", "end": "2025-12-27"}
        self.assertEqual([item["code"] for item in self.owner.get(route, options).json()["items"]], ["A-1"])
        self.assertEqual([item["code"] for item in self.customer.get(route, options).json()["items"]], ["A-3"])
        self.assertEqual(self.owner.get(route, {**options, "end": "2025-12-26"}).status_code, 400)
        with patch("scaprin.reports.timezone.localdate", return_value=date(2025, 12, 27)):
            for period, start, end in [
                ("week", "2025-12-22", "2025-12-28"),
                ("month", "2025-12-01", "2025-12-31"),
                ("year", "2025-01-01", "2025-12-31"),
            ]:
                result = self.owner.get(route, {"period": period}).json()
                self.assertEqual((result["start"], result["end"], result["documents"]), (start, end, 2))

    def test_office_access_is_bound_to_invited_account(self):
        code = self.create_profile("office")
        url = f"/api/print/shops/{code}"
        self.assertEqual(self.customer.get(url).status_code, 401)
        self.register(self.customer, "employee@example.com")
        self.assertEqual(self.customer.get(url).status_code, 403)
        invite = self.post(self.owner, "/api/print/office/members", {"action": "invite"}).json()["invite"]
        self.assertEqual(self.post(self.customer, "/api/print/office/join", {"invite": invite}).json()["code"], code)
        self.assertEqual(self.post(self.customer, "/api/print/office/join", {"invite": invite}).status_code, 404)
        job = self.post(self.customer, f"{url}/jobs", {"name": "x.png", "size": 1, "pages": 1}).json()
        path = f"/api/print/jobs/{job['id']}"
        auth = {"HTTP_AUTHORIZATION": f"Bearer {job['token']}"}
        self.assertEqual(Client().get(path, **auth).status_code, 403)
        self.assertEqual(self.customer.get(path, **auth).status_code, 200)
        member = self.owner.get("/api/print/office/members").json()[0]
        self.post(self.owner, "/api/print/office/members", {"action": "remove", "id": member["id"]})
        self.assertEqual(self.customer.get(path, **auth).status_code, 403)
        self.assertEqual(self.owner.get(path).json()["status"], "expired")

    @override_settings(GOOGLE_CLIENT_ID="a-client", GOOGLE_CLIENT_SECRET="a-secret")
    def test_google_state_nonce_and_password_account_link(self):
        self.assertEqual(self.customer.get("/api/account/google/callback?code=code&state=bad")["Location"], "/?account=google_cancelled")
        with patch("scaprin.accounts.requests.post") as exchange, patch("scaprin.accounts.id_token.verify_oauth2_token") as verify:
            exchange.return_value.json.return_value = {"id_token": "from-google"}

            def redirect(client, nonce_ok=True):
                start = client.get("/api/account/google")
                values = parse_qs(urlsplit(start["Location"]).query)
                verify.return_value = {
                    "sub": "stable-google-id", "email": "owner@example.com", "email_verified": True,
                    "nonce": values["nonce"][0] if nonce_ok else "different-nonce",
                }
                return client.get("/api/account/google/callback", {"code": "valid", "state": values["state"][0]})["Location"]

            self.assertEqual(redirect(self.customer, False), "/?account=google_failed")
            self.assertEqual(redirect(self.customer), "/?account=google_link")
            self.assertIsNone(self.customer.get("/api/account/session").json()["email"])
            self.assertEqual(redirect(self.owner), "/?account=google_ok")
            self.assertEqual(redirect(self.customer), "/?account=google_ok")
            self.assertEqual(self.customer.get("/api/account/session").json()["email"], "owner@example.com")
