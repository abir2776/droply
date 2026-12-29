'use client';

import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { useLanguage } from '../lib/language';
import { editImage, fullImage, scanFilters, type Crop, type ScanFilter } from '../lib/scan-image';

const edges = { left: 'Left', top: 'Top', right: 'Right', bottom: 'Bottom' } as const;
const opposite = { left: 'right', right: 'left', top: 'bottom', bottom: 'top' } as const;
const filterLabel: Record<ScanFilter, string> = {
  original: 'Original', enhanced: 'Enhanced', grayscale: 'Grayscale', monochrome: 'High contrast',
};

export function ImageEditor({ file, scan, onSave, onClose }: {
  file: File;
  scan: boolean;
  onSave: (file: File) => void;
  onClose: () => void;
}) {
  const { t } = useLanguage();
  const windowRef = useRef<HTMLDialogElement>(null);
  const [url, setUrl] = useState('');
  const [cropping, setCropping] = useState(false);
  const [crop, setCrop] = useState<Crop>(fullImage);
  const [filter, setFilter] = useState<ScanFilter>('original');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    const dialog = windowRef.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  useEffect(() => {
    const url = URL.createObjectURL(file);
    setUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  return <dialog ref={windowRef} className="setup-dialog printer-guide image-editor" aria-labelledby="image-title"
    onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
    <div className="printer-guide-heading">
      <h2 id="image-title">{t(scan ? 'Edit document scan' : 'Crop ID card')}</h2>
      <button className="icon-button" aria-label={t('Close image editor')} disabled={busy} onClick={onClose}><X size={20} /></button>
    </div>
    {url && <div className="image-editor-preview">
      <img src={url} alt={t('Image preview')} style={{ filter: scanFilters[filter] }}
        onLoad={() => setLoaded(true)} onError={() => setError('Could not read this image. Choose a JPEG, PNG or WebP image.')} />
      {cropping && <div className="crop-outline" style={{
        top: `${crop.top}%`, right: `${crop.right}%`, bottom: `${crop.bottom}%`, left: `${crop.left}%`,
      }} />}
    </div>}
    <label className="crop-toggle"><input type="checkbox" checked={cropping} disabled={busy} onChange={event => setCropping(event.target.checked)} />{t('Crop image')}</label>
    {cropping && <div className="crop-sliders">{(Object.keys(edges) as (keyof Crop)[]).map(edge =>
      <label key={edge}>{t(edges[edge])}<input type="range" min="0" max={90 - crop[opposite[edge]]} value={crop[edge]}
        disabled={busy} onChange={event => setCrop(old => ({ ...old, [edge]: Number(event.target.value) }))} /></label>
    )}</div>}
    {scan && <label>{t('Scan filter')}<select value={filter} disabled={busy} onChange={event => setFilter(event.target.value as ScanFilter)}>
      {(Object.keys(filterLabel) as ScanFilter[]).map(option => <option key={option} value={option}>{t(filterLabel[option])}</option>)}
    </select></label>}
    {error && <p className="field-error" role="alert">{t(error)}</p>}
    <button type="button" className="primary full" disabled={busy || !loaded} onClick={async () => {
      setBusy(true);
      setError('');
      try { onSave(await editImage(file, cropping ? crop : fullImage, filter)); }
      catch { setError('Could not save the image.'); setBusy(false); }
    }}>{t(busy ? 'Saving image…' : 'Use image')}</button>
  </dialog>;
}
