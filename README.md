# Scaprin · Scan to Print

Scaprin sends print requests from a customer’s device to the shop computer. Django and PostgreSQL manage accounts, permanent QR codes, printer defaults, office membership and print queue metadata. WebRTC carries document contents between browsers. The backend does not receive or store the document.

## Use Scaprin

1. On the computer connected to the printer, open **Shop dashboard**. Register with email and password or continue with Google if it is configured. Register a shop or office counter and set its name, contact details, paper size, sides, colour and per-page prices.
2. Share the permanent QR. Customers at a shop can scan it or enter its code. For a private office, open **Counter settings → Office access** and give each employee a one-use invitation. Employees sign in before they accept and can reuse the office QR afterward. The admin manages the print queue and can remove employee access.
3. The customer selects a PDF, DOCX, PNG, JPEG or WebP, then chooses colour, sides, range and copies. Both browsers stay open until the shop receives the file. The quote is based on selected pages × copies × the price per page. Scaprin assigns each request a serial number for that counter. Customers see it in settings and tracking, and operators see the same number in their print queue.
4. Connect the Windows printer app on the shop laptop using the setup below. Select **Approve and print** to submit to the chosen printer. Scaprin sends the requested paper, sides, colour, page range and copies.
5. When Windows reports completion, the customer sees **Ready to collect** automatically. They can use **Print another file** with the same QR or **Back to home** to choose another counter. Before submission, **Back to upload** preserves the selected file and **Choose another file** clears it. A pending request can be replaced. While a job is printing, a second file opens as a separate request and the first one stays visible.
6. **Shop profile** shows the counter’s contact details, defaults, prices and shop code. Select **Edit profile** to update the counter. **Print reports** shows completed documents, page counts, and print charges for the current week, month, year or custom dates in Bangladesh time. Reports keep completed-job details for the shop after the live queue expires. Print charges reflect the price at submission.

The app accepts documents up to 20 MB, 100 source pages, 20 copies and 200 printed pages including copies. PDF pages preserve pagination. DOCX layout depends on browser fonts and explicit page breaks. Use PDF when exact pagination matters. The app’s original download button follows the customer’s consent.

### Connect a Windows printer

The printer guide opens on the first visit to **Shop dashboard** after signing in. Open **Printer setup** from the dashboard any time to see the checklist and download **Scaprin Print for Windows**. Download and run **Scaprin Print Setup** on the shop laptop. The first run downloads the printing components over the internet and adds **Scaprin Print** to the Start menu. Choose an installed physical printer, select **Use this printer**, and copy the connection key. Paste it into **Connect printer** on scaprin.com. Allow access to apps on your device if Chrome or Edge asks. Keep the Windows app running. The app receives automatic jobs while the browser is minimized or on another tab. The laptop must stay awake. This is a one-time connection for that browser profile. The language selector at the top switches the web interface between English and Bangla and remembers the choice in that browser.

**Approve and print** submits directly to the selected Windows queue. Enable **Automatic printing** to submit received requests without approval. Both actions use the same direct connection and suppress the browser preview, date, page title, URL and headers or footers. The Windows app accepts only requests from scaprin.com on the laptop’s loopback interface with its connection key. Rendered pages travel only within the shop computer and are released by the app after submission. The Windows spooler manages its own copy.

Install the latest download to use background printing and automatic pickup updates. Scaprin tracks the matching Windows print job and marks it ready after a completion report. Some drivers report completion before the paper is ejected, and some do not provide confirmation. When confirmation is unavailable, the request shows a status message and the operator can check the Windows queue before retrying. For unattended printing, keep Scaprin Print running on the laptop. [Windows print job status](https://learn.microsoft.com/en-us/windows/win32/printdocs/job-info-2)

The installer targets 64-bit Windows 10 or later. It downloads the versioned Electron package automatically. To rebuild both files, install NSIS, download the official [Electron 45.8.2 Windows x64 ZIP](https://github.com/electron/electron/releases/tag/v45.8.2) and run:

```sh
python scripts/package-windows-printer.py path/to/electron-v45.8.2-win32-x64.zip
python scripts/package-windows-installer.py public/downloads/scaprin-print-windows-x64.zip
```

The first script checks the runtime’s pinned SHA-256. The second creates the setup EXE and a versioned runtime ZIP under `public/downloads/`. Deploy both files to scaprin.com with the frontend. Older EXEs use their original versioned ZIP. Bump the app version when changing its package.

### File retention and recovery

Keep the customer tab open until receipt. A shop refresh clears its in-memory document and requests a transfer again from the open customer tab. If the customer also refreshed, select the same file and use **Retry transfer**. The app releases its document references after rejection, cancellation, expiry, completion or closing the counter. The receiving device’s user can save or capture files through browser or OS tools. Delete any saved copies after printing.

A draft expires after 15 minutes. Submitted jobs expire after one hour, and closed metadata is kept for up to another hour. Closing a counter expires active jobs and keeps the account and its QR. QR codes from the former temporary-shop flow must be replaced with registered codes.

## Run locally

With Docker Compose, copy `.env.example` to `.env`, generate separate random values for `DJANGO_SECRET_KEY` and `POSTGRES_PASSWORD`, and run:

```sh
docker compose up --build -d
```

Open `http://localhost:3001`. The backend runs migrations before serving requests. PostgreSQL uses the `postgres_data` Docker volume. Only the frontend publishes a port. To run without Docker, start PostgreSQL, install the pinned Python dependencies in a virtual environment and run the following from the repository root:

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
docker compose -p droply -f compose.yaml -f compose.production.yaml --profile turn up -d --build db backend app
```

For a new VPS with ports 80 and 443 available, set `DOMAIN`, point DNS to the VPS and start the Caddy service through `compose.production.yaml`. Use the existing `deploy/` scripts when maintaining Nginx and Certbot. Health checks at `/api/health` verify Django’s database connection. Back up the PostgreSQL database and keep the Django key in the protected environment file.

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

Run the Django test suite against a PostgreSQL role allowed to create test databases. Keep Django listening at port 8000 for Playwright and add `http://127.0.0.1:3200` to its `APP_ORIGIN` during testing. Browser tests default to `/opt/google/chrome/chrome`. Set `CHROME_PATH` to use another Chromium executable. The browser tests exercise actual WebRTC transfers and capture submissions to a simulated Windows printer bridge. Use a physical printer to verify spooling, media and duplex.
