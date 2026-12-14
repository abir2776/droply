# Device-to-device print verification — 14 December 2026

Validated locally with Node.js 24.12.0, Next.js 16.5.1 and Google Chrome against a production build.

- `npm run typecheck` — passed.
- `npm run build` — passed; browser rendering assets generated from pinned PDF.js dependency.
- `npm test` — 16 passed.
- `npm run test:e2e` — 12 passed, using actual local WebRTC data channels between separate browser contexts.
- `git diff --check` — passed.
- Desktop dashboard screenshot inspected. Mobile overflow checks passed at 390px; the shop QR decoded to its customer link.

Backend checks cover metadata-only queues with no document filesystem operations, rejection of multipart uploads, unavailable HTTP original/preview endpoints, the exact 20 MB boundary, malformed/oversized metadata, page/copy/range limits, receipt state, consent metadata, lifecycle and capability revocation. Signaling tests verify matching customer/operator authorization, connection-description forwarding, rejection of file message types, size bounds and reconnect behavior. Legacy generic protocol/signaling checks remain green.

Browser checks cover image, PDF and DOCX transfers; browser-only page counting and rendering; print windows obtaining pages from the dashboard without HTTP file requests; copy duplication and prices; download-button consent/revocation; exact downloaded original byte equality; closure clearing print pages; oversized selections and dropped files rejected before any POST; recovery with a valid selection; proxy HTML errors; HTTPS guidance; shop refresh; both tabs refreshing and source reselection; two simultaneous customers with separate file contents; QR/manual-code fallback; and mobile layout. HTTP request bodies in PDF/DOCX flows are JSON metadata below 4 KB and contain no document content.

The receiving browser holds original bytes. Consent controls the app's download button and cannot prevent extraction by someone controlling that browser. Files are retained only in application memory; no IndexedDB/localStorage document persistence is implemented. The app releases references and object URLs on closure; it cannot guarantee deletion of browser/OS caches, swap, downloaded files or printer copies.

Physical printing, actual iPhone camera/file-picker behavior, public HTTPS, cross-network STUN/TURN connectivity, Docker build/execution and the deployed Nginx config were not tested. Browser print-dialog calls are stubbed. These source changes have not been deployed. The public HTTP IP route is insufficient for this implementation's secure-context requirement; production transfers require trusted HTTPS and some networks require a TURN relay.
