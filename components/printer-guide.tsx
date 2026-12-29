'use client';

import { Download, Printer, X } from 'lucide-react';
import { useEffect, useRef, type ReactNode } from 'react';
import { useLanguage } from '../lib/language';

export const printerDownload = '/downloads/scaprin-print-setup-x64.exe';
const offlineInstaller = '/downloads/scaprin-print-3.1.0-offline-x64.exe';

export function PrinterGuide({ onClose, busy, children }: {
  onClose: () => void;
  busy: boolean;
  children?: ReactNode;
}) {
  const { t } = useLanguage();
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);
  return <dialog id="printer-setup" className="printer-guide setup-dialog" aria-labelledby="printer-guide-title" ref={dialog}
    onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
    <div className="printer-guide-heading">
      <span className="small-icon"><Printer size={22} /></span>
      <div>
        <h2 id="printer-guide-title">{t('Printer setup')}</h2>
        <p>{t('Install Scaprin Print on the Windows computer connected to your printer.')}</p>
      </div>
      <button className="icon-button" type="button" disabled={busy} onClick={onClose} aria-label={t('Close printer setup')}><X size={20} /></button>
    </div>
    <div className="printer-guide-actions">
      <a className="secondary" href={printerDownload} download><Download size={16} />{t('Download Scaprin Print for Windows')}</a>
      <a className="secondary" href={offlineInstaller} download>{t('Download offline installer')}</a>
    </div>
    <p className="muted">{t('To update, quit Scaprin Print from the Windows system tray before running setup.')}</p>
    <p className="muted">{t('Open the Windows app, assign an installed printer to the paper sizes you offer, and save your settings.')}</p>
    {children}
    <details><summary>{t('Watch the setup video in Bangla')}</summary>
      <video controls preload="none" playsInline width={640} height={360} aria-label={t('Watch the setup video in Bangla')}>
        <source src="/guides/printer-setup-bn.mp4" type="video/mp4" />
      </video>
    </details>
  </dialog>;
}
