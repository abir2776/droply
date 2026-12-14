# Droply — a dedicated print counter

Customers scan a shop QR, upload one document, choose print settings and send a request. The shop computer receives a live queue notification. **Approve and print** opens the browser print dialog. **Edit file · download** is available only when the customer explicitly enables editing. Downloads are blocked by the server when permission is off, including direct requests to the original-file URL.

The customer flow and shop dashboard follow the supplied PrintQ reference. Editing uses an external app, as requested: the operator downloads the original and opens it in Word, an image editor or another app. There is no built-in document editor.

## Use it

1. On the shop computer, choose **Shop dashboard**, enter the shop name and prices per printed page in taka, then open the counter.
2. Display the shop QR. Enable desktop notifications if desired; the visible queue and browser title update automatically about every two seconds while the dashboard is open. Browser background throttling can delay updates. Keep the counter open.
3. The customer scans the QR or enters the shop code, uploads a PDF, DOCX or image, then selects colour, sides, pages and copies. Page counts are detected on the server. The estimate is printed pages × copies × the shop's colour/B&W rate; duplex does not halve the price.
4. **Allow shop to edit & download** starts off. The customer can enable or revoke it on the tracking screen while the request is active. Original downloads never start automatically.
5. The shop selects a request and previews rendered pages. **Approve and print** opens a print window with the requested range, copies and grayscale treatment. Allow site pop-ups. Choose **1 copy / All pages** in the browser dialog, because copies and page ranges are already applied. Select the requested duplex option and check printer colour, paper size and scaling manually.
6. After physical printing succeeds, choose **Mark printed & ready**. This updates the customer's tracking screen and deletes the server files. Rejecting, cancelling or expiring a request also deletes them. If an original was downloaded for editing, print the edited document from that external app and then mark the request ready.

Supported: PDF, Word **.docx**, PNG, JPG/JPEG and WebP. Limits: **20 MB per file, 100 source pages, 20 copies, 200 output pages including copies**. Legacy .doc, folders and general file sharing are not exposed in this print app. PDF pages are rasterized up to 2480 pixels on the longest edge; images up to 1600 pixels. Use the preview to check quality. Word conversion may change layout or substitute fonts; PDF is preferable when exact layout matters. A4 print layout is the default.

## Privacy and lifecycle

- Files are held in a private temporary directory outside `public/`. They are uploaded to the application server, not sent peer to peer. Use **trusted HTTPS** in production to encrypt uploads and downloads.
- The shop QR is a public upload capability for that shop. It does not contain the private operator key. The operator key is stored in the shop tab's `sessionStorage`; each customer request has its own private key. They survive a refresh in the same tab. There are no accounts or permanent shop identities. Do not share the shop browser profile or duplicate its operator session with untrusted people.
- Only the matching operator can request rendered previews or print pages. The original download endpoint also checks the customer's current permission on every request. Customers cannot grant permission to another shop.
- A draft expires after 15 minutes. A submitted request expires after one hour, including time spent printing. A shop code lasts eight hours. Expired files are swept about every 30 seconds and are inaccessible through the job endpoints once expired. Closing a counter expires all its active requests. Refresh preserves the tab's keys; closing a customer tab does not immediately cancel a request.
- Completion, rejection and cancellation delete original, converted and rendered files from the server. Terminal status metadata stays for up to an hour. The print window drops its rendered pages after it observes the closed status. API/file responses use `Cache-Control: no-store`.
- **A web app cannot prevent screenshots, browser Save as PDF, OS print spooling, or a user saving rendered page images.** This app protects original-file downloads; it does not provide DRM or guarantee removal of printer/OS/browser copies. Previously permitted downloads cannot be remotely revoked or deleted: the operator must delete them. Printing is manually confirmed because browsers cannot reliably report physical printer success.
- Sessions and keys exist in memory. A server restart loses the queue; leftover files for this app's port are cleared on the next start. Normal shutdown also removes the temporary directory. The Docker configuration stores `/tmp` in bounded memory-backed storage and limits container memory/processes. No user document volume should be mounted or backed up.
- This is a single-process deployment with bounded uploads, render/conversion timeouts and per-IP request limits. For an internet-facing service, isolate the converter service from sensitive hosts and restrict its network access. File parsers operate on untrusted uploads. The included container is non-root and drops Linux capabilities; it is not a complete hostile-document sandbox.

## Run locally

Install Node.js 24 LTS or later, Poppler (`pdfinfo`, `pdftoppm`) and LibreOffice Writer. On Ubuntu/Debian:

```bash
sudo apt-get install poppler-utils libreoffice-writer fonts-noto-core
cd droply
cp .env.example .env
npm ci
npm run dev
```

Open **http://localhost:3001**. Test shop and customer in separate browser contexts/profiles, or separate tabs with their roles selected. Phone and computer must use the same reachable HTTPS origin; `localhost` on a phone points to the phone itself. Camera scanning and desktop notifications need a secure browser context; manual codes are the fallback.

For production-style testing:

```bash
npm run build
npm start
```

`npm start` runs the custom Node HTTP backend. Do not use `next start` or static/serverless hosting for this version. `GET /api/health` returns `{"status":"ok","service":"droply"}`.

## Docker and HTTPS deployment

The Docker image includes Poppler, LibreOffice Writer, and Noto fonts. Docker is not required for local Node development.

```bash
cp .env.example .env
docker compose up --build -d
docker compose logs -f app
```

Set `DOMAIN` to your domain and point its DNS A record at the VPS. Open ports TCP 80/443 (UDP 443 optional). Keep the app port 3001 on loopback and let Caddy terminate HTTPS. Set `TRUST_PROXY=true` only behind your trusted reverse proxy; it enables use of the first `X-Forwarded-For` address for rate limits.

```bash
docker compose -f compose.yaml -f compose.production.yaml config --quiet
docker compose -f compose.yaml -f compose.production.yaml up --build -d
docker compose -f compose.yaml -f compose.production.yaml logs -f
```

Open `https://YOUR_DOMAIN`. No WebRTC, STUN or TURN service is needed by the print flow. Legacy TURN settings/profile and old transfer helper modules remain for compatibility with the earlier source, but the app server no longer exposes the old signaling service.

After updating the source, rebuild and recreate the app with the same Compose command. This cancels existing sessions. `docker compose down` stops local services; omit `-v` to retain Caddy certificate volumes when using production Compose.

## Architecture

- `app/page.tsx`: QR/code entry, upload, settings, tracking and the live operator dashboard.
- `app/print/[id]/page.tsx`: authenticated rendered-page printing with no original document URL.
- `server/print-queue.mjs`: capability authentication, permission enforcement, conversion, rendering, job transitions, limits and deletion.
- `lib/print-client.ts`: typed client API and page-range helpers.
- `server.mjs`: Next.js custom server and print API.
- `components/qr-scanner.tsx`: camera scan and manual-code fallback.
- `Dockerfile`, `compose*.yaml`, `deploy/`: non-root container, temporary storage, HTTPS and proxy settings.

## Verify

```bash
npm run typecheck
npm test
npm run build
npm run test:e2e
```

Playwright uses `/opt/google/chrome/chrome` by default. Set `CHROME_PATH` to a local Chrome/Chromium binary if needed. Tests need permission to bind loopback ports and launch Chrome. Backend tests cover real PDF/image rendering, DOCX conversion, permissions/revocation, shop isolation, ranges/costs, cleanup and expiry. Browser tests cover upload → settings → queue → approve → print → ready, download consent/revocation, rejection/cancellation, refresh recovery, QR decoding and mobile layouts. Print-dialog calls are stubbed in browser tests; actual printer output, device cameras, Docker execution and public HTTPS need deployment checks.

## Troubleshooting

- **Upload cannot be read:** install Poppler and LibreOffice Writer on the server; use a valid, unlocked supported file.
- **No print window:** allow pop-ups and use Reopen print window for a request already printing.
- **Edit is disabled:** ask the customer to enable editing on their tracking screen. The server enforces this permission.
- **Printer dialog cancelled or printer failed:** leave the request printing, then reopen the print window. Mark ready only after success.
- **Request gone after restart or refresh in a different tab:** queues are temporary and private keys live in the original tab. Create a new request or counter.
- **Server busy:** conversion/rendering is bounded; wait, retry and use a smaller document.

### Existing Nginx: serve the IP on port 80, with Droply on port 3001

If the provider blocks public TCP 3001 but an existing host Nginx server is reachable on port 80, add a separate IP-specific site. The included `deploy/nginx-ip.conf` targets `77.68.99.7`; replace that IP if deploying elsewhere. It proxies HTTP and WebSockets to Droply without changing the existing domain server blocks. Keep the existing CallPilot Nginx configuration enabled.

On the VPS, update these settings in `/var/www/droply/.env` (preserve any other settings):

```dotenv
APP_ORIGIN=http://77.68.99.7
PORT=3001
HOSTNAME=0.0.0.0
BIND_ADDRESS=127.0.0.1
TRUST_PROXY=true
```

Use the base Compose file, since Nginx already owns the web ports:

```bash
cd /var/www/droply
sudo docker compose -f compose.yaml up -d --force-recreate app
sudo install -m 644 deploy/nginx-ip.conf /etc/nginx/sites-available/droply-ip
sudo ln -s /etc/nginx/sites-available/droply-ip /etc/nginx/sites-enabled/droply-ip
sudo nginx -t && sudo systemctl reload nginx
curl -H 'Host: 77.68.99.7' http://127.0.0.1/api/health
```

Upload the new config file to the VPS first if it is not in the server's project copy. If the symlink already exists and points to that same config, skip the `ln` command. Reload only after `nginx -t` succeeds. Open **http://77.68.99.7** with no `:3001` suffix. Requests for the existing domain names still use their own Nginx server blocks. This HTTP configuration establishes website access; it does not add trusted HTTPS, which camera access and encrypted uploads require outside localhost. The existing HTTPS IP URL may continue to reach a different default site until you configure a certificate and an HTTPS server block for Droply.

To remove this IP-specific route, remove only `/etc/nginx/sites-enabled/droply-ip`, run `sudo nginx -t`, then reload Nginx. This does not remove the existing domain site file.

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

Direct HTTP access lets you verify that the page and backend are reachable. Camera scanning and encrypted uploads need a trusted HTTPS context, except for local testing. When switching to the HTTPS/Caddy deployment, restore `BIND_ADDRESS=127.0.0.1` and configure the public HTTPS origin.
