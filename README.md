# Droply — QR-paired file & project sharing

A complete Next.js / React / TypeScript app with a Node.js + Socket.IO backend. Inspired by the sample’s scan-to-start flow; it has no dependency on PrintQ or its exported HTML. You can remove the sample folder without affecting this app.

The receiver opens the site, chooses a connection and creates a QR code. The sender opens the same site, chooses the same connection, and scans the QR or enters its 10-character code. The receiver compares the six-digit pair check and approves the sender. The sender selects files or a project folder, and the receiver accepts each batch before transfer begins.

## What works

| Connection | Behavior |
| --- | --- |
| Wi-Fi / hotspot | WebRTC with local ICE candidates only. Both devices need a reachable shared network. The website cannot enable a hotspot or choose an adapter. |
| Mobile internet | WebRTC across networks, with public STUN and optional authenticated TURN fallback. Configure TURN for deployment; STUN alone does not work on every network. |
| Bluetooth | Displays an honest compatibility explanation and Wi-Fi alternative. General browser-to-browser Bluetooth file sharing is not supported by Web Bluetooth. Use native OS sharing where supported. |

Features: camera QR scanning, manual codes, invite links, receiver permission, batch permission, drag and drop, multiple files, folder picker, directory-preserving ZIP downloads, live progress, SHA-256 verification, individual downloads, empty files, responsive UI, expiring sessions, rate limits, origin checks, and connection error recovery.

Limits: **200 files, 256 MB per file, 512 MB per batch**. Very long paths may require a smaller batch. Files are buffered in browser memory; phones may need smaller batches. Save downloads before closing or refreshing. There is no resume after disconnect, background transfer, permanent cloud storage, account system, or offline Bluetooth implementation. ZIP a project before sharing to send more than 200 files. Exclude secrets, `.env`, credentials, and dependency/build folders from your project before choosing it.

## Run locally with Docker

Install [Docker Engine and the Compose plugin](https://docs.docker.com/engine/install/) or Docker Desktop first.

```bash
cd droply
cp .env.example .env
docker compose up --build -d
docker compose logs -f app
```

Open **http://localhost:3001**. Use two tabs/windows to test Receive and Send. `localhost` points to each device itself: a QR generated there is for local testing, not another phone.

```bash
docker compose ps
curl http://localhost:3001/api/health
docker compose down
```

The health endpoint returns `{"status":"ok","service":"droply"}`. The app binds to loopback by default. Avoid changing `BIND_ADDRESS` for production; Caddy proxies internally.

For two real devices, use a common **HTTPS domain**, following the live guide below. Camera access and cryptographic verification need a secure context (HTTPS, or localhost). Plain `http://192.168.x.x` is insufficient for this app. A locally trusted HTTPS certificate can work on a private LAN if every device trusts it; otherwise use the public deployment. Both devices must use the exact same origin, including protocol and port. LAN mode can transfer files locally, but the loaded site and pairing server must remain reachable. Guest Wi-Fi client isolation, VPNs, firewalls, and mDNS filtering may block local WebRTC.

## Run locally without Docker

Install Node.js **24 LTS** (or newer supported LTS) and npm.

```bash
cd droply
cp .env.example .env
npm ci
npm run dev
```

For production-style testing:

```bash
npm run build
npm start
```

`npm start` uses the custom Node server. `next start` does **not** start the signaling backend.

## Make it live: Linux VPS + domain + Docker

Use an Ubuntu/Debian Linux VPS with a public IP, a domain you control, and adequate bandwidth. A small server with 2 GB RAM is a reasonable starting point; the image build may need more memory or swap. This app needs a long-running Node process and WebSockets. Static hosting and a standard Vercel serverless deployment cannot run the included Socket.IO server. A single Docker host is the simplest deployment for this version.

### 1. Prepare the server

Install Docker Engine and Compose using the [official guide for your OS](https://docs.docker.com/engine/install/ubuntu/). Keep SSH access available. In your provider firewall/security group, allow:

| Port | Purpose |
| --- | --- |
| TCP 22 (or your SSH port) | Server administration; restrict to your IP when possible |
| TCP 80, TCP 443 | Website, certificate issuance, HTTPS / WebSockets |
| UDP 443 (optional) | Caddy HTTP/3 |
| TCP + UDP 3478 | TURN client connections when enabling the TURN profile |
| UDP 49160–49200 | TURN relay allocations when enabling the TURN profile |

Apply equivalent rules in your OS firewall. Do not expose port 3001 publicly. Docker-published ports may bypass UFW rules; use your provider firewall as well.

### 2. Set DNS

Create DNS records at your domain provider:

```text
A  share.example.com  -> YOUR_SERVER_PUBLIC_IPV4
A  turn.example.com   -> YOUR_SERVER_PUBLIC_IPV4
```

Replace these examples with your own domain. For this basic setup, use DNS-only records (no CDN proxy), especially for TURN. Only add AAAA records if IPv6 is fully configured. Wait until both names resolve to your server.

### 3. Copy the app

Upload this `droply` directory to the server, excluding `node_modules`, `.next`, test outputs and local `.env` secrets. Alternatively, push it to your private Git repository and clone it on the VPS. For example, from this computer:

```bash
rsync -av --exclude=node_modules --exclude=.next --exclude=.env \
  --exclude=test-results --exclude=playwright-report \
  ./droply/ YOUR_SSH_USER@YOUR_SERVER_IP:~/droply/
ssh YOUR_SSH_USER@YOUR_SERVER_IP
cd ~/droply
cp .env.example .env
openssl rand -hex 32
nano .env
```

Set these values, using the generated random string as `TURN_SECRET`:

```dotenv
DOMAIN=share.example.com
APP_ORIGIN=https://share.example.com
BIND_ADDRESS=127.0.0.1
TRUST_PROXY=true
TURN_HOST=turn.example.com
TURN_SECRET=PASTE_YOUR_RANDOM_SECRET_HERE
TURN_EXTERNAL_IP=
FORCE_TURN=false
```

Keep `.env` private (`chmod 600 .env`). The production Compose override derives `APP_ORIGIN` from `DOMAIN`. The origin must match the browser URL exactly, with no trailing slash. Set `TRUST_PROXY=true` only when the app is protected behind Caddy and its direct port remains private. Caddy supplies the real client address for rate limiting.

If the VPS has a public IP directly assigned to its interface, leave `TURN_EXTERNAL_IP` empty. If a cloud provider maps a public IP to a private interface, set `TURN_EXTERNAL_IP=PUBLIC_IPV4/PRIVATE_IPV4`. Coturn needs the mapping and direct port forwarding for 3478 and the relay range. The supplied TURN deployment uses Linux host networking, not Docker Desktop networking. If you need more complex networking, use a managed TURN service and adapt `makeIceConfig` in `server/signaling.mjs` to its credential scheme.

### 4. Start HTTPS and TURN

```bash
docker compose -f compose.yaml -f compose.production.yaml --profile turn config --quiet
docker compose -f compose.yaml -f compose.production.yaml --profile turn up --build -d
docker compose -f compose.yaml -f compose.production.yaml --profile turn ps
docker compose -f compose.yaml -f compose.production.yaml --profile turn logs -f
```

Visit **https://share.example.com**. Caddy requests a public TLS certificate, redirects HTTP to HTTPS, renews certificates, and proxies WebSockets. DNS must resolve correctly and ports 80/443 must be reachable. Certificate state persists in Docker volumes. [Caddy HTTPS requirements](https://caddyserver.com/docs/automatic-https)

The TURN server issues relay allocations only for authenticated clients. The app generates two-hour HMAC credentials after a receiver approves pairing; it never sends `TURN_SECRET` to the browser. The supplied relay has allocation/bandwidth limits and blocks private, loopback and multicast peer ranges. Monitor usage and adjust quotas for your needs. Browser file data remains WebRTC-encrypted while relayed. Basic TURN uses UDP/TCP 3478; networks allowing only TLS 443 may still block it. For such networks, configure a TURN-over-TLS service on a separate IP/domain and add its `turns:` URL and credentials in `makeIceConfig`.

To run the website without TURN temporarily, leave `TURN_HOST` and `TURN_SECRET` empty and omit `--profile turn`. Wi-Fi remains available; mobile internet becomes best effort.

### 5. Verify on actual devices

1. Open the HTTPS site on a computer and phone. Test Wi-Fi with both on a normal shared router/hotspot. Select Wi-Fi on both devices.
2. Receiver: create a code. Sender: scan it within the site's Send tab, or use the phone camera to open the invite link. Confirm the connection mode, request access, compare the pair check, and approve.
3. Choose text, an image, an empty file, and a project folder; accept on the receiver. Check progress, integrity confirmation, individual downloads and the project ZIP.
4. Put the phone on mobile data and select Mobile internet on both. Verify across networks.
5. To prove TURN works, temporarily set `FORCE_TURN=true`, recreate the app with the same Compose command, and open a **new** Mobile internet session. It should transfer with a relay candidate in `chrome://webrtc-internals`. Restore `FORCE_TURN=false` afterward. This requires real public TURN infrastructure; local browser tests alone cannot prove cross-network connectivity.
6. Decline a connection and a file batch, test a wrong/expired code, and disconnect a device. Expect a clear error and start a new session to retry.

## Update, logs and shutdown

After uploading changes, run the same production Compose command with `up --build -d`. Existing sessions close during an app restart; users must pair again. Certificate volumes survive updates.

```bash
docker compose -f compose.yaml -f compose.production.yaml --profile turn logs --tail=100 app
docker compose -f compose.yaml -f compose.production.yaml --profile turn logs --tail=100 turn
docker compose -f compose.yaml -f compose.production.yaml --profile turn down
```

Do not add `-v` to `down` unless you intend to remove Caddy certificate volumes. No user files or session database need backups; rooms live in memory and expire (15 minutes waiting, 60 minutes after approval). Back up private environment settings and Caddy volumes as appropriate.

## Architecture and privacy

```text
Receiver (Next.js UI) <-- HTTPS / Socket.IO --> Node signaling <-- HTTPS / Socket.IO --> Sender
                      <-- encrypted WebRTC data channel; direct or TURN relay -->
```

- `app/page.tsx`, `app/globals.css`: responsive frontend and transfer flow.
- `components/qr-scanner.tsx`: camera-based QR scanner with manual-code fallback.
- `server.mjs`, `server/signaling.mjs`: same-origin signaling, expiring rooms, approval, limits, temporary TURN credentials, health endpoint.
- `lib/use-session.ts`: socket/WebRTC negotiation and connection lifecycle.
- `lib/transfer.ts`, `lib/protocol.mjs`: validated manifests, 16 KB ordered chunks, backpressure, file integrity, transfer acknowledgements and limits.
- `Dockerfile`, `compose*.yaml`, `deploy/`: non-root app container, reverse proxy, HTTPS and optional TURN.

File bytes and filenames are sent over the WebRTC channel, not persisted by the app backend. The signaling server handles room codes, device names, network negotiation metadata and IP addresses; the TURN operator can observe network metadata and encrypted traffic. Invite links put the code in the URL fragment to keep it out of normal HTTP request logs. A pairing code grants permission to **request** a connection, so keep it private and verify the sender. There is no identity authentication beyond approval and the visible pair check. Serve through trusted HTTPS infrastructure and keep dependencies updated.

The current backend is a **single-instance** design. Do not scale app replicas without adding a shared room store, cross-instance Socket.IO messaging, compatible routing, and distributed rate limits. A database is intentionally unnecessary for temporary device pairing. Public services with heavy traffic also need edge-level connection/abuse controls and TURN egress monitoring.

## Tests

```bash
npm ci
npm run typecheck
npm test
npm run build
npm run test:e2e
```

The E2E suite starts a production server on port 3200 and uses local Chrome by default (`/opt/google/chrome/chrome`). On other machines set `CHROME_PATH` to your installed Chrome/Chromium binary. Alternatively install Playwright Chromium (`npx playwright install chromium`) and remove the explicit `executablePath` from `playwright.config.ts` to use it. Run the tests on a machine that permits browser processes and local UDP/WebSocket connections.

Tests cover manifest/path validation, limits, room expiry, approval, mode mismatch, rate limits, TURN credential generation, real browser-to-browser binary and empty-file transfers, downloaded byte equality, folder ZIP paths, decline/retry, mobile layout and manual camera fallback. Actual phone cameras, browser combinations, Docker image execution, public DNS/HTTPS and public TURN need deployment-side verification.

## Troubleshooting

### Direct server IP keeps loading

The default Docker mapping listens only on `127.0.0.1` for use behind Caddy. To check the website directly through a server IP, set these values in `.env` **on that server**, replacing `SERVER_IP`:

```dotenv
PORT=3001
HOSTNAME=0.0.0.0
BIND_ADDRESS=0.0.0.0
APP_ORIGIN=http://SERVER_IP:3001
TRUST_PROXY=false
```

Recreate the app using the base Compose file (the production override assumes a domain and Caddy):

```bash
sudo docker compose -f compose.yaml up --build -d --force-recreate app
sudo docker compose -f compose.yaml ps
sudo docker compose -f compose.yaml logs --tail=60 app
curl http://127.0.0.1:3001/api/health
```

If the local health check works but `http://SERVER_IP:3001/api/health` times out from another device, check the VPS provider's inbound firewall/security-group rules and the OS firewall. Permit inbound TCP 3001 for this direct-access setup. If using an active UFW firewall, `sudo ufw allow 3001/tcp` adds the rule. If the local health check fails, inspect app logs and confirm something is listening with `sudo ss -ltnp 'sport = :3001'`.

For Node without Docker, stop the previous copy in its terminal and run `npm start` in the project directory after building with `npm run build`. Do not start a second copy on an occupied port. Uploading or editing files on your own computer does not restart the remote server.

Direct HTTP access lets you verify that the page and backend are reachable. File transfers and camera scanning still require a trusted HTTPS context, except on localhost. When switching to the HTTPS/Caddy deployment, restore `BIND_ADDRESS=127.0.0.1` and configure the public HTTPS origin.

| Symptom | What to check |
| --- | --- |
| Camera blocked / cryptography unavailable | Use HTTPS with a trusted certificate, or localhost; allow camera permission. Enter the code if camera is unavailable. |
| QR opens the wrong device / site | Both devices must open the same public origin. A localhost QR is only for the computer running it. |
| Pairing never reaches server | Check WebSocket proxying and `APP_ORIGIN`. Use `npm start`, not `next start`. |
| Wi-Fi connects slowly or fails | Confirm shared LAN, no guest isolation/VPN, and local UDP/mDNS reachability; try a personal hotspot. |
| Mobile internet connects on one network only | Configure TURN, DNS, public/private mapping and firewall ports; test `FORCE_TURN=true`. |
| Wrong mode | Choose the same Wi-Fi or Mobile internet option on both devices. |
| Large transfer crashes a phone | Use smaller batches. This version buffers files and ZIPs in memory. |
| Folder chooser missing | Use a supported desktop browser, or ZIP the folder and send the ZIP. |
| Session lost on refresh/restart | Expected: create a new invitation and retry. Save received downloads before refreshing. |

Browser capabilities: [Web Bluetooth](https://developer.mozilla.org/en-US/docs/Web/API/Web_Bluetooth_API), [WebRTC data channels](https://developer.mozilla.org/en-US/docs/Web/API/WebRTC_API/Using_data_channels), [Next.js custom servers](https://nextjs.org/docs/app/guides/custom-server), [Coturn configuration](https://github.com/coturn/coturn/blob/master/examples/etc/turnserver.conf).
