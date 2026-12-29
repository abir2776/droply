import { test, expect, type Browser, type Page } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import sharp from 'sharp';
import JSZip from 'jszip';
import type { PrintOutput } from '../../lib/print-output';
import { BarcodeFormat, BinaryBitmap, DecodeHintType, HybridBinarizer, MultiFormatReader, RGBLuminanceSource } from '@zxing/library';

async function register(page: Page, email = `operator-${randomBytes(7).toString('hex')}@example.com`) {
  const inbox = process.env.SCAPRIN_DEV_EMAIL_DIR;
  if (!inbox) throw new Error('Set SCAPRIN_DEV_EMAIL_DIR for the local Django test inbox.');
  const owners = page.getByRole('button', { name: 'For shop owners', exact: true });
  const register = page.getByRole('button', { name: 'Register', exact: true }).first();
  await expect(owners.or(register).first()).toBeVisible();
  if (await owners.isVisible()) await owners.click();
  await register.click();
  await page.getByLabel('First name').fill('Test');
  await page.getByLabel('Last name').fill('Operator');
  await page.getByLabel('Email', { exact: true }).fill(email);
  await page.getByRole('button', { name: 'Send verification email', exact: true }).click();
  await expect(page.getByText('Check your email for the verification link.')).toBeVisible();
  let fragment: string | undefined;
  for (const file of await readdir(inbox)) {
    const message = await readFile(`${inbox}/${file}`, 'utf8');
    if (!message.includes(`To: ${email}\n`)) continue;
    fragment = message.match(/#action=verify&token=[^\s]+/)?.[0];
    if (fragment) break;
  }
  if (!fragment) throw new Error('The verification message was missing from the test inbox.');
  const original = new URL(page.url());
  await page.goto(`/?dashboard=1&verify=1${fragment}`);
  await page.getByLabel('New password', { exact: true }).fill('Scaprin-test-4x9&password');
  await page.getByRole('button', { name: 'Verify email and create account' }).click();
  await expect(page.getByRole('button', { name: 'Log out' })).toBeVisible();
  if (original.hash) await page.evaluate(hash => { location.hash = hash; }, original.hash);
}

async function connectWindows(operator: Page) {
  await operator.getByRole('button', { name: 'Printer setup', exact: true }).click();
  const modal = operator.getByRole('dialog', { name: 'Printer setup' });
  await modal.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(modal.getByText('Connected', { exact: true })).toBeVisible();
  await modal.getByRole('button', { name: 'Close printer setup' }).click();
}

const bridgeKey = 'ab'.repeat(32);

async function pairPrinter(operator: Page) {
  await operator.evaluate(key => localStorage.setItem('scaprin-printer-key', key), bridgeKey);
  await operator.reload();
  await expect(operator.getByText('Test physical printer', { exact: true })).toBeVisible();
}

async function openCounter(browser: Browser, office = false, pair = true) {
  const operatorContext = await browser.newContext({ permissions: ['geolocation'], geolocation: { latitude: 23.75, longitude: 90.40 } });
  const customerContext = await browser.newContext();
  const prints: PrintOutput[] = [];
  const stations: Awaited<ReturnType<Browser['newContext']>>[] = [];
  async function reportPrint(output: PrintOutput, state: 'queued' | 'finished') {
    const response = await operatorContext.request.post(`/api/print/jobs/${output.requestId}/dispatch`, {
      headers: { Authorization: `Bearer ${output.ticket}` },
      data: { state },
    });
    expect(response.ok()).toBe(true);
  }
  async function recordPrint(output: PrintOutput) {
    await reportPrint(output, 'queued');
    prints.push(output);
    return 'Test physical printer';
  }
  await operatorContext.addInitScript(() => {
    window.print = () => {
      document.documentElement.dataset.browserPrint = 'attempted';
      throw new Error('The website opened browser print preview.');
    };
  });
  await operatorContext.route('http://127.0.0.1:43182/**', async route => {
    const request = route.request();
    const headers = {
      'access-control-allow-origin': new URL(request.frame().url()).origin,
      'access-control-allow-headers': 'content-type, x-scaprin-key',
      'access-control-allow-methods': 'GET, POST, OPTIONS',
    };
    if (request.method() === 'OPTIONS') {
      await route.fulfill({ status: 204, headers });
      return;
    }
    if (request.method() === 'POST' && request.url().endsWith('/pair')) {
      const ticket = request.postDataJSON().ticket;
      const redeemed = await operatorContext.request.post('/api/print/station/pair', {
        headers: { Authorization: `Bearer ${ticket}` },
      });
      expect(redeemed.ok()).toBe(true);
      const { key } = await redeemed.json();
      const session = await browser.newContext();
      stations.push(session);
      await session.exposeBinding('recordPrint', (_source, output: PrintOutput) => recordPrint(output));
      await session.addInitScript(token => {
        window.scaprinStation = {
          key: async () => token, papers: async () => ['A4', 'A3'], save: async () => {},
          print: (window as unknown as { recordPrint: typeof recordPrint }).recordPrint,
        };
      }, key as string);
      await (await session.newPage()).goto('/station');
      await route.fulfill({ headers, json: { connected: true } });
      return;
    }
    expect(request.headers()['x-scaprin-key']).toBe(bridgeKey);
    if (request.method() === 'POST') await recordPrint(request.postDataJSON());
    await route.fulfill({ headers, json: { printer: 'Test physical printer', version: 2 } });
  });
  const operator = await operatorContext.newPage(), customer = await customerContext.newPage();
  await operator.goto('/?dashboard=1');
  await register(operator);
  if (office) await operator.getByLabel('Counter type').selectOption('office');
  await operator.getByLabel(office ? 'Office name' : 'Shop name', { exact: true }).fill('Campus Print Corner');
  await operator.getByLabel('Operator name').fill('Shop Operator');
  await operator.getByLabel('Phone number').fill('+8801700000000');
  await operator.getByRole('button', { name: 'Register counter & create QR' }).click();
  await expect(operator.locator('.shop-code')).toBeVisible();
  if (pair) await pairPrinter(operator);
  const code = (await operator.locator('.shop-code').innerText()).trim();
  await customer.goto(`/#shop=${code}`);
  if (!office) await expect(customer.getByRole('heading', { name: 'Upload your file' })).toBeVisible();
  const png = await sharp({ create: { width: 400, height: 550, channels: 3, background: '#ffffff' } }).composite([{ input: Buffer.from('<svg width="400" height="550"><text x="35" y="75" font-size="24" fill="#315e45">Campus assignment</text><text x="35" y="110" font-size="13">A document sent with permission.</text></svg>') }]).png().toBuffer();
  return {
    operator, operatorContext, customer, code, png, prints,
    finishPrint: () => reportPrint(prints.at(-1)!, 'finished'),
    close: async () => { await Promise.all([operatorContext.close(), customerContext.close(), ...stations.map(station => station.close())]); },
  };
}
async function upload(customer: Page, png: Buffer, allowEdit = false) {
  await customer.getByLabel('Choose print file').setInputFiles({ name: 'Assignment.png', mimeType: 'image/png', buffer: png });
  await customer.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(customer.getByRole('heading', { name: 'Make it your print.' })).toBeVisible();
  await expect(customer.getByRole('checkbox')).not.toBeChecked();
  if (allowEdit) await customer.getByRole('checkbox').check();
  await customer.getByRole('button', { name: 'Send to shop', exact: true }).click();
  await expect(customer.getByRole('heading', { name: 'Waiting for approval' })).toBeVisible();
  return JSON.parse((await customer.evaluate(() => sessionStorage.getItem('droply-job')))!);
}

test('a large print file transfers automatically and downloads byte for byte', async ({ browser }) => {
  const peers = await openCounter(browser);
  try {
    await expect(peers.customer.getByText('Transfer method', { exact: true })).toHaveCount(0);
    const width = 2480, height = 2600, channels = 3;
    const png = await sharp(randomBytes(width * height * channels), { raw: { width, height, channels } }).png().toBuffer();
    expect(png.length).toBeGreaterThan(18 * 1024 * 1024);
    await upload(peers.customer, png, true);
    const edit = peers.operator.getByRole('button', { name: 'Edit file · download' });
    const download = peers.operator.waitForEvent('download');
    await edit.click();
    expect((await readFile((await (await download).path())!)).equals(png)).toBe(true);
  } finally { await peers.close(); }
});

test('customer sends a print-only file, operator approves and prints, completion releases local document pages', async ({ browser, request }) => {
  const peers = await openCounter(browser, false, false);
  try {
    const job = await upload(peers.customer, peers.png);
    const serial = peers.customer.locator('.collection-code');
    await expect(serial.getByText('Serial number', { exact: true })).toBeVisible();
    await expect(serial.getByText(job.code, { exact: true })).toBeVisible();
    const queueEntry = peers.operator.locator('.queue-list').getByRole('button', { name: `Serial number ${job.code}` });
    await expect(queueEntry).toBeVisible();
    await expect(peers.operator.getByRole('heading', { name: `Serial number ${job.code}`, exact: true })).toBeVisible();
    await expect(peers.operator.getByRole('button', { name: 'Approve and print', exact: true })).toBeVisible();
    await expect(peers.operator.getByRole('button', { name: 'Edit file · download' })).toBeDisabled();
    await expect(peers.operator.locator('.paper-stage img')).toBeVisible();
    const original = await request.get(`/api/print/jobs/${job.id}/original`);
    expect(original.status()).toBe(410);
    await expect(peers.operator.getByRole('button', { name: 'Approve and print', exact: true })).toBeDisabled();
    await pairPrinter(peers.operator);
    await peers.operator.screenshot({ path: 'test-results/droply-print-dashboard.png', fullPage: true });
    await peers.operator.getByRole('button', { name: 'Approve and print', exact: true }).click();
    await expect.poll(() => peers.prints.length).toBe(1);
    expect(peers.prints[0].images).toHaveLength(1);
    expect(Buffer.from(peers.prints[0].images[0].data, 'base64')).toEqual(peers.png);
    await expect(peers.operator.locator('html')).not.toHaveAttribute('data-browser-print');
    await expect(peers.customer.getByRole('heading', { name: 'Printing', exact: true })).toBeVisible();
    const nextUpload = peers.customer.getByRole('link', { name: 'Upload another file' });
    const tab = peers.customer.context().waitForEvent('page');
    await nextUpload.click();
    const replacement = await tab;
    await expect(replacement.getByRole('heading', { name: 'Upload your file' })).toBeVisible();
    await replacement.close();
    await expect(peers.customer.getByRole('heading', { name: 'Printing', exact: true })).toBeVisible();
    await peers.finishPrint();
    await expect(peers.customer.getByRole('heading', { name: 'Ready to collect', exact: true })).toBeVisible();
    await expect(peers.customer.locator('.collection-code strong')).toHaveText(job.code);
    await queueEntry.click();
    await expect(peers.operator.locator('.closed-request').getByText(`Serial number ${job.code}`, { exact: true })).toBeVisible();
    await expect(peers.operator.locator('.print-sheet')).toHaveCount(0);
    await peers.customer.getByRole('button', { name: 'Print another file' }).click();
    await expect(peers.customer.getByRole('heading', { name: 'Upload your file' })).toBeVisible();
    const next = await upload(peers.customer, peers.png);
    expect(next.id).not.toBe(job.id);
    expect(next.code).not.toBe(job.code);
    await peers.operator.locator('.queue-list').getByRole('button', { name: `Serial number ${next.code}` }).click();
    await peers.operator.getByRole('button', { name: 'Approve and print', exact: true }).click();
    await expect.poll(() => peers.prints.length).toBe(2);
    await peers.finishPrint();
    await peers.customer.getByRole('button', { name: 'Back to home' }).click();
    await expect(peers.customer.getByRole('heading', { name: 'Meet your print shop.' })).toBeVisible();
    await peers.customer.reload();
    await expect(peers.customer.getByRole('heading', { name: 'Meet your print shop.' })).toBeVisible();
    expect((await request.get(`/api/print/jobs/${job.id}/pages/1`)).status()).toBe(410);
  } finally { await peers.close(); }
});

test('only the customer can allow or revoke edit downloads; rejection clears files', async ({ browser, request }) => {
  const peers = await openCounter(browser);
  try {
    const job = await upload(peers.customer, peers.png, true);
    const edit = peers.operator.getByRole('button', { name: 'Edit file · download' });
    await expect(edit).toBeEnabled();
    const downloadEvent = peers.operator.waitForEvent('download'); await edit.click();
    const download = await downloadEvent; expect(await readFile((await download.path())!)).toEqual(peers.png);
    await peers.customer.getByRole('checkbox').uncheck();
    await expect(edit).toBeDisabled();
    expect((await request.get(`/api/print/jobs/${job.id}/original`)).status()).toBe(410);
    await peers.customer.reload();
    await expect(peers.customer.getByRole('heading', { name: 'Waiting for approval' })).toBeVisible();
    await expect(peers.customer.getByRole('checkbox')).not.toBeChecked();
    await peers.operator.getByRole('button', { name: 'Reject request' }).click();
    await expect(peers.customer.getByRole('heading', { name: 'Rejected', exact: true })).toBeVisible();
    await peers.customer.getByRole('button', { name: 'Print another file' }).click();
    const next = await upload(peers.customer, peers.png);
    await peers.customer.getByRole('button', { name: 'Cancel request' }).click();
    await expect(peers.customer.getByRole('heading', { name: 'Cancelled', exact: true })).toBeVisible();
    expect((await request.get(`/api/print/jobs/${next.id}/pages/1`)).status()).toBe(410);
  } finally { await peers.close(); }
});

test('settings enforce ranges and quantities, compute prices and duplicate copies for printing', async ({ browser }) => {
  const peers = await openCounter(browser);
  try {
    await peers.customer.getByLabel('Choose print file').setInputFiles({ name: 'Assignment.png', mimeType: 'image/png', buffer: peers.png });
    await peers.customer.getByRole('button', { name: 'Continue', exact: true }).click();
    await expect(peers.customer.getByText('1 page detected')).toBeVisible();
    await peers.customer.getByRole('button', { name: 'Colour', exact: true }).click();
    await peers.customer.getByRole('button', { name: 'Double sided' }).click();
    await peers.customer.getByLabel('Copies', { exact: true }).fill('3');
    await peers.customer.getByLabel('Page range').fill('2');
    await expect(peers.customer.getByRole('button', { name: 'Send to shop' })).toBeDisabled();
    await peers.customer.getByLabel('Page range').fill('1');
    await expect(peers.customer.locator('.cost-row>strong')).toHaveText('৳30');
    await peers.customer.getByRole('button', { name: 'Send to shop' }).click();
    await expect(peers.operator.getByRole('button', { name: 'Approve and print' })).toBeVisible();
    await peers.operator.getByRole('button', { name: 'Approve and print' }).click();
    await expect.poll(() => peers.prints.length).toBe(1);
    const { html, sides, colour, images } = peers.prints[0];
    expect(html.match(/class="print-sheet/g)).toHaveLength(5);
    expect(html.match(/print-blank/g)).toHaveLength(2);
    expect(images).toHaveLength(1);
    expect(sides).toBe('double');
    expect(colour).toBe('colour');
    await peers.finishPrint();
  } finally { await peers.close(); }
});

test('mobile header fits the customer and operator controls without showing the dashboard on the public page', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto('/');
  const header = page.locator('header');
  const owners = header.getByRole('button', { name: 'For shop owners' });
  const shopTab = header.getByRole('tab', { name: 'Shop dashboard', exact: true });
  const language = header.getByRole('combobox', { name: 'Language' });
  await expect(shopTab).toHaveCount(0);
  await expect(owners).toBeInViewport({ ratio: 1 });
  await expect(language).toBeInViewport({ ratio: 1 });
  await owners.click();
  await expect(shopTab).toHaveAttribute('aria-selected', 'true');
  await register(page);
  await language.selectOption('bn');
  const logOut = header.getByRole('button', { name: 'লগ আউট', exact: true });
  await expect(logOut).toBeInViewport({ ratio: 1 });
  expect(await header.evaluate(element => {
    const bottom = element.getBoundingClientRect().bottom;
    return [...element.querySelectorAll('select,button')].every(control => control.getBoundingClientRect().bottom < bottom);
  })).toBe(true);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
});

test('mobile screens fit, scanning has code fallback and the shop QR points to its customer flow', async ({ browser }) => {
  const peers = await openCounter(browser);
  try {
    const qr = await peers.operator.locator('.qr-code svg').evaluate(svg => {
      const copy = svg.cloneNode(true) as SVGSVGElement;
      const size = copy.viewBox.baseVal.width * 8;
      copy.setAttribute('width', String(size));
      copy.setAttribute('height', String(size));
      return new XMLSerializer().serializeToString(copy);
    });
    const { data, info } = await sharp(Buffer.from(qr)).flatten({ background: '#ffffff' })
      .toColourspace('b-w').raw().toBuffer({ resolveWithObject: true });
    const bitmap = new BinaryBitmap(new HybridBinarizer(new RGBLuminanceSource(new Uint8ClampedArray(data), info.width, info.height)));
    const reader = new MultiFormatReader(); reader.setHints(new Map([[DecodeHintType.POSSIBLE_FORMATS, [BarcodeFormat.QR_CODE]]]));
    expect(reader.decodeWithState(bitmap).getText()).toBe(`${new URL(peers.operator.url()).origin}/#shop=${peers.code}`);
    await peers.customer.setViewportSize({ width: 390, height: 844 });
    expect(await peers.customer.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await peers.customer.screenshot({ path: 'test-results/droply-print-customer-mobile.png', fullPage: true });
    await peers.customer.getByRole('button', { name: 'Change shop' }).click();
    await expect(peers.customer.getByText('Transfer method', { exact: true })).toHaveCount(0);
    await peers.customer.getByRole('button', { name: 'Scan shop QR' }).click();
    await expect(peers.customer.getByRole('dialog')).toBeVisible();
    await peers.customer.setViewportSize({ width: 568, height: 320 });
    await peers.customer.getByRole('button', { name: 'Enter a code instead' }).click();
    await expect(peers.customer.getByLabel('Shop code')).toBeFocused();
    await peers.customer.setViewportSize({ width: 390, height: 844 });
    await peers.customer.getByLabel('Shop code').fill('AAAAAAAAAA');
    await peers.customer.getByRole('button', { name: 'Connect to shop' }).click();
    await expect(peers.customer.locator('.alert')).toContainText('Shop code unavailable');
    await peers.customer.getByLabel('Shop code').fill(peers.code);
    await peers.customer.getByRole('button', { name: 'Connect to shop' }).click();
    await expect(peers.customer.getByRole('heading', { name: 'Upload your file' })).toBeVisible();
    await expect(peers.customer.getByText('Transfer method', { exact: true })).toHaveCount(0);
    await peers.operator.setViewportSize({ width: 390, height: 844 });
    expect(await peers.operator.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await peers.operator.screenshot({ path: 'test-results/droply-print-shop-mobile.png', fullPage: true });
  } finally { await peers.close(); }
});

test('oversized selections and drops are rejected before any request; valid files recover', async ({ browser }) => {
  const peers = await openCounter(browser);
  try {
    const posts: string[] = [];
    peers.customer.on('request', request => { if (request.method() === 'POST' && request.url().includes('/api/print/')) posts.push(request.url()); });
    await peers.customer.getByLabel('Choose print file').setInputFiles({ name: 'too-large.pdf', mimeType: 'application/pdf', buffer: Buffer.alloc(20 * 1024 * 1024 + 1) });
    await expect(peers.customer.locator('.alert[role=alert]')).toContainText('Maximum file size is 20 MB');
    await expect(peers.customer.getByRole('button', { name: 'Continue', exact: true })).toBeDisabled();
    expect(posts).toEqual([]);
    await peers.customer.getByLabel('Choose print file').setInputFiles({ name: 'valid.png', mimeType: 'image/png', buffer: peers.png });
    await expect(peers.customer.locator('.alert[role=alert]')).toHaveCount(0);
    await expect(peers.customer.getByRole('button', { name: 'Continue', exact: true })).toBeEnabled();
    await peers.customer.locator('.upload-zone').evaluate(element => {
      const data = new DataTransfer(); data.items.add(new File([new Uint8Array(20 * 1024 * 1024 + 1)], 'large.pdf', { type: 'application/pdf' }));
      element.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data }));
    });
    await expect(peers.customer.locator('.alert[role=alert]')).toContainText('Maximum file size is 20 MB');
    await expect(peers.customer.getByRole('button', { name: 'Continue', exact: true })).toBeEnabled();
    await expect(peers.customer.getByRole('button', { name: 'Remove valid.png' })).toBeVisible();
    expect(posts).toEqual([]);
    await peers.customer.getByRole('button', { name: 'Remove valid.png' }).click();
    await upload(peers.customer, peers.png);
    await expect(peers.operator.locator('.paper-stage img')).toBeVisible();
  } finally { await peers.close(); }
});

function pdfFixture(extraBytes = 0, paint = false) {
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R 5 0 R] /Count 2 >>'];
  for (let i = 0; i < 2; i++) {
    const marks = paint ? `${i ? '0 0 1' : '0 1 0'} rg 0 0 200 300 re f` : '';
    const content = marks + ' '.repeat(i === 1 ? extraBytes : 0);
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 300] /Resources << >> /Contents ${i * 2 + 4} 0 R >>`, `<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
  }
  let pdf = '%PDF-1.4\n'; const offsets = [0];
  for (const [i, object] of objects.entries()) { offsets.push(Buffer.byteLength(pdf)); pdf += `${i + 1} 0 obj\n${object}\nendobj\n`; }
  const xref = Buffer.byteLength(pdf); pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets.slice(1)) pdf += `${String(offset).padStart(10, '0')} 00000 n \n`;
  return Buffer.from(`${pdf}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
}

for (const format of ['pdf', 'docx']) test(`${format} page counts and previews run locally; HTTP requests contain metadata only`, async ({ browser }) => {
  const peers = await openCounter(browser);
  try {
    let content: Buffer;
    if (format === 'docx') {
      const zip = new JSZip();
      zip.file('[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
      zip.file('_rels/.rels', '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
      zip.file('word/document.xml', '<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Private document text</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/></w:sectPr></w:body></w:document>');
      content = await zip.generateAsync({ type: 'nodebuffer' });
    } else {
      content = pdfFixture(Math.floor(8.7 * 1024 * 1024));
      await peers.customer.setViewportSize({ width: 390, height: 844 });
    }
    const bodies: string[] = [], fileRequests: string[] = [];
    for (const page of [peers.customer, peers.operator]) page.on('request', request => {
      if (request.method() === 'POST' && request.url().includes('/api/print/')) bodies.push(request.postData() || '');
      if (/\/api\/print\/jobs\/[^/]+\/(pages|original)/.test(request.url())) fileRequests.push(request.url());
    });
    await peers.customer.getByLabel('Choose print file').setInputFiles({ name: `private.${format}`, mimeType: format === 'pdf' ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', buffer: content });
    await peers.customer.getByRole('button', { name: 'Continue', exact: true }).click();
    await expect(peers.customer.getByText(format === 'pdf' ? '2 pages detected' : '1 page detected')).toBeVisible({ timeout: 25_000 });
    await peers.customer.getByRole('button', { name: 'Send to shop', exact: true }).click();
    if (format === 'pdf') await expect(peers.operator.locator('.paper-stage img')).toBeVisible();
    else await expect(peers.operator.locator('.local-word-page')).toContainText('Private document text');
    expect(fileRequests).toEqual([]);
    for (const body of bodies) { expect(body.length).toBeLessThan(4096); expect(() => JSON.parse(body)).not.toThrow(); expect(body).not.toContain('Private document text'); expect(body).not.toContain('%PDF'); }
    await peers.operator.getByRole('button', { name: 'Approve and print', exact: true }).click();
    await expect.poll(() => peers.prints.length).toBe(1);
    expect(peers.prints[0].html.match(/class="print-sheet/g)).toHaveLength(format === 'pdf' ? 2 : 1);
    if (format === 'docx') expect(peers.prints[0].html).toContain('Private document text');
    await peers.finishPrint();
  } finally { await peers.close(); }
});

test('PDF settings open while the shop PDF worker is stalled and a retry confirms the page count', async ({ browser }) => {
  const peers = await openCounter(browser);
  try {
    const workerUrl = '**/pdfjs/*/pdf.worker.min.mjs';
    let customerWorkerRequests = 0;
    await peers.customer.route(workerUrl, route => {
      customerWorkerRequests++;
      return route.abort();
    });
    await peers.operator.route(workerUrl, route => route.fulfill({
      contentType: 'text/javascript',
      headers: { 'cache-control': 'no-store' },
      body: 'self.onmessage = () => {};',
    }));
    await peers.operator.clock.install();
    await peers.customer.getByLabel('Choose print file').setInputFiles({ name: 'retry.pdf', mimeType: 'application/pdf', buffer: pdfFixture() });
    const workerRequest = peers.operator.waitForResponse(response => response.url().endsWith('/pdf.worker.min.mjs'));
    await peers.customer.getByRole('button', { name: 'Continue', exact: true }).click();
    await expect(peers.customer.getByRole('heading', { name: 'Make it your print.' })).toBeVisible();
    await expect(peers.customer.getByText('Waiting for the shop to count pages')).toBeVisible();
    await expect(peers.customer.getByRole('button', { name: 'Send to shop' })).toBeDisabled();
    await peers.customer.getByLabel('Copies').fill('3');
    await workerRequest;
    await peers.operator.clock.fastForward(26_000);
    await expect(peers.customer.locator('.alert[role=alert]')).toContainText('Checking this file took too long');
    await peers.operator.unroute(workerUrl);
    await peers.customer.getByRole('button', { name: 'Retry device connection' }).click();
    await expect(peers.customer.getByText('2 pages detected')).toBeVisible();
    await expect(peers.customer.locator('.cost-row>strong')).toHaveText('৳12');
    await expect(peers.customer.getByRole('button', { name: 'Send to shop' })).toBeEnabled();
    expect(customerWorkerRequests).toBe(0);
  } finally { await peers.close(); }
});

test('retrying after a delayed print settings response reuses the original draft', async ({ browser }) => {
  const peers = await openCounter(browser);
  const jobsUrl = '**/api/print/shops/*/jobs';
  let unblock = () => {};
  try {
    let recordDraft!: (id: string) => void;
    const firstDraft = new Promise<string>(resolve => { recordDraft = resolve; });
    const holdResponse = new Promise<void>(resolve => { unblock = resolve; });
    await peers.customer.route(jobsUrl, async route => {
      const response = await route.fetch();
      const draft = await response.json();
      recordDraft(draft.id);
      await holdResponse;
      await route.fulfill({ response }).catch(() => {});
    }, { times: 1 });
    await peers.customer.clock.install();
    await peers.customer.getByLabel('Choose print file').setInputFiles({ name: 'retry.png', mimeType: 'image/png', buffer: peers.png });
    await peers.customer.getByRole('button', { name: 'Continue', exact: true }).click();
    await expect(peers.customer.getByRole('button', { name: /Opening print settings/ })).toBeDisabled();
    const draftId = await firstDraft;
    await peers.customer.clock.fastForward(11_000);
    await expect(peers.customer.locator('.alert[role=alert]')).toContainText('The print server took too long to respond');
    unblock();
    await peers.customer.getByRole('button', { name: 'Continue', exact: true }).click();
    await expect(peers.customer.getByRole('heading', { name: 'Make it your print.' })).toBeVisible();
    const drafts = await peers.operator.request.get(`/api/print/shops/${peers.code}/jobs`);
    expect((await drafts.json()).map((draft: { id: string }) => draft.id)).toEqual([draftId]);
  } finally {
    unblock();
    await peers.close();
  }
});

test('shop refresh transfers the file again from the customer without server storage', async ({ browser }) => {
  const peers = await openCounter(browser);
  try {
    await upload(peers.customer, peers.png);
    await expect(peers.operator.locator('.paper-stage img')).toBeVisible();
    await peers.operator.reload();
    await expect(peers.operator.locator('.paper-stage img')).toBeVisible({ timeout: 25_000 });
    await expect(peers.operator.getByRole('button', { name: 'Approve and print', exact: true })).toBeEnabled();
    await expect(peers.customer.getByRole('heading', { name: 'Waiting for approval' })).toBeVisible();
  } finally { await peers.close(); }
});

test('proxy HTML errors show a useful message instead of a JSON parser error', async ({ browser }) => {
  const peers = await openCounter(browser);
  try {
    await peers.customer.route('**/api/print/shops/*/jobs', route => route.fulfill({ status: 413, contentType: 'text/html', body: '<h1>Request Entity Too Large</h1>' }));
    await peers.customer.getByLabel('Choose print file').setInputFiles({ name: 'small.png', mimeType: 'image/png', buffer: peers.png });
    await peers.customer.getByRole('button', { name: 'Continue', exact: true }).click();
    await expect(peers.customer.locator('.alert[role=alert]')).toContainText('server limit');
    await expect(peers.customer.locator('.alert[role=alert]')).not.toContainText('expected pattern');
  } finally { await peers.close(); }
});

test('HTTPS requirement is explained before a document request is created', async ({ browser }) => {
  const peers = await openCounter(browser);
  try {
    await peers.customer.evaluate(() => Object.defineProperty(window, 'isSecureContext', { value: false, configurable: true }));
    const posts: string[] = [];
    peers.customer.on('request', request => { if (request.method() === 'POST' && request.url().includes('/api/print/')) posts.push(request.url()); });
    await peers.customer.getByLabel('Choose print file').setInputFiles({ name: 'small.png', mimeType: 'image/png', buffer: peers.png });
    await peers.customer.getByRole('button', { name: 'Continue', exact: true }).click();
    await expect(peers.customer.locator('.alert[role=alert]')).toContainText('requires HTTPS');
    expect(posts).toEqual([]);
  } finally { await peers.close(); }
});

test('customer can reselect the document after both tabs refresh', async ({ browser }) => {
  const peers = await openCounter(browser);
  try {
    await upload(peers.customer, peers.png);
    await expect(peers.operator.locator('.paper-stage img')).toBeVisible();
    await peers.customer.reload();
    await peers.operator.reload();
    await expect(peers.customer.getByLabel('Choose print file')).toBeVisible({ timeout: 15_000 });
    await peers.customer.getByLabel('Choose print file').setInputFiles({ name: 'Assignment.png', mimeType: 'image/png', buffer: peers.png });
    await peers.customer.getByRole('button', { name: 'Retry transfer', exact: true }).click();
    await expect(peers.operator.locator('.paper-stage img')).toBeVisible({ timeout: 25_000 });
    await expect(peers.operator.getByRole('button', { name: 'Approve and print', exact: true })).toBeEnabled();
  } finally { await peers.close(); }
});

test('two customers transfer separate documents to the same shop', async ({ browser }) => {
  const peers = await openCounter(browser), secondContext = await browser.newContext();
  try {
    const second = await secondContext.newPage(); await second.goto(`/#shop=${peers.code}`);
    await expect(second.getByRole('heading', { name: 'Upload your file' })).toBeVisible();
    const secondPng = await sharp({ create: { width: 40, height: 60, channels: 3, background: '#ff0000' } }).png().toBuffer();
    const [firstJob, secondJob] = await Promise.all([upload(peers.customer, peers.png, true), upload(second, secondPng, true)]);
    for (const [job, expected] of [[firstJob, peers.png], [secondJob, secondPng]] as const) {
      await peers.operator.locator('.queue-item').filter({ hasText: job.code }).click();
      await expect(peers.operator.locator('.detail-title h2')).toHaveText(`Serial number ${job.code}`);
      const downloadEvent = peers.operator.waitForEvent('download');
      await peers.operator.getByRole('button', { name: 'Edit file · download' }).click();
      expect(await readFile((await (await downloadEvent).path())!)).toEqual(expected);
    }
  } finally { await secondContext.close(); await peers.close(); }
});


test('background printing works with a frozen shop tab and a closed counter keeps its QR', async ({ browser }) => {
  const peers = await openCounter(browser, false, false);
  try {
    await connectWindows(peers.operator);
    await peers.operator.getByRole('button', { name: 'Enable automatic printing' }).click();
    await expect(peers.operator.getByRole('button', { name: 'Turn off automatic printing' })).toBeVisible();
    const devTools = await peers.operatorContext.newCDPSession(peers.operator);
    await devTools.send('Page.setWebLifecycleState', { state: 'frozen' });
    await peers.customer.getByLabel('Choose print file').setInputFiles({ name: 'auto.png', mimeType: 'image/png', buffer: peers.png });
    await peers.customer.getByRole('button', { name: 'Continue', exact: true }).click();
    await peers.customer.getByRole('button', { name: 'Double sided', exact: true }).click();
    await peers.customer.getByRole('button', { name: 'Send to shop', exact: true }).click();
    await expect.poll(() => peers.prints.length).toBe(1);
    expect(peers.prints[0].sides).toBe('double');
    await expect(peers.customer.getByRole('heading', { name: 'Printing', exact: true })).toBeVisible();
    await peers.finishPrint();
    await expect(peers.customer.getByRole('heading', { name: 'Ready to collect' })).toBeVisible();
    await expect.poll(() => peers.prints.length).toBe(1);
    await devTools.send('Page.setWebLifecycleState', { state: 'active' });
    await peers.operator.getByRole('button', { name: 'Close counter' }).click();
    await peers.operator.reload();
    await expect(peers.operator.locator('.shop-code')).toHaveText(peers.code);
    await expect(peers.operator.getByRole('button', { name: 'Turn off automatic printing' })).toHaveCount(0);
    await peers.operator.getByRole('button', { name: 'Open counter' }).click();
    await expect(peers.operator.locator('.shop-code')).toHaveText(peers.code);
  } finally { await peers.close(); }
});

test('office invitation grants print access and the admin controls approval', async ({ browser }) => {
  const peers = await openCounter(browser, true);
  try {
    await expect(peers.customer.getByRole('button', { name: 'Log in to print at this office' })).toBeVisible();
    await peers.operator.getByRole('button', { name: 'Counter settings' }).click();
    await peers.operator.getByRole('button', { name: 'Create invitation link' }).click();
    const invite = peers.operator.getByLabel('Invitation link');
    await expect(invite).toHaveValue(/#invite=/);
    await peers.customer.goto(await invite.inputValue());
    await expect(peers.customer.getByRole('heading', { name: 'Log in to Scaprin' })).toBeVisible();
    await expect(peers.customer.getByRole('button', { name: 'Printer setup', exact: true })).toHaveCount(0);
    await register(peers.customer, `employee-${randomBytes(7).toString('hex')}@example.com`);
    await expect(peers.customer.locator('#printer-setup')).toHaveCount(0);
    await peers.customer.getByRole('button', { name: 'Accept office invitation' }).click();
    await upload(peers.customer, peers.png);
    await peers.operator.getByRole('button', { name: 'Print queue', exact: true }).click();
    await peers.operator.getByRole('button', { name: 'Approve and print', exact: true }).click();
    await expect.poll(() => peers.prints.length).toBe(1);
    await peers.finishPrint();
    await expect(peers.customer.getByRole('heading', { name: 'Ready to collect' })).toBeVisible();
  } finally { await peers.close(); }
});


test('printer setup is only available to signed-in shop operators', async ({ page }) => {
  await page.goto('/');
  const guide = page.getByRole('dialog', { name: 'Printer setup' });
  const setup = page.getByRole('button', { name: 'Printer setup', exact: true });
  await expect(setup).toHaveCount(0);
  await page.getByRole('button', { name: 'For shop owners', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Log in to Scaprin' })).toBeVisible();
  await expect(setup).toHaveCount(0);
  await page.getByRole('button', { name: 'Register', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Create your account' })).toBeVisible();
  await expect(setup).toHaveCount(0);
  await expect(guide).toHaveCount(0);
  await register(page);
  await expect(guide).toHaveCount(0);
  await setup.click();
  await expect(guide.getByRole('link', { name: 'Download Scaprin Print for Windows' }))
    .toHaveAttribute('href', '/downloads/scaprin-print-setup-x64.exe');
  await page.keyboard.press('Escape');
  await expect(guide).toHaveCount(0);
  await setup.click();
  await expect(guide).toBeVisible();
  await guide.getByRole('button', { name: 'Close printer setup' }).click();
  await expect(guide).toHaveCount(0);
  await page.getByRole('button', { name: 'Log out', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Log in to Scaprin' })).toBeVisible();
  await expect(setup).toHaveCount(0);
});


test('Bangla customers can use Bengali page numbers and operators see localized print requests', async ({ browser }) => {
  const peers = await openCounter(browser);
  try {
    await peers.customer.getByRole('combobox', { name: 'Language', exact: true }).selectOption('bn');
    await peers.customer.getByLabel('প্রিন্টের ফাইল বেছে নিন').setInputFiles({ name: 'Assignment.png', mimeType: 'image/png', buffer: peers.png });
    await peers.customer.getByRole('button', { name: 'এগিয়ে যান', exact: true }).click();
    await expect(peers.customer.getByText('১টি পৃষ্ঠা পাওয়া গেছে')).toBeVisible({ timeout: 20_000 });
    await expect(peers.customer.getByText('সিরিয়াল নম্বর A-1', { exact: true })).toBeVisible();
    await expect(peers.customer.getByLabel('পৃষ্ঠা পরিসর', { exact: true })).toHaveValue('সব');
    await peers.customer.getByLabel('পৃষ্ঠা পরিসর', { exact: true }).fill('১');
    await peers.customer.getByRole('button', { name: 'দোকানে পাঠান', exact: true }).click();
    await expect(peers.customer.getByRole('heading', { name: 'অনুমোদনের অপেক্ষায়' })).toBeVisible();
    await peers.operator.getByRole('combobox', { name: 'Language', exact: true }).selectOption('bn');
    await expect(peers.operator.getByRole('heading', { name: 'প্রিন্টের অনুরোধ' })).toBeVisible();
    await expect(peers.operator.getByRole('heading', { name: 'সিরিয়াল নম্বর A-1', exact: true })).toBeVisible();
    await peers.operator.getByRole('button', { name: 'অনুমোদন করে প্রিন্ট করুন', exact: true }).click();
    await expect.poll(() => peers.prints.length).toBe(1);
    await expect(peers.operator.getByText(/অনুরোধটি Test physical printer-এর তালিকায় গেছে/)).toBeVisible();
  } finally { await peers.close(); }
});


test('back returns to upload and a pending request can be replaced', async ({ browser }) => {
  const peers = await openCounter(browser);
  try {
    await peers.customer.getByLabel('Choose print file').setInputFiles({ name: 'first.png', mimeType: 'image/png', buffer: peers.png });
    await peers.customer.getByRole('button', { name: 'Continue', exact: true }).click();
    await peers.customer.getByRole('button', { name: 'Back to upload', exact: true }).click();
    await expect(peers.customer.getByRole('heading', { name: 'Upload your file' })).toBeVisible();
    await expect(peers.customer.getByText('first.png', { exact: true })).toBeVisible();
    await peers.customer.getByRole('button', { name: 'Remove first.png', exact: true }).click();
    const first = await upload(peers.customer, peers.png);
    await peers.customer.getByRole('button', { name: 'Change file', exact: true }).click();
    await expect(peers.customer.getByRole('heading', { name: 'Upload your file' })).toBeVisible();
    const second = await upload(peers.customer, peers.png);
    expect(second.id).not.toBe(first.id);
    await expect(peers.operator.getByRole('button', { name: 'Approve and print' })).toBeEnabled();
  } finally { await peers.close(); }
});

test('shop owners can review and update their profile and filter completed print income', async ({ browser }) => {
  const peers = await openCounter(browser);
  try {
    await peers.operator.getByRole('button', { name: 'Shop profile', exact: true }).click();
    const profile = peers.operator.locator('.profile-summary');
    await expect(profile.getByText(peers.code, { exact: true })).toBeVisible();
    await expect(profile.getByText('Shop Operator', { exact: true })).toBeVisible();
    await expect(profile.getByRole('heading', { name: 'Contact details' })).toBeVisible();
    await expect(profile.getByRole('heading', { name: 'Print defaults' })).toBeVisible();
    await peers.operator.setViewportSize({ width: 320, height: 640 });
    await expect.poll(() => peers.operator.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
    await peers.operator.setViewportSize({ width: 1280, height: 720 });
    await profile.getByRole('button', { name: 'Edit profile' }).click();
    await peers.operator.getByLabel('Operator name').fill('Updated Operator');
    await peers.operator.getByLabel('B&W / page (৳)', { exact: true }).fill('4.50');
    await peers.operator.getByRole('button', { name: 'Save profile' }).click();
    await expect(profile.getByText('Updated Operator', { exact: true })).toBeVisible();
    await expect(profile.getByText(peers.code, { exact: true })).toBeVisible();
    await peers.operator.reload();
    await peers.operator.getByRole('button', { name: 'Shop profile', exact: true }).click();
    await expect(profile.getByText('Updated Operator', { exact: true })).toBeVisible();

    await peers.operator.getByRole('button', { name: 'Print queue', exact: true }).click();
    await peers.customer.reload();
    const job = await upload(peers.customer, peers.png);
    await peers.operator.getByRole('button', { name: 'Approve and print', exact: true }).click();
    await expect.poll(() => peers.prints.length).toBe(1);
    await peers.finishPrint();

    await peers.operator.setViewportSize({ width: 320, height: 640 });
    await peers.operator.getByRole('button', { name: 'Print reports', exact: true }).click();
    const report = peers.operator.getByRole('region', { name: 'Print reports', exact: true });
    await expect(report.getByRole('row', { name: new RegExp(job.code) })).toContainText('৳4.5');
    await expect.poll(() => peers.operator.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
    await expect(report.locator('.report-totals dd')).toHaveText(['1', '1', '৳4.5']);
    for (const period of ['week', 'year']) {
      await report.getByLabel('Period').selectOption(period);
      await expect(report.getByRole('row', { name: new RegExp(job.code) })).toBeVisible();
    }
    await report.getByLabel('Period').selectOption('custom');
    await report.getByLabel('Start date').fill('2000-01-01');
    await report.getByLabel('End date').fill('2000-01-02');
    await report.getByRole('button', { name: 'Apply dates' }).click();
    await expect(report.getByText('No completed prints in this period.')).toBeVisible();
    await expect(report.locator('.report-totals dd')).toHaveText(['0', '0', '৳0']);
  } finally { await peers.close(); }
});

test('nearby shops expose their QR and the customer can submit multiple A3 files without signing in', async ({ browser }) => {
  const peers = await openCounter(browser, false, false);
  try {
    await connectWindows(peers.operator);
    await expect(peers.operator.getByText('Available paper sizes · A4, A3')).toBeVisible();
    const download = peers.operator.waitForEvent('download');
    await peers.operator.getByRole('button', { name: 'Download shop QR' }).click();
    const artwork = await readFile((await (await download).path())!, 'utf8');
    for (const content of ['Campus Print Corner', 'Scan to print', 'https://scaprin.com', 'data:image/png;base64,']) expect(artwork).toContain(content);

    await peers.customer.context().grantPermissions(['geolocation']);
    await peers.customer.context().setGeolocation({ latitude: 23.76, longitude: 90.40 });
    await peers.customer.getByRole('button', { name: 'Change shop' }).click();
    await peers.customer.getByRole('button', { name: 'Use my location' }).click();
    const shop = peers.customer.locator('.nearby-list li').filter({ hasText: 'Campus Print Corner' }).filter({ hasText: '1.11 km away' }).first();
    await shop.getByRole('button', { name: 'Show QR' }).click();
    await expect(shop.locator('svg')).toBeVisible();
    await peers.customer.goto(`/#shop=${peers.code}`);
    await expect(peers.customer.getByRole('tab', { name: 'Shop dashboard' })).toHaveCount(0);
    await expect(peers.customer.getByText('৳2 / printed page')).toBeVisible();
    await peers.customer.getByLabel('Paper size').selectOption('Legal');
    await expect(peers.customer.getByText('This size printer is not available.')).toBeVisible();
    await peers.customer.getByLabel('Paper size').selectOption('A3');
    await peers.customer.getByLabel('Choose print file').setInputFiles(['Front.png', 'Back.png'].map(name => ({ name, mimeType: 'image/png', buffer: peers.png })));
    await expect(peers.customer.getByRole('button', { name: 'Print separately' })).toHaveAttribute('aria-pressed', 'true');
    await peers.customer.getByRole('button', { name: 'Continue', exact: true }).click();
    await peers.customer.getByRole('button', { name: 'Send files to shop' }).click();
    await expect(peers.customer.getByRole('heading', { name: 'Track your files' })).toBeVisible();
    await expect(peers.customer.locator('.batch-list li')).toHaveCount(2);
    await peers.operator.getByRole('button', { name: 'Approve and print', exact: true }).click();
    await expect.poll(() => peers.prints.length).toBe(1);
    expect(peers.prints[0].paper).toBe('A3');
  } finally { await peers.close(); }
});

test('customer fits every page of multiple files on one physical sheet per copy', async ({ browser }) => {
  const peers = await openCounter(browser, false, false);
  try {
    await connectWindows(peers.operator);
    await expect(peers.operator.getByText('Available paper sizes · A4, A3')).toBeVisible();
    await peers.customer.setViewportSize({ width: 390, height: 844 });
    await peers.customer.getByLabel('Paper size').selectOption('A3');
    const red = await sharp({ create: { width: 200, height: 300, channels: 3, background: '#ff0000' } }).png().toBuffer();
    const upload = peers.customer.getByLabel('Choose print file');
    await upload.setInputFiles({ name: 'Cover.png', mimeType: 'image/png', buffer: red });
    await upload.setInputFiles({ name: 'Pages.pdf', mimeType: 'application/pdf', buffer: pdfFixture(0, true) });
    await expect(peers.customer.locator('.upload-list li')).toHaveCount(2);
    await peers.customer.getByRole('button', { name: 'Together on one sheet' }).click();
    await peers.customer.getByRole('button', { name: 'Continue', exact: true }).click();
    await expect(peers.customer.getByText('Files received by the shop.')).toBeVisible();
    await peers.customer.getByRole('button', { name: 'Colour', exact: true }).click();
    await peers.customer.getByLabel('Copies', { exact: true }).fill('2');
    await expect(peers.customer.locator('.cost-row strong')).toHaveText('৳20');
    await peers.customer.getByRole('button', { name: 'Send to shop', exact: true }).click();
    await expect(peers.customer.getByRole('heading', { name: 'Waiting for approval' })).toBeVisible();
    await expect(peers.operator.locator('.queue-item')).toHaveCount(1);
    await expect(peers.operator.getByText('Together on one sheet')).toBeVisible();
    await peers.operator.getByRole('button', { name: 'Approve and print', exact: true }).click();
    await expect.poll(() => peers.prints.length).toBe(1);
    const [print] = peers.prints;
    expect(print).toMatchObject({ paper: 'A3', sides: 'single', colour: 'colour', sheetCount: 2 });
    expect(print.images).toHaveLength(1);
    expect(print.html.match(/class="print-sheet"/g)).toHaveLength(2);
    const { data, info } = await sharp(Buffer.from(print.images[0].data, 'base64')).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    const pixel = (x: number, y: number) => {
      const offset = (Math.floor(y * info.height) * info.width + Math.floor(x * info.width)) * info.channels;
      return [...data.subarray(offset, offset + 3)];
    };
    expect(pixel(.25, .25)).toEqual([255, 0, 0]);
    expect(pixel(.75, .25)).toEqual([0, 255, 0]);
    expect(pixel(.25, .75)).toEqual([0, 0, 255]);
    await peers.finishPrint();
    await expect(peers.customer.getByRole('heading', { name: 'Ready to collect' })).toBeVisible();
  } finally { await peers.close(); }
});

test('mobile ID card crops both sides and auto-prints one colour A4 sheet', async ({ browser }) => {
  const peers = await openCounter(browser, false, false);
  try {
    await connectWindows(peers.operator);
    await peers.operator.getByRole('button', { name: 'Enable automatic printing' }).click();
    await expect(peers.operator.getByRole('button', { name: 'Turn off automatic printing' })).toBeVisible();
    await peers.customer.setViewportSize({ width: 390, height: 844 });
    await peers.customer.getByRole('button', { name: 'ID card', exact: true }).click();
    for (const [label, colour] of [['Front', '#ef2935'], ['Back', '#2659dc']] as const) {
      const buffer = await sharp({ create: { width: 860, height: 540, channels: 3, background: colour } }).png().toBuffer();
      await peers.customer.getByLabel(`${label} side`).setInputFiles({ name: label, mimeType: 'image/png', buffer });
      await peers.customer.getByRole('button', { name: `Crop ${label.toLowerCase()}` }).click();
      const editor = peers.customer.getByRole('dialog', { name: 'Crop ID card' });
      await editor.getByRole('checkbox', { name: 'Crop image' }).check();
      await editor.getByRole('slider', { name: 'Left' }).fill('10');
      await editor.getByRole('button', { name: 'Use image' }).click();
      await expect(editor).toHaveCount(0);
    }
    await peers.customer.getByRole('button', { name: 'Continue', exact: true }).click();
    await peers.customer.getByRole('button', { name: 'Colour', exact: true }).click();
    await peers.customer.getByRole('button', { name: 'Send to shop', exact: true }).click();
    await expect.poll(() => peers.prints.length).toBe(1);
    const [print] = peers.prints;
    expect(print).toMatchObject({ paper: 'A4', sides: 'single', colour: 'colour', sheetCount: 1 });
    const raster = sharp(Buffer.from(print.images[0].data, 'base64'));
    expect(await raster.metadata()).toMatchObject({ width: 1895, height: 2765 });
    const front = await raster.clone().extract({ left: 945, top: 480, width: 1, height: 1 }).raw().toBuffer();
    const back = await raster.clone().extract({ left: 945, top: 1220, width: 1, height: 1 }).raw().toBuffer();
    expect(front[0]).toBeGreaterThan(200);
    expect(back[2]).toBeGreaterThan(180);
  } finally { await peers.close(); }
});

test('mobile scan adds a filtered document to the print request', async ({ browser }) => {
  const peers = await openCounter(browser);
  try {
    await peers.customer.setViewportSize({ width: 390, height: 844 });
    const chooser = peers.customer.waitForEvent('filechooser');
    await peers.customer.getByRole('button', { name: 'Scan document' }).click();
    await (await chooser).setFiles({ name: 'Camera.png', mimeType: 'image/png', buffer: peers.png });
    const editor = peers.customer.getByRole('dialog', { name: 'Edit document scan' });
    await editor.getByLabel('Scan filter').selectOption('grayscale');
    await editor.getByRole('button', { name: 'Use image' }).click();
    await expect(peers.customer.getByText('Camera.jpg', { exact: true })).toBeVisible();
    await peers.customer.getByRole('button', { name: 'Continue', exact: true }).click();
    await peers.customer.getByRole('button', { name: 'Send to shop', exact: true }).click();
    await expect(peers.customer.getByRole('heading', { name: 'Waiting for approval' })).toBeVisible();
  } finally { await peers.close(); }
});
