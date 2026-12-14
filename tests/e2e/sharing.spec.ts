import { test, expect, type Browser, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import sharp from 'sharp';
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

test('customer sends a print-only file, operator approves and prints, completion deletes the original and previews', async ({ browser, request }) => {
  const peers = await openCounter(browser);
  try {
    const job = await upload(peers.customer, peers.png);
    await expect(peers.operator.getByRole('button', { name: 'Approve and print', exact: true })).toBeVisible();
    await expect(peers.operator.getByRole('button', { name: 'Edit file · download' })).toBeDisabled();
    await expect(peers.operator.locator('.paper-stage img')).toBeVisible();
    const original = await request.get(`/api/print/jobs/${job.id}/original`, { headers: { Authorization: `Bearer ${peers.owner.token}` } });
    expect(original.status()).toBe(403);
    await peers.operator.screenshot({ path: 'test-results/droply-print-dashboard.png', fullPage: true });
    const popupEvent = peers.operator.waitForEvent('popup');
    await peers.operator.getByRole('button', { name: 'Approve and print', exact: true }).click();
    const print = await popupEvent;
    await expect(print.locator('html')).toHaveAttribute('data-print-opened', 'true');
    await expect(print.locator('.print-sheet')).toHaveCount(1);
    await expect(peers.customer.getByRole('heading', { name: 'Printing', exact: true })).toBeVisible();
    await peers.operator.getByRole('button', { name: 'Mark printed & ready' }).click();
    await expect(peers.customer.getByRole('heading', { name: 'Ready to collect', exact: true })).toBeVisible();
    await expect(print.getByRole('heading', { name: 'Request closed · server file deleted' })).toBeVisible();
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
    expect((await request.get(`/api/print/jobs/${job.id}/original`, { headers: { Authorization: `Bearer ${peers.owner.token}` } })).status()).toBe(403);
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
    await peers.customer.getByRole('button', { name: 'Scan shop QR' }).click();
    await expect(peers.customer.getByRole('dialog')).toBeVisible();
    await peers.customer.getByRole('button', { name: 'Enter a code instead' }).click();
    await peers.customer.getByLabel('Shop code').fill('AAAAAAAAAA');
    await peers.customer.getByRole('button', { name: 'Connect to shop' }).click();
    await expect(peers.customer.locator('.alert')).toContainText('expired or unavailable');
    await peers.operator.setViewportSize({ width: 390, height: 844 });
    expect(await peers.operator.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await peers.operator.screenshot({ path: 'test-results/droply-print-shop-mobile.png', fullPage: true });
  } finally { await peers.close(); }
});
