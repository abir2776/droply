# Scaprin

Customers scan a shop QR, select one document, choose settings and send a print request. **Document contents transfer through an encrypted WebRTC data channel between the customer browser and the shop browser. The application server stores queue metadata in memory and relays connection descriptions; it does not accept, render, store or serve document files.**

PDFs, Word (.docx), PNG, JPG/JPEG and WebP are read and previewed on the devices. Limits: **20 MB per original file, 100 source pages, 20 copies, 200 output pages including copies**. Oversized selections and dropped files show an immediate error before any request or transfer. The receiving browser checks the file size and verifies its SHA-256 hash. The limit bounds browser memory and processing, even though files are not stored on the server.

## Use it

1. Open the site using **trusted HTTPS** on both devices (localhost is allowed for local development). The public HTTP IP address cannot provide the secure browser context required by this implementation.
2. On the shop computer choose **Shop dashboard**, set the shop name and page prices, and open the counter. Keep this tab open.
3. The customer chooses a **Transfer method** on the customer screen or above the file picker. They scan the shop QR or enter the shop code, select a document and press **Continue**. PDFs open print settings while the file transfers. The shop browser counts PDF pages once the file arrives, and the customer sees the page count and price before sending the request. Keep both tabs open until the shop confirms receipt. Multiple customers can connect to the same shop independently.
4. Choose colour, sides, page range and copies. **Send to shop** becomes available after receipt. The estimate is selected pages × copies × the shop's B&W/colour rate. Duplex does not halve the price.
5. The shop previews pages locally. **Approve and print** opens a print window that obtains pages from the dashboard using a same-origin message channel, without HTTP file requests. Allow pop-ups. Use **1 copy / All pages** in the browser dialog, because ranges and copies are already applied. Set duplex, printer colour, paper size and scaling manually.
6. Confirm physical success using **Mark printed & ready**. Rejection, cancellation, expiry, completion or closing the counter releases the application's local document references and closes peer connections. Print windows clear their pages after observing closure. Saved downloads and OS/printer copies must be deleted manually.

PDFs preserve pagination. Word preview uses browser layout and explicit document page breaks; fonts, pagination and layout can differ from Microsoft Word. Export Word documents to PDF when exact output or page counts matter. Images are limited to 40 megapixels. PDFs are rasterized locally for preview/printing with a maximum 2000-pixel edge. Unsupported or locked documents must be corrected on the customer's device.

### Transfer methods

- **Wi-Fi / hotspot** is usually fastest for large files when both devices share a good local network. The document goes directly between the devices without a relay. Both tabs still need to reach the website for pairing. If the Wi-Fi network blocks devices from reaching each other, switch to Internet in print settings.
- **Internet** is the default and supports devices on different networks, including mobile data. WebRTC can still use a direct connection, or use the configured TURN relay when needed. Transfer speed depends on both devices' connections.
- **Bluetooth** appears as unavailable. Web Bluetooth lets supporting browsers connect to Bluetooth Low Energy peripherals. Direct Bluetooth file sharing between a phone and the shop computer would require software outside this website.

## Privacy, permissions and recovery

- The server receives filenames, sizes, page counts, settings, status and connection information. These are metadata; document contents do not use the HTTP API or Socket.IO. API JSON bodies are bounded to 4 KB and signaling messages to 48 KB. WebRTC file chunks use a separate browser-to-browser data channel.
- Direct connections are attempted first. When configured, TURN may relay encrypted WebRTC traffic without storing document files. Some mobile networks or isolated Wi-Fi networks require TURN. HTTPS alone does not guarantee that peers can connect.
- The original document resides in the receiving browser's memory for local preview and printing. It is not persisted in IndexedDB, localStorage or on the application server. Browser internals and OS memory management may use their own caches/swap.
- **Allow shop to edit & download** controls the app's download button. The customer can enable/revoke it while the request is active. Because the receiving device has the original bytes, this cannot prevent a person controlling that device from extracting or saving them outside the app. It is not server-enforced original-file protection or DRM. Screenshots, Save as PDF, browser tooling and printer spooling cannot be prevented.
- Shop and customer keys are stored in their original tab's `sessionStorage`. Do not share the operator browser profile. Only authenticated matching peers can exchange connection descriptions for a request.
- A draft expires after 15 minutes, submitted requests after one hour and shop codes after eight hours. Closed request metadata remains for up to an hour. Closing a counter expires its active requests. A server restart loses all queue metadata.
- Refreshing the shop tab loses its in-memory files. Active requests attempt to transfer again while the customer tab remains open. Refreshing the customer tab requires selecting the same document again and choosing **Retry transfer**. If both devices have lost their file references, reselect the source document. Closing a browser tab does not guarantee immediate deletion of OS/browser copies.

## Run locally

Install Node.js 24 or later. Server-side Poppler and LibreOffice are no longer required.

```bash
cp .env.example .env
npm ci
npm run dev
```

Open **http://localhost:3001**. Test shop and customer in separate browser contexts/profiles. `localhost` on a phone points to the phone itself: use the deployed HTTPS site for actual devices.

For a production build:

```bash
npm run build
npm start
```

The build copies PDF.js worker, font, CMap and WASM assets from the pinned dependency into `public/`, so document rendering does not depend on third-party CDNs. Run the custom `server.mjs`. `GET /api/health` returns `{"status":"ok","service":"scaprin"}`.

## Docker, HTTPS and TURN

```bash
cp .env.example .env
```

Set `DOMAIN`, point its DNS A record at the VPS and allow TCP 80/443 (UDP 443 optional). Set `TRUST_PROXY=true` only behind a trusted proxy, and keep the application port on loopback. Caddy terminates HTTPS:

```bash
docker compose -f compose.yaml -f compose.production.yaml up --build -d
docker compose -f compose.yaml -f compose.production.yaml logs -f
```

For networks requiring a relay, set `TURN_HOST` and a strong random `TURN_SECRET` (for example, generate with `openssl rand -hex 32`), point the TURN hostname at the VPS, and allow TCP/UDP 3478 plus UDP 49160–49200. Then enable the TURN profile:

```bash
docker compose -f compose.yaml -f compose.production.yaml --profile turn up --build -d
```

`deploy/start-turn.sh` uses time-limited credentials. If the TURN VPS is behind cloud NAT, set `TURN_EXTERNAL_IP=PUBLIC_IP/PRIVATE_IP`. `FORCE_TURN=true` can verify relay operation. TURN is a network relay, not document storage.

### Scaprin on the existing Nginx server

In the authoritative DNS zone, point `scaprin.com` and `www.scaprin.com` to `77.68.99.7` using A records. The VPS serves these names over IPv4.

In the server's existing checkout, set `DOMAIN=scaprin.com`, `APP_ORIGIN=https://scaprin.com,http://77.68.99.7`, `BIND_ADDRESS=127.0.0.1` and `TRUST_PROXY=true` in `.env`. Run `docker compose up --build -d` to rebuild the app behind Nginx. When TURN is enabled on this server, set `TURN_HOST` and `TURN_SECRET` as above and start only the relay service:

```bash
docker compose -f compose.yaml -f compose.production.yaml --profile turn up -d --no-deps turn
```

Install these configs after the app is healthy. The timer uses the server's existing Certbot account to issue the certificate when the records resolve, enables the HTTPS site, then disables itself. The existing Certbot renewal timer handles subsequent renewals.

```bash
sudo install -d -m 755 /var/www/scaprin-acme
sudo install -m 644 deploy/nginx-scaprin-http.conf /etc/nginx/sites-available/scaprin-http
sudo install -m 644 deploy/nginx-scaprin-https.conf /etc/nginx/sites-available/scaprin-https
sudo ln -s /etc/nginx/sites-available/scaprin-http /etc/nginx/sites-enabled/scaprin-http
sudo nginx -t && sudo systemctl reload nginx
sudo install -m 755 deploy/enable-scaprin-https.sh /usr/local/sbin/enable-scaprin-https
sudo install -m 644 deploy/scaprin-https.service deploy/scaprin-https.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now scaprin-https.timer
```

### Existing Nginx IP route

`deploy/nginx-ip.conf` routes `http://77.68.99.7` to the local app without changing existing named sites. It supports WebSockets and limits HTTP bodies to **64 KB**, since document sizes no longer affect HTTP requests. The application still enforces the separate 20 MB per-file peer-transfer limit. This IP HTTP route can check website/API availability; **use a trusted HTTPS site for transfers**.

From the VPS project directory, after updating the source and rebuilding the app:

```bash
sudo install -m 644 deploy/nginx-ip.conf /etc/nginx/sites-available/droply-ip
# Only if this symlink does not already exist:
sudo ln -s /etc/nginx/sites-available/droply-ip /etc/nginx/sites-enabled/droply-ip
sudo nginx -t && sudo systemctl reload nginx
```

A trusted HTTPS Nginx site must also proxy HTTP/WebSockets to `127.0.0.1:3001`. Set `APP_ORIGIN` to the exact public HTTPS origin, `BIND_ADDRESS=127.0.0.1` and `TRUST_PROXY=true`. Do not expose an untrusted proxy or the backend port publicly. Keep existing unrelated domain server blocks enabled.

## Verify

```bash
npm run typecheck
npm test
npm run build
npm run test:e2e
```

Browser tests use `/opt/google/chrome/chrome` by default; override `CHROME_PATH` as needed. They require local sockets and Chrome permissions. Backend tests cover metadata-only storage, rejection of multipart uploads, file/page limits, lifecycle, permission metadata and authenticated peer signaling. Browser tests exercise real local WebRTC transfers, local PDF/Word/image previews, printing, file size errors, HTTP error handling, download-button consent, refresh recovery and mobile layout.

Physical printing, actual iPhone cameras, public HTTPS, cross-network TURN and Docker execution require deployment checks. Legacy generic transfer/signaling modules and their tests remain for compatibility; the print server exposes only the metadata print API and authenticated print signaling.

## Architecture

- `app/page.tsx`: customer flow and operator dashboard.
- `lib/use-print-transfer.ts`: per-request authenticated WebRTC connections and in-memory receipt.
- `lib/local-document.ts`: browser PDF/Word/image preparation, local previews and print-window page delivery.
- `lib/transfer.ts`: ordered chunk transfer, backpressure and integrity verification.
- `server/print-queue.mjs`: metadata, authentication, settings and lifecycle, with no document filesystem operations.
- `server/print-signaling.mjs`: bounded offer/answer/ICE relaying to matching authorized devices.
- `lib/print-limits.mjs`: shared 20 MB selection/metadata limit.
- `app/print/[id]/page.tsx`: local-page printing and closure tracking.
