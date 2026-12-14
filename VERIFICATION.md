# Print counter verification — 14 December 2026

Validated locally with Node.js 24.12.0, Next.js 16.5.1, installed Poppler/LibreOffice Writer and Google Chrome.

- `npm run typecheck` — passed.
- `npm run build` — passed; customer/dashboard and dynamic print window compiled.
- `npm test` — 14 passed: 6 new print-queue tests and 8 retained legacy protocol/signaling tests.
- `npm run test:e2e` — 4 passed against the production server.
- Both Compose YAML files parsed successfully.
- Desktop dashboard, customer mobile and shop mobile screenshots inspected. Mobile overflow checks passed at 390px; the rendered shop QR decoded to the correct customer link.

Print backend tests verify that direct original downloads fail without customer permission; only the customer can grant/revoke that permission; another shop cannot access a request; actual PDF pages and DOCX documents render; invalid/oversized uploads and cross-origin mutations fail; prices/ranges/copy limits are validated; and completion, rejection, cancellation, expiry and closing a counter remove files from the temporary directory.

Browser tests cover the customer upload/settings/tracking flow, approval notifications, authenticated rendered previews, print-window calls, page-copy duplication, customer-approved original byte equality, download revocation, refresh recovery, rejection/cancellation, manual-code camera fallback and QR decoding. The permission checkbox updates immediately and ignores stale polling responses that predate a mutation.

The browser print dialog is stubbed in automated tests. Physical printing, actual camera scans, production HTTPS and Docker image build/execution were not tested. Browser/OS/printer copies and permitted original downloads cannot be remotely deleted by this app; only its server files and rendered URLs are managed.
