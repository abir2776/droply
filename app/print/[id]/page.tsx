'use client';
import { use, useEffect, useState } from 'react';
import { api, type Job, type Shop, pageImage, pageNumbers } from '../../../lib/print-client';

export default function PrintPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const [job, setJob] = useState<Job | null>(null), [images, setImages] = useState<string[]>([]), [error, setError] = useState(''), [done, setDone] = useState(false), [progress, setProgress] = useState('Preparing print pages…'), [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController(); const urls: string[] = []; let timer: ReturnType<typeof setInterval> | undefined; let mounted = true;
    const clear = () => { setImages([]); urls.forEach(url => URL.revokeObjectURL(url)); urls.length = 0; };
    const start = async () => {
      try {
        setError(''); setProgress('Preparing print pages…'); setDone(false);
        const stored = sessionStorage.getItem('droply-shop');
        if (!stored) throw new Error('Open this print window from the shop dashboard.');
        const shop: Shop = JSON.parse(stored);
        const item = await api<Job>(`jobs/${id}`, shop.token);
        if (!mounted) return;
        if (item.status !== 'printing') throw new Error('This request is not approved for printing, or its file has been removed.');
        setJob(item);
        let checking = false;
        timer = setInterval(async () => {
          if (checking) return; checking = true;
          try {
            const next = await api<Job>(`jobs/${id}`, shop.token);
            if (!mounted) return;
            if (next.status !== 'printing') { controller.abort(); clear(); setDone(true); if (timer) clearInterval(timer); }
          } catch { if (mounted) { controller.abort(); clear(); setError('Connection lost. Close this window and reopen it from the dashboard.'); if (timer) clearInterval(timer); } }
          finally { checking = false; }
        }, 2000);
        const pages = pageNumbers(item.settings.range, item.pages);
        for (const [i, page] of pages.entries()) {
          if (controller.signal.aborted) return;
          setProgress(`Preparing page ${i + 1} of ${pages.length}…`);
          const url = await pageImage(id, page, shop.token!, controller.signal);
          if (!mounted || controller.signal.aborted) { URL.revokeObjectURL(url); return; }
          urls.push(url);
        }
        if (mounted && !controller.signal.aborted) { setImages([...urls]); setProgress(''); }
      } catch (e) { if (mounted && !controller.signal.aborted) { clear(); setError((e as Error).message); } }
    };
    void start(); return () => { mounted = false; controller.abort(); if (timer) clearInterval(timer); urls.forEach(url => URL.revokeObjectURL(url)); };
  }, [id, retry]);
  useEffect(() => {
    if (!images.length) return;
    let cancelled = false;
    Promise.all(images.map(src => new Promise<void>(resolve => { const image = new Image(); image.onload = () => resolve(); image.onerror = () => resolve(); image.src = src; }))).then(() => { if (!cancelled) window.print(); });
    return () => { cancelled = true; };
  }, [images]);
  return <div className="print-document"><div className="print-toolbar"><h1>{done ? 'Request closed · server file deleted' : `Print request ${job?.code || ''}`}</h1>{error ? <p role="alert">{error}</p> : done ? <p>Close this window. Delete any local copies you downloaded with customer permission.</p> : <p>{progress || `${job?.settings.copies} copies are included below. Use 1 copy and All pages in the print dialog. Choose ${job?.settings.sides === 'double' ? 'double-sided' : 'single-sided'} printing and ${job?.settings.colour === 'bw' ? 'black & white' : 'colour'} on your printer. Confirm paper size and scaling. Return to the dashboard and mark ready only after the printer finishes.`}</p>}{images.length > 0 && <button className="secondary" onClick={() => window.print()}>Open print dialog</button>}{error && <button className="secondary" onClick={() => setRetry(n => n + 1)}>Retry</button>}<button className="secondary" onClick={() => window.close()}>Close window</button></div>{!done && job && Array.from({ length: job.settings.copies }, (_, copy) => images.map((src, i) => <div className="print-sheet" key={`${copy}-${i}`}><img className={job.settings.colour === 'bw' ? 'grayscale' : ''} src={src} alt={`Print page ${i + 1}, copy ${copy + 1}`} /></div>))}</div>;
}
