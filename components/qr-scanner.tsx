'use client';

import { useEffect, useRef, useState } from 'react';
import { Camera, X } from 'lucide-react';
import { useLanguage } from '../lib/language';

export function QrScanner({ onScan, onClose }: { onScan: (value: string) => void; onClose: () => void }) {
  const { t, errorText } = useLanguage();
  const video = useRef<HTMLVideoElement>(null);
  const callback = useRef(onScan);
  callback.current = onScan;
  const [error, setError] = useState('');
  useEffect(() => {
    let stopped = false;
    let controls: { stop: () => void } | undefined;
    const start = async () => {
      try {
        if (!navigator.mediaDevices?.getUserMedia) throw new Error('Camera scanning needs HTTPS or localhost. You can enter the pairing code instead.');
        const { BrowserQRCodeReader } = await import('@zxing/browser');
        if (stopped || !video.current) return;
        controls = await new BrowserQRCodeReader().decodeFromConstraints({ video: { facingMode: { ideal: 'environment' } }, audio: false }, video.current, (result, _error, scanner) => {
          if (result && !stopped) { stopped = true; scanner.stop(); callback.current(result.getText()); }
        });
        if (stopped) controls.stop();
      } catch (e) { if (!stopped) setError(e instanceof Error && e.message.includes('HTTPS') ? e.message : 'Camera unavailable. Allow camera access, or close this window and enter the code.'); }
    };
    void start();
    return () => { stopped = true; controls?.stop(); const stream = video.current?.srcObject as MediaStream | null; stream?.getTracks().forEach(track => track.stop()); };
  }, []);
  return <div className="modal-backdrop" onClick={onClose}>
    <section className="scanner-modal" role="dialog" aria-modal="true" aria-labelledby="scan-title" onClick={event => event.stopPropagation()} onKeyDown={event => { if (event.key === 'Escape') onClose(); }}>
      <button className="icon-button modal-close" onClick={onClose} aria-label={t("Close camera")} autoFocus><X size={20} /></button>
      <div className="small-icon"><Camera size={22} /></div>
      <h2 id="scan-title">{t("Scan. Send. Print.")}</h2>
      <p>{t("Point your camera at the print shop’s QR code.")}</p>
      <div className="camera-frame"><video ref={video} autoPlay muted playsInline /><div className="viewfinder" /></div>
      {error && <div className="alert" role="alert">{errorText(error)}</div>}
      <button className="secondary full" onClick={onClose}>{t("Enter a code instead")}</button>
    </section>
  </div>;
}
