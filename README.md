# Scaprin · Scan to Print

Scaprin sends print requests from a customer’s device to the shop computer. Django and PostgreSQL manage accounts, permanent QR codes, shop locations and print queue metadata. Documents transfer to the shop over WebRTC. PowerPoint uses a temporary PDF converter and keeps the original file on the receiving device.

## Use Scaprin

1. Select **For shop owners** to register a shop or a private office. Enter your first and last names, verify your email, and create a password. **Forgot your password?** sends a reset link. Set your contact details, printer defaults and per-page prices. Allow location access from the shop to list it in nearby results. Scaprin saves the first shop location and asks automatically for a new Google account. If you skipped location, use **Counter settings → Use current shop location**.
2. Use **Print QR poster** to print the branded A4 poster at the counter. **Download shop QR** saves the poster as an SVG with the shop name, Scaprin logo, website and tagline. Nearby customers who share their location can see shops within 5 km, their distance and their QR. Public shop QR links accept guests. Private offices continue to use member invitations.
3. The QR opens the upload card with black-and-white and colour page prices. Add up to eight PDF, Word (.docx), PowerPoint (.ppt/.pptx), PNG, JPEG or WebP files and select a paper size. **Print separately** gives each file its own serial number and applies the same settings to all files. **Together on one sheet** scales all pages to fit on one side and uses one serial number and one printed-page charge per copy. Word and PowerPoint use temporary PDF conversion for this layout. Use **ID card** to upload and optionally crop both sides for a single A4 sheet. Use **Scan document** to open the mobile camera, crop a scan, and choose a filter before adding it to a print request.
4. Select **Approve and print** to send a request to the Windows printer assigned to its paper size. Customers see **Ready to collect** after Windows reports completion. Completed requests appear in **Print reports** with their page counts and charges.
5. The app accepts 20 MB per file, 100 source pages per file, 20 copies and 200 printed pages per request including copies. PowerPoint converts each slide to a print page. Use PDF for an exact layout if the original fonts are unavailable on the converter.

### Connect a Windows printer

1. Install the physical printers in Windows. Download and run **Scaprin Print Setup** on a 64-bit Windows 10 or 11 computer. The small online installer downloads the runtime. The offline installer includes it. To update, quit Scaprin Print from the Windows system tray before running setup. Scaprin Print starts in the system tray when you sign in to Windows.
2. Assign an installed printer to each paper size you offer and save. Load those paper sizes in the corresponding trays.
3. Open **Printer setup** in the dashboard. Generate a pairing code and enter it in Scaprin Print within five minutes. You can also use **Connect** from the same Windows computer. The dashboard shows **Connected** when the background app sees an assigned printer online. The setup dialog includes a Bengali walkthrough.

The customer keeps their tab open until receipt. Scaprin Print can receive documents with the shop browser closed. Keep the Windows computer awake and connected. The dashboard can approve or reject queued jobs from another device. Customers can authorize a local original-file download. Some drivers report completion before paper is ejected, and some provide no completion confirmation. Check the physical printer before retrying an unconfirmed job.

Automatic printing starts disabled. Set a limit of 1–10 printed pages per rolling hour to enable unattended printing. The limit covers all unapproved requests and counts copies. Larger requests wait for operator approval. Disconnecting or closing the counter turns off automatic printing.

Rebuild the online and offline installers with NSIS and the official [Electron 45.8.2 Windows x64 ZIP](https://github.com/electron/electron/releases/tag/v45.8.2):

```sh
python scripts/package-windows-printer.py path/to/electron-v45.8.2-win32-x64.zip
python scripts/package-windows-installer.py public/downloads/scaprin-print-windows-x64.zip
```

Deploy both generated executables in `public/downloads/` with the frontend. The online setup fetches the versioned offline installer from scaprin.com and checks its pinned SHA-256 before running it. Upgrading from 2.x requires pairing again because the new app uses one-time pairing and enforces the unattended print limit. A draft expires after 15 minutes. Submitted jobs expire after one hour. Scaprin releases temporary document references when a request closes.

## Run locally

With Docker Compose, copy `.env.example` to `.env`, generate separate random values for `DJANGO_SECRET_KEY` and `POSTGRES_PASSWORD`, and run:

```sh
docker compose up --build -d
```

Open `http://localhost:3001`. The backend runs migrations before serving requests. The converter service runs LibreOffice on a private Docker network and removes its temporary files after each conversion. PostgreSQL uses the `postgres_data` Docker volume. Only the frontend publishes a port. To run without Docker, start PostgreSQL, install the pinned Python dependencies in a virtual environment and run the following from the repository root:

```sh
python -m pip install -r backend/requirements.txt
export DJANGO_DEBUG=true
export APP_ORIGIN=http://localhost:3001,http://127.0.0.1:3200
export POSTGRES_DB=scaprin POSTGRES_USER=scaprin POSTGRES_HOST=127.0.0.1
python backend/manage.py migrate
python -m uvicorn scaprin.asgi:application --app-dir backend --host 127.0.0.1 --port 8000
```

Set `POSTGRES_PASSWORD` if your local server requires one. In another terminal with Node.js 24 or later, run `npm ci` then `npm run dev`. The frontend proxies HTTP and WebSockets to Django at `http://127.0.0.1:8000`. Use separate browser profiles to test the customer and operator. Mobile devices need a trusted HTTPS origin.

## Deploy

Set `APP_ORIGIN` to the public HTTPS URL, `BIND_ADDRESS=127.0.0.1` and `TRUST_PROXY=true` for an existing trusted Nginx proxy. Use the Nginx configuration in [deploy/nginx-scaprin-https.conf](deploy/nginx-scaprin-https.conf) and forward to port 3001 with WebSocket upgrades enabled. For the existing deployment with coturn, keep the current TURN settings and run from the active release directory:

```sh
docker compose -p droply -f compose.yaml -f compose.production.yaml --profile turn up -d --build db converter backend app
```

For a new VPS with ports 80 and 443 available, set `DOMAIN`, point DNS to the VPS and start the Caddy service through `compose.production.yaml`. Use the existing `deploy/` scripts when maintaining Nginx and Certbot. Health checks at `/api/health` verify Django’s database connection. Back up the PostgreSQL database and keep the Django key in the protected environment file.

For email registration and password reset, set `EMAIL_HOST`, `EMAIL_PORT`, `EMAIL_HOST_USER`, `EMAIL_HOST_PASSWORD` and `DEFAULT_FROM_EMAIL` with your SMTP provider. Configure TLS as required by the provider and recreate the backend. Django writes test emails to the console when running with `DJANGO_DEBUG=true` and no SMTP host.

For Google sign-in, configure a Google Cloud **web application** OAuth client with the exact redirect URI `https://scaprin.com/api/account/google/callback` and set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` in the deployment environment. Recreate the backend after changing them. A user with an existing password account can log in with the password and use **Link a Google account** in counter settings. [Google OpenID Connect setup](https://developers.google.com/identity/openid-connect/openid-connect)

When direct WebRTC connectivity fails, the browser can use the configured TURN relay. Set `TURN_HOST`, `TURN_SECRET` and, for NAT, `TURN_EXTERNAL_IP`. The relay accepts TCP/UDP 3478 and its configured relay-port range. The ASGI signaling process runs as one worker so both peers’ Socket.IO connections share signaling state.

## Verify

```sh
python backend/manage.py test scaprin
npm run typecheck
npm test
npm run build
npm run test:e2e
```

Run the Django test suite against a PostgreSQL role allowed to create test databases. Keep Django listening at port 8000 for Playwright and add `http://127.0.0.1:3200` to its `APP_ORIGIN` during testing. Set `SCAPRIN_DEV_EMAIL_DIR` to the same writable local test inbox directory in both Django and Playwright, with `DJANGO_DEBUG=true` and no SMTP host. Browser tests default to `/opt/google/chrome/chrome`. Set `CHROME_PATH` to use another Chromium executable. The browser tests exercise actual WebRTC transfers and capture submissions to a simulated Windows printer bridge. Use a physical printer to verify spooling, media and duplex.
