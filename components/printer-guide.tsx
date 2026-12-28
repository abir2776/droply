'use client';

import { Download, Printer, X } from 'lucide-react';
import type { Ref } from 'react';
import { useLanguage } from '../lib/language';

export const printerDownload = '/downloads/scaprin-print-setup-x64.exe';

const steps = [
  ['Install Scaprin Print', 'Install your printer in Windows, then download and run Scaprin Print Setup.'],
  ['Assign paper sizes', 'In the Windows app, select the printer for each paper size you offer and save.'],
  ['Connect your shop', 'Under Shop printer, select Connect and confirm in the Windows app. Check for Connected on the dashboard.'],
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
    <details><summary>{t('Watch the setup video in Bangla')}</summary>
      <video controls preload="none" playsInline width={640} height={360} aria-label={t('Watch the setup video in Bangla')}>
        <source src="/guides/printer-setup-bn.mp4" type="video/mp4" />
      </video>
    </details>
    <div className="printer-guide-actions">
      <a className="primary" href={printerDownload} download><Download size={16} />{t('Download Scaprin Print for Windows')}</a>
      <span className="fine-print">{t('Windows x64')}</span>
      <button className="text-button" type="button" disabled={busy} onClick={onClose}>
        {first ? t('Continue to Scaprin') : t('Close printer setup')}
      </button>
    </div>
  </section>;
}
