'use client';

import { Download, Printer, X } from 'lucide-react';
import type { Ref } from 'react';
import { useLanguage } from '../lib/language';

export const printerDownload = '/downloads/scaprin-print-setup-x64.exe';

const steps = [
  ['Install the printer in Windows', 'Connect your printer and make sure it appears in Windows under Settings → Bluetooth & devices → Printers & scanners.'],
  ['Install Scaprin Print', 'Run Scaprin Print Setup on the computer connected to the printer. The installer downloads what it needs and opens Scaprin Print.'],
  ['Choose a physical printer and copy the key', 'In Scaprin Print, choose the connected printer, select “Use this printer,” then select “Copy connection key.”'],
  ['Connect the dashboard', 'Log in, open Shop dashboard, and create a counter if needed. Under Shop printer, paste the key and select Connect printer. Allow device access if the browser asks.'],
] as const;

export function PrinterGuide({ first, onClose, busy, sectionRef }: {
  first: boolean;
  onClose: () => void;
  busy: boolean;
  sectionRef: Ref<HTMLElement>;
}) {
  const { t } = useLanguage();

  return <section id="printer-setup" className="printer-guide" aria-labelledby="printer-guide-title" ref={sectionRef} tabIndex={-1}>
    <div className="printer-guide-heading">
      <span className="small-icon"><Printer size={22} /></span>
      <div>
        <h2 id="printer-guide-title">{t('Set up direct printing')}</h2>
        <p>{t('Connect the printer once on your Windows shop computer. You can reopen this guide any time from the top of Scaprin.')}</p>
      </div>
      <button className="icon-button" type="button" disabled={busy} onClick={onClose} aria-label={t('Close printer setup')}><X size={20} /></button>
    </div>
    <ol className="printer-guide-steps">
      {steps.map(([title, description]) => <li key={title}><strong>{t(title)}</strong><p>{t(description)}</p></li>)}
    </ol>
    <p>{t('Keep Scaprin Print running. Approve requests in the dashboard or enable Automatic printing to keep printing when the browser is minimized.')}</p>
    <p className="fine-print">{t('Customers can scan a shop QR and send files from their browser.')}</p>
    <div className="printer-guide-actions">
      <a className="primary" href={printerDownload} download><Download size={16} />{t('Download Scaprin Print for Windows')}</a>
      <span className="fine-print">{t('Windows x64')}</span>
      <button className="text-button" type="button" disabled={busy} onClick={onClose}>
        {first ? t('Continue to Scaprin') : t('Close printer setup')}
      </button>
    </div>
  </section>;
}
