from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit
from uuid import uuid4

from django.core.cache import cache
from django.test import Client, TestCase, override_settings

from .models import Counter, Job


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

    def register(self, client, email):
        response = self.post(client, "/api/account/register", {"email": email, "password": "Print!Desk-534-pw"})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["email"], email)

    def create_profile(self, kind="shop"):
        response = self.post(self.owner, "/api/print/profile", {**self.profile, "kind": kind})
        self.assertEqual(response.status_code, 200)
        return response.json()["code"]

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
        station = self.post(self.owner, "/api/print/profile/station", {}).json()
        station_auth = {"HTTP_AUTHORIZATION": f"Bearer {station['key']}"}
        station_client = Client(enforce_csrf_checks=True)
        self.assertTrue(station["counter"]["autoPrint"])
        self.assertEqual(station_client.get("/api/print/station", **station_auth).json()["jobs"][0]["id"], item["id"])
        self.assertEqual(self.post(self.owner, f"{route}/action", {"action": "approve"}).status_code, 409)
        self.assertEqual(self.post(station_client, f"{route}/action", {"action": "reject"}, **station_auth).status_code, 403)
        approved = self.post(station_client, f"{route}/action", {"action": "approve"}, **station_auth).json()
        self.assertEqual(approved["status"], "printing")
        self.assertEqual(self.post(station_client, f"{route}/action", {"action": "approve"}, **station_auth).status_code, 409)
        self.assertEqual(self.post(self.owner, f"{route}/action", {"action": "complete"}).status_code, 409)
        self.assertEqual(self.post(self.customer, f"{route}/action", {"action": "cancel"}, **auth).status_code, 409)
        self.assertEqual(self.post(station_client, f"{route}/dispatch", {"state": "finished"}, **station_auth).status_code, 403)
        dispatch_auth = {"HTTP_AUTHORIZATION": f"Bearer {approved['dispatch']['token']}"}
        self.assertEqual(self.post(station_client, f"{route}/dispatch", {"state": "queued"}, **dispatch_auth).json()["status"], "printing")
        self.post(self.owner, "/api/print/profile/settings", {"autoPrint": False})
        self.assertEqual(station_client.get("/api/print/station", **station_auth).status_code, 403)
        self.assertEqual(self.post(station_client, f"{route}/dispatch", {"state": "finished"}, **dispatch_auth).json()["status"], "ready")
        self.assertEqual(self.post(station_client, f"{route}/dispatch", {"state": "queued"}, **dispatch_auth).json()["status"], "ready")
        self.assertEqual(self.customer.get(route, **auth).json()["status"], "ready")
        another = self.post(self.customer, url, {**data, "requestKey": str(uuid4())}).json()
        cancelled = self.post(
            self.customer, f"/api/print/jobs/{another['id']}/action", {"action": "cancel"},
            HTTP_AUTHORIZATION=f"Bearer {another['token']}",
        )
        self.assertEqual(cancelled.json()["status"], "cancelled")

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
