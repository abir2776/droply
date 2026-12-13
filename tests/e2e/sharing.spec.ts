import { test, expect, type Page, type Browser } from '@playwright/test';
import { readFile, mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import sharp from 'sharp';
import { BinaryBitmap, HybridBinarizer, MultiFormatReader, RGBLuminanceSource } from '@zxing/library';

async function pair(browser: Browser, corrupt = false) {
  const receiverContext = await browser.newContext();
  const senderContext = await browser.newContext();
  const receiver = await receiverContext.newPage();
  const sender = await senderContext.newPage();
  if (corrupt) await sender.addInitScript(() => {
    const original = RTCDataChannel.prototype.send;
    let changed = false;
    RTCDataChannel.prototype.send = function(data: string | Blob | ArrayBuffer | ArrayBufferView<ArrayBuffer>) {
      if (!changed && data instanceof ArrayBuffer && data.byteLength) { new Uint8Array(data)[0] ^= 1; changed = true; }
      return Reflect.apply(original, this, [data]);
    };
  });
  await receiver.goto('/');
  await receiver.getByRole('button', { name: 'Create receive code' }).click();
  const code = (await receiver.getByRole('button', { name: 'Copy pairing code', exact: true }).innerText()).replace(/\s/g, '');
  await sender.goto(`/#join=${code}&mode=wifi`);
  await expect(sender.getByRole('tab', { name: 'Send files' })).toHaveAttribute('aria-selected', 'true');
  await sender.getByRole('button', { name: 'Request connection' }).click();
  await expect(receiver.getByText('wants to connect', { exact: false })).toBeVisible();
  await receiver.getByRole('button', { name: 'Allow connection' }).click();
  await expect(receiver.getByText('You’re connected.')).toBeVisible({ timeout: 45_000 });
  await expect(sender.getByText('You’re connected.')).toBeVisible({ timeout: 45_000 });
  return { receiver, sender, close: async () => { await receiverContext.close(); await senderContext.close(); } };
}
async function sendAndAccept(sender: Page, receiver: Page) {
  await sender.getByRole('button', { name: /^Send \d+ file/ }).click();
  await expect(receiver.getByText('A delivery for you.')).toBeVisible();
  await receiver.getByRole('button', { name: 'Accept files' }).click();
  await expect(receiver.getByText('All files delivered and verified')).toBeVisible({ timeout: 40_000 });
  await expect(sender.getByText('All files delivered and verified')).toBeVisible();
}

test('two browsers transfer binary, empty and text files with exact download contents', async ({ browser }) => {
  const peers = await pair(browser);
  try {
    const binary = Buffer.alloc(1024 * 1024 + 137); for (let i = 0; i < binary.length; i++) binary[i] = i % 251;
    const files = [{ name: 'project.bin', mimeType: 'application/octet-stream', buffer: binary }, { name: 'empty.txt', mimeType: 'text/plain', buffer: Buffer.alloc(0) }, { name: 'hello.txt', mimeType: 'text/plain', buffer: Buffer.from('Hello from Droply! বাংলা ✓') }];
    await peers.sender.locator('input[type=file]').first().setInputFiles(files);
    await sendAndAccept(peers.sender, peers.receiver);
    for (const f of files) {
      const downloading = peers.receiver.waitForEvent('download');
      await peers.receiver.getByRole('link', { name: `Download ${f.name}`, exact: true }).click();
      const downloaded = await downloading;
      expect(await readFile((await downloaded.path())!)).toEqual(f.buffer);
    }
    const zipped = peers.receiver.waitForEvent('download');
    await peers.receiver.getByRole('button', { name: 'Save all as ZIP' }).click();
    const zip = await JSZip.loadAsync(await readFile((await (await zipped).path())!));
    expect(await zip.file('project.bin')!.async('nodebuffer')).toEqual(binary);
    await peers.receiver.getByRole('button', { name: 'End session', exact: true }).click();
    await expect(peers.sender.locator('.alert')).toContainText(/left|closed|ended/);
    await expect(peers.sender.getByText('You’re connected.')).toHaveCount(0);
    await expect(peers.receiver.getByRole('link', { name: 'Download hello.txt' })).toBeVisible();
  } finally { await peers.close(); }
});

test('project folder paths survive the ZIP download', async ({ browser }) => {
  const fixture = await mkdtemp(path.join(tmpdir(), 'droply-folder-'));
  const project = path.join(fixture, 'my-project');
  await mkdir(path.join(project, 'src'), { recursive: true });
  await writeFile(path.join(project, 'src', 'index.ts'), 'export const answer = 42;');
  await writeFile(path.join(project, 'README.md'), '# My project');
  const peers = await pair(browser);
  try {
    await peers.sender.locator('input[webkitdirectory]').setInputFiles(project);
    await sendAndAccept(peers.sender, peers.receiver);
    const downloading = peers.receiver.waitForEvent('download');
    await peers.receiver.getByRole('button', { name: 'Save all as ZIP' }).click();
    const zip = await JSZip.loadAsync(await readFile((await (await downloading).path())!));
    expect(await zip.file('my-project/src/index.ts')!.async('string')).toBe('export const answer = 42;');
    expect(await zip.file('my-project/README.md')!.async('string')).toBe('# My project');
  } finally { await peers.close(); await rm(fixture, { recursive: true, force: true }); }
});

test('receiver can decline a file batch and accept the next one', async ({ browser }) => {
  const peers = await pair(browser);
  try {
    await peers.sender.locator('input[type=file]').first().setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('Try again') });
    await peers.sender.getByRole('button', { name: /^Send 1 file/ }).click();
    await peers.receiver.getByRole('button', { name: 'Decline', exact: true }).click();
    await expect(peers.sender.locator('.alert')).toContainText('declined');
    await sendAndAccept(peers.sender, peers.receiver);
  } finally { await peers.close(); }
});

test('mobile layout, Bluetooth explanation, mode mismatch and camera fallback', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, permissions: [] });
  const page = await context.newPage();
  const receiver = await context.newPage();
  try {
    await page.goto('/');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: 'test-results/droply-mobile.png', fullPage: true });
    await page.getByRole('radio', { name: /Bluetooth/ }).click();
    await expect(page.getByText('A quick note on Bluetooth.')).toBeVisible();
    await page.getByRole('button', { name: 'Use Wi-Fi / hotspot' }).click();
    await receiver.goto('/');
    await receiver.getByRole('button', { name: 'Create receive code' }).click();
    const code = (await receiver.getByRole('button', { name: 'Copy pairing code', exact: true }).innerText()).replace(/\s/g, '');
    await page.getByRole('tab', { name: 'Send files' }).click();
    await page.getByRole('radio', { name: /Mobile internet/ }).click();
    await page.getByLabel('Receiver’s code').fill(code);
    await page.getByRole('button', { name: 'Request connection' }).click();
    await expect(page.locator('.alert')).toContainText('same connection');
    await page.getByRole('button', { name: 'Scan a QR code' }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.getByRole('button', { name: 'Enter a code instead' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
  } finally { await context.close(); }
});

test('desktop overview and invalid pairing code', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1100 });
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Create receive code' })).toBeEnabled();
  await page.screenshot({ path: 'test-results/droply-desktop.png', fullPage: true });
  await page.getByRole('tab', { name: 'Send files' }).click();
  await page.getByLabel('Receiver’s code').fill('AAAAAAAAAA');
  await page.getByRole('button', { name: 'Request connection' }).click();
  await expect(page.locator('.alert')).toContainText('Code unavailable');
});


test('corrupted bytes fail integrity verification and never become a download', async ({ browser }) => {
  const peers = await pair(browser, true);
  try {
    await peers.sender.locator('input[type=file]').first().setInputFiles({ name: 'corrupted.bin', mimeType: 'application/octet-stream', buffer: Buffer.from([1, 2, 3, 4]) });
    await peers.sender.getByRole('button', { name: /^Send 1 file/ }).click();
    await peers.receiver.getByRole('button', { name: 'Accept files' }).click();
    await expect(peers.receiver.locator('.alert')).toContainText('integrity check failed');
    await expect(peers.receiver.getByRole('link', { name: 'Download corrupted.bin' })).toHaveCount(0);
  } finally { await peers.close(); }
});


test('the rendered QR decodes to the correct private invitation', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Create receive code' }).click();
  const code = (await page.getByRole('button', { name: 'Copy pairing code', exact: true }).innerText()).replace(/\s/g, '');
  const png = await page.locator('.qr-code').screenshot();
  const { data, info } = await sharp(png).greyscale().raw().toBuffer({ resolveWithObject: true });
  const bitmap = new BinaryBitmap(new HybridBinarizer(new RGBLuminanceSource(new Uint8ClampedArray(data), info.width, info.height)));
  expect(new MultiFormatReader().decodeWithState(bitmap).getText()).toBe(`http://127.0.0.1:3200/#join=${code}&mode=wifi`);
});
