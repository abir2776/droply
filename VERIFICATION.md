# Scaprin release verification · 26 December 2026

## Direct Windows printing

The laptop companion routes approved and automatic jobs to the chosen physical Windows printer. The web tests capture requests to a simulated bridge and fail if the product calls the browser print dialog. The bridge unit test checks the source origin, connection key, printer requirement, request validation and duplicate dispatch. Physical Windows driver output requires a check on the shop laptop.

The direct-print release runs at scaprin.com from `/var/www/scaprin-releases/20261226-direct-print`. The public route serves the packaged Windows x64 ZIP. A Chromium smoke test paired the live HTTPS dashboard with the real local bridge and a simulated printer, then dispatched manual and automatic duplex jobs. It verified repeat printing, return to home and a one-page A4 output with the browser’s headers and footers absent.

The production build, all 17 Chromium tests, 9 Node tests and 4 Django/PostgreSQL tests passed.

## Initial account and queue release

## Production

The initial account release ran on scaprin.com with the existing Nginx and TURN services. Its release directory was `/var/www/scaprin-releases/20261226-scan-to-print` and the Docker Compose project is `droply`. The Next.js frontend, Django backend and PostgreSQL database passed their container health checks. The public HTTPS health endpoint returned `{"status":"ok","service":"scaprin","backend":"django"}`.

A Chromium smoke test on the live site registered a temporary operator, opened the permanent customer link in a separate browser context, transferred an image with WebRTC, dispatched a manual print and rendered its print surface to a one-page A4 PDF. The customer sent a second document to the same counter, the automatic print setting dispatched it, and the customer returned home after the operator marked it ready. The QR code persisted across dashboard reload and password sign-in.

Google OAuth is available in the code and requires a production web client ID and secret. The Google server flow is covered with mocked identity exchange in Django tests. The browser smoke test verified print output through Chromium without using the shop's physical printer.

## Local checks

- Next.js production build, TypeScript and `git diff --check`.
- 4 Django API tests against PostgreSQL for account sessions, permanent counters, permissions, office invitations and revocation, metadata-only requests, request retries, print status transitions and Google state and nonce handling.
- 8 Node protocol and generic signaling tests.
- 17 browser tests for actual WebRTC transfer, local PDF/DOCX/image preparation, range and copy handling, duplex copy separation, sequential printing, automatic printing, print output cleanup, private office access, recovery after refresh, customer consent and mobile layout.
