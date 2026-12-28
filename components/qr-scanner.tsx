'use client';

import { useEffect, useRef, useState } from 'react';
import { Camera, X } from 'lucide-react';
import { useLanguage } from '../lib/language';

export function QrScanner({ onScan, onClose, onEnterCode }: {
  onScan: (value: string) => void;
  onClose: () => void;
  onEnterCode: () => void;
}) {
  const { t, errorText } = useLanguage();
  const dialog = useRef<HTMLDialogElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const callback = useRef(onScan);
  callback.current = onScan;
  const [error, setError] = useState('');
  useEffect(() => {
    const modal = dialog.current;
    modal?.showModal();
    return () => modal?.close();
  }, []);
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
  function close(callback: () => void) {
    dialog.current?.close();
    callback();
  }

  return <dialog className="scanner-modal" ref={dialog} aria-labelledby="scan-title"
    onCancel={event => { event.preventDefault(); close(onClose); }}
    onClick={event => { if (event.target === event.currentTarget) close(onClose); }}>
    <div className="scanner-content">
      <div className="scanner-heading"><Camera size={22} /><h2 id="scan-title">{t("Scan shop QR")}</h2>
        <button className="icon-button" type="button" onClick={() => close(onClose)} aria-label={t("Close camera")}><X size={20} /></button>
      </div>
      <p>{t("Point your camera at the print shop’s QR code.")}</p>
      <div className="camera-frame"><video ref={video} autoPlay muted playsInline /></div>
      {error && <div className="alert" role="alert">{errorText(error)}</div>}
      <button className="secondary full" type="button" onClick={() => close(onEnterCode)}>{t("Enter a code instead")}</button>
    </div>
  </dialog>;
}
