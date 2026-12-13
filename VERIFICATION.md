# Verification — 13 December 2026

Validated with Node.js 24.24.0, Next.js 16.5.1, and local headless Google Chrome.

- `npm run typecheck` — passed.
- `npm run build` — passed, optimized production build.
- `npm test` — 8 backend/protocol tests passed.
- `npm run test:e2e` — 7 browser tests passed against the production server.
- `npm audit --omit=dev --audit-level=high` — 0 known vulnerabilities reported.
- Both Compose YAML files parsed successfully; TURN startup shell syntax checked.
- Coturn `4` image tag verified to exist in Docker Hub.
- Desktop and 390px mobile screenshots inspected; mobile horizontal overflow checked.

Browser coverage includes real encrypted WebRTC transfers between isolated browser contexts, exact binary/Unicode/empty-file downloads, project-folder ZIP paths, declined batch retry, disconnection, connection mode mismatch, invalid room codes, camera fallback UI, SHA-256 rejection of deliberately corrupted bytes, and decoding a screenshot of the actual displayed pairing QR.

Docker is not installed in the development environment, so container build/start was not executed. Public DNS, automatic HTTPS issuance, cross-network TURN relaying, physical camera scanning and transfers between actual phones require the deployment checks in README.md. The local preview runs the production Node server rather than a Docker container.
