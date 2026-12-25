import { test, expect, type Browser, type Page } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import sharp from 'sharp';
import JSZip from 'jszip';
import { BarcodeFormat, BinaryBitmap, DecodeHintType, HybridBinarizer, MultiFormatReader, RGBLuminanceSource } from '@zxing/library';

async function openCounter(browser: Browser) {
  const operatorContext = await browser.newContext();
  const customerContext = await browser.newContext();
  await operatorContext.addInitScript(() => { window.print = () => { document.documentElement.dataset.printOpened = 'true'; }; });
  const operator = await operatorContext.newPage(), customer = await customerContext.newPage();
  await operator.goto('/');
  await operator.getByRole('tab', { name: 'Shop dashboard' }).click();
  await operator.getByLabel('Shop name', { exact: true }).fill('Campus Print Corner');
  await operator.getByRole('button', { name: 'Open shop & create QR' }).click();
  await expect(operator.locator('.shop-code')).toBeVisible();
  const code = (await operator.locator('.shop-code').innerText()).trim();
  await customer.goto(`/#shop=${code}`);
  await expect(customer.getByRole('heading', { name: 'Upload your file' })).toBeVisible();
  const png = await sharp({ create: { width: 400, height: 550, channels: 3, background: '#ffffff' } }).composite([{ input: Buffer.from('<svg width="400" height="550"><text x="35" y="75" font-size="24" fill="#315e45">Campus assignment</text><text x="35" y="110" font-size="13">A document sent with permission.</text></svg>') }]).png().toBuffer();
  const owner = JSON.parse((await operator.evaluate(() => sessionStorage.getItem('droply-shop')))!);
  return { operator, customer, code, owner, png, close: async () => { await operator.getByRole('button', { name: 'Close counter' }).click(); await operatorContext.close(); await customerContext.close(); } };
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

test('a large print file transfers over Wi-Fi and downloads byte for byte', async ({ browser }) => {
  const peers = await openCounter(browser);
  try {
    const method = peers.customer.getByRole('group', { name: 'Transfer method' });
    await expect(method.getByRole('radio', { name: /^Internet/ })).toBeChecked();
    await expect(method.getByRole('radio', { name: /^Bluetooth/ })).toBeDisabled();
    await method.getByRole('radio', { name: /^Wi-Fi/ }).check();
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
  const peers = await openCounter(browser);
  try {
    const job = await upload(peers.customer, peers.png);
    await expect(peers.operator.getByRole('button', { name: 'Approve and print', exact: true })).toBeVisible();
    await expect(peers.operator.getByRole('button', { name: 'Edit file · download' })).toBeDisabled();
    await expect(peers.operator.locator('.paper-stage img')).toBeVisible();
    const original = await request.get(`/api/print/jobs/${job.id}/original`, { headers: { Authorization: `Bearer ${peers.owner.token}` } });
    expect(original.status()).toBe(410);
    await peers.operator.screenshot({ path: 'test-results/droply-print-dashboard.png', fullPage: true });
    const popupEvent = peers.operator.waitForEvent('popup');
    await peers.operator.getByRole('button', { name: 'Approve and print', exact: true }).click();
    const print = await popupEvent;
    await expect(print.locator('html')).toHaveAttribute('data-print-opened', 'true');
    await expect(print.locator('.print-sheet')).toHaveCount(1);
    await expect(peers.customer.getByRole('heading', { name: 'Printing', exact: true })).toBeVisible();
    await peers.operator.getByRole('button', { name: 'Mark printed & ready' }).click();
    await expect(peers.customer.getByRole('heading', { name: 'Ready to collect', exact: true })).toBeVisible();
    await expect(print.getByRole('heading', { name: 'Request closed · local file released' })).toBeVisible();
    await expect(print.locator('.print-sheet')).toHaveCount(0);
    expect((await request.get(`/api/print/jobs/${job.id}/pages/1`, { headers: { Authorization: `Bearer ${peers.owner.token}` } })).status()).toBe(410);
    await print.close();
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
    expect((await request.get(`/api/print/jobs/${job.id}/original`, { headers: { Authorization: `Bearer ${peers.owner.token}` } })).status()).toBe(410);
    await peers.customer.reload();
    await expect(peers.customer.getByRole('heading', { name: 'Waiting for approval' })).toBeVisible();
    await expect(peers.customer.getByRole('checkbox')).not.toBeChecked();
    await peers.operator.getByRole('button', { name: 'Reject request' }).click();
    await expect(peers.customer.getByRole('heading', { name: 'Rejected', exact: true })).toBeVisible();
    await peers.customer.getByRole('button', { name: 'Print another file' }).click();
    const next = await upload(peers.customer, peers.png);
    await peers.customer.getByRole('button', { name: 'Cancel request' }).click();
    await expect(peers.customer.getByRole('heading', { name: 'Cancelled', exact: true })).toBeVisible();
    expect((await request.get(`/api/print/jobs/${next.id}/pages/1`, { headers: { Authorization: `Bearer ${peers.owner.token}` } })).status()).toBe(410);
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
    const event = peers.operator.waitForEvent('popup'); await peers.operator.getByRole('button', { name: 'Approve and print' }).click();
    const print = await event;
    await expect(print.locator('.print-sheet')).toHaveCount(3);
    await expect(print.locator('.print-toolbar')).toContainText('double-sided');
    await peers.operator.getByRole('button', { name: 'Mark printed & ready' }).click(); await print.close();
  } finally { await peers.close(); }
});

test('mobile screens fit, scanning has code fallback and the shop QR points to its customer flow', async ({ browser }) => {
  const peers = await openCounter(browser);
  try {
    const png = await peers.operator.locator('.qr-code').screenshot();
    const { data, info } = await sharp(png).greyscale().raw().toBuffer({ resolveWithObject: true });
    const bitmap = new BinaryBitmap(new HybridBinarizer(new RGBLuminanceSource(new Uint8ClampedArray(data), info.width, info.height)));
    const reader = new MultiFormatReader(); reader.setHints(new Map([[DecodeHintType.POSSIBLE_FORMATS, [BarcodeFormat.QR_CODE]]]));
    expect(reader.decodeWithState(bitmap).getText()).toBe(`http://127.0.0.1:3200/#shop=${peers.code}`);
    await peers.customer.setViewportSize({ width: 390, height: 844 });
    expect(await peers.customer.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await peers.customer.screenshot({ path: 'test-results/droply-print-customer-mobile.png', fullPage: true });
    await peers.customer.getByRole('button', { name: 'Change shop' }).click();
    const method = peers.customer.getByRole('group', { name: 'Transfer method' });
    await expect(method).toBeVisible();
    await expect(method.getByRole('radio', { name: /^Internet/ })).toBeChecked();
    await expect(method.getByRole('radio', { name: /^Bluetooth/ })).toBeDisabled();
    await method.getByRole('radio', { name: /^Wi-Fi/ }).check();
    await peers.customer.getByRole('button', { name: 'Scan shop QR' }).click();
    await expect(peers.customer.getByRole('dialog')).toBeVisible();
    await peers.customer.getByRole('button', { name: 'Enter a code instead' }).click();
    await peers.customer.getByLabel('Shop code').fill('AAAAAAAAAA');
    await peers.customer.getByRole('button', { name: 'Connect to shop' }).click();
    await expect(peers.customer.locator('.alert')).toContainText('expired or unavailable');
    await peers.customer.getByLabel('Shop code').fill(peers.code);
    await peers.customer.getByRole('button', { name: 'Connect to shop' }).click();
    await expect(peers.customer.getByRole('heading', { name: 'Upload your file' })).toBeVisible();
    await expect(method.getByRole('radio', { name: /^Wi-Fi/ })).toBeChecked();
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
    await expect(peers.customer.getByRole('button', { name: 'Continue', exact: true })).toBeDisabled();
    expect(posts).toEqual([]);
    await upload(peers.customer, peers.png);
    await expect(peers.operator.locator('.paper-stage img')).toBeVisible();
  } finally { await peers.close(); }
});

function pdfFixture(extraBytes = 0) {
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R 5 0 R] /Count 2 >>'];
  for (let i = 0; i < 2; i++) {
    const bytes = i === 1 ? extraBytes : 0;
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 300] /Resources << >> /Contents ${i * 2 + 4} 0 R >>`, `<< /Length ${bytes} >>\nstream\n${' '.repeat(bytes)}\nendstream`);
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
    await expect(peers.customer.getByText(format === 'pdf' ? '2 pages detected' : '1 page detected')).toBeVisible();
    await peers.customer.getByRole('button', { name: 'Send to shop', exact: true }).click();
    if (format === 'pdf') await expect(peers.operator.locator('.paper-stage img')).toBeVisible();
    else await expect(peers.operator.locator('.local-word-page')).toContainText('Private document text');
    expect(fileRequests).toEqual([]);
    for (const body of bodies) { expect(body.length).toBeLessThan(4096); expect(() => JSON.parse(body)).not.toThrow(); expect(body).not.toContain('Private document text'); expect(body).not.toContain('%PDF'); }
    const popup = peers.operator.waitForEvent('popup'); await peers.operator.getByRole('button', { name: 'Approve and print', exact: true }).click();
    const print = await popup;
    await expect(print.locator('html')).toHaveAttribute('data-print-opened', 'true');
    await expect(print.locator('.print-sheet')).toHaveCount(format === 'pdf' ? 2 : 1);
    if (format === 'docx') await expect(print.locator('.local-word-page')).toContainText('Private document text');
    await peers.operator.getByRole('button', { name: 'Mark printed & ready' }).click(); await print.close();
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
    await expect(peers.customer.getByText('Waiting for the shop to count PDF pages')).toBeVisible();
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

test('retrying after a delayed print settings response reuses the original draft', async ({ browser, request }) => {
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
    const drafts = await request.get(`/api/print/shops/${peers.code}/jobs`, { headers: { Authorization: `Bearer ${peers.owner.token}` } });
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
      await expect(peers.operator.locator('.detail-title h2')).toHaveText(job.code);
      const downloadEvent = peers.operator.waitForEvent('download');
      await peers.operator.getByRole('button', { name: 'Edit file · download' }).click();
      expect(await readFile((await (await downloadEvent).path())!)).toEqual(expected);
    }
  } finally { await secondContext.close(); await peers.close(); }
});
