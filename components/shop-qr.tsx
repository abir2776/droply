'use client';

import { useRef, useState } from 'react';
import { Download, Printer, QrCode } from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
import { brandIcon, brandName } from '../lib/brand.mjs';
import { useLanguage } from '../lib/language';

const website = 'https://scaprin.com';
const tagline = 'Scan to print';
const escapeXml = (value: string) => value.replace(/[&<>"']/g, character => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;',
})[character]!);

function downloadFile(blob: Blob, name: string) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

export function ShopQR({ code, name, link }: { code: string; name: string; link: string }) {
  const { t, errorText } = useLanguage();
  const qr = useRef<SVGSVGElement>(null);
  const [feedback, setFeedback] = useState('');
  const [busy, setBusy] = useState(false);

  async function downloadPoster() {
    if (!qr.current) return;
    setBusy(true);
    setFeedback('');
    try {
      const response = await fetch(brandIcon);
      if (!response.ok) throw new Error('Could not download the QR poster. Try again.');
      const logo = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(new Error('Could not download the QR poster. Try again.'));
        void response.blob().then(blob => reader.readAsDataURL(blob)).catch(reject);
      });
      const graphic = new XMLSerializer().serializeToString(qr.current);
      const shopName = escapeXml(name);
      const poster = `<svg xmlns="http://www.w3.org/2000/svg" width="210mm" height="297mm" viewBox="0 0 794 1123">
  <rect width="794" height="1123" fill="#f7f7f0"/>
  <rect x="36" y="36" width="722" height="1051" rx="36" fill="white" stroke="#315e45" stroke-width="3"/>
  <g fill="#23332b" text-anchor="middle" font-family="Noto Sans Bengali, Nirmala UI, Arial, sans-serif">
    <image x="350" y="95" width="94" height="94" href="${logo}"/>
    <text x="397" y="239" font-size="34" font-weight="bold">${brandName}</text>
    <text x="397" y="325" font-size="68" font-weight="bold">${tagline}</text>
    <text x="397" y="401" font-size="${name.length > 38 ? 23 : name.length > 23 ? 29 : 40}" font-weight="bold">${shopName}</text>
    <g transform="translate(189 445) scale(2.6)">${graphic}</g>
    <text x="397" y="922" font-size="34" font-weight="bold">${code}</text>
    <a href="${website}"><text x="397" y="1003" font-size="29" fill="#315e45">${website}</text></a>
  </g>
</svg>`;
      downloadFile(new Blob([poster], { type: 'image/svg+xml;charset=utf-8' }), `Scaprin-${code}-QR-poster.svg`);
    } catch (error) {
      setFeedback((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return <div className="shop-qr">
    <div className="qr-heading"><QrCode size={16} /><strong>{t(tagline)}</strong></div>
    {link && <div className="qr-code"><QRCodeSVG ref={qr} value={link} size={160} level="M" marginSize={4} title={name} /></div>}
    <strong className="shop-code">{code}</strong>
    <div className="shop-qr-actions">
      <button className="primary" type="button" disabled={!link} onClick={() => window.print()}><Printer size={16} />{t('Print QR poster')}</button>
      <button className="secondary" type="button" disabled={!link || busy} onClick={() => void downloadPoster()}><Download size={16} />{t('Download shop QR')}</button>
      <button className="text-button" type="button" disabled={!link} onClick={() => {
        navigator.clipboard.writeText(link).then(() => setFeedback('Customer link copied.')).catch(() => setFeedback('Could not copy the customer link.'));
      }}>{t('Copy customer link')}</button>
    </div>
    {feedback && <p role="status">{errorText(feedback)}</p>}
    {link && <div className="qr-poster">
      <img src={brandIcon} alt="" width={88} height={88} /><div>{brandName}</div>
      <h1>{tagline}</h1><h2>{name}</h2>
      <QRCodeSVG value={link} size={380} level="M" marginSize={4} title={name} />
      <strong>{code}</strong><a href={website}>{website}</a>
    </div>}
  </div>;
}
