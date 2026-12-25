'use client';

import { useEffect, useRef, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { ArrowRight, Bell, Bluetooth, Check, ChevronLeft, ChevronRight, Download, FileText, Globe, LockKeyhole, Printer, QrCode, ShieldCheck, Upload, Wifi, X } from 'lucide-react';
import { LocalPageView } from '../components/local-page';
import { localDocument, prepareDocument, type LocalPage } from '../lib/local-document';
import { isPdfName, printFileError } from '../lib/print-limits.mjs';
import { usePrintTransfer, type TransferMode } from '../lib/use-print-transfer';
import { QrScanner } from '../components/qr-scanner';
import { brandIcon, brandName, brandTitle } from '../lib/brand.mjs';
import { api, type Job, type Shop, labels, money, pageImage, pageNumbers } from '../lib/print-client';

const active = (job: Job) => ['draft', 'pending', 'printing'].includes(job.status);
type DraftAttempt = { shopCode: string; file: File; requestKey: string; pages?: number | null };
function TransferMethod({ mode, onChange, disabled }: { mode: TransferMode; onChange: (mode: TransferMode) => void; disabled?: boolean }) {
  return <fieldset className="transfer-method" disabled={disabled}>
    <legend>Transfer method</legend>
    <div className="transfer-options">
      <label>
        <input type="radio" name="transfer-method" value="wifi" checked={mode === 'wifi'} onChange={() => onChange('wifi')} />
        <Wifi size={18} aria-hidden="true" />
        <strong>Wi-Fi / hotspot</strong>
        <small>Usually fastest locally</small>
      </label>
      <label>
        <input type="radio" name="transfer-method" value="internet" checked={mode === 'internet'} onChange={() => onChange('internet')} />
        <Globe size={18} aria-hidden="true" />
        <strong>Internet</strong>
        <small>Different networks</small>
      </label>
      <label>
        <input type="radio" name="transfer-method" value="bluetooth" disabled />
        <Bluetooth size={18} aria-hidden="true" />
        <strong>Bluetooth</strong>
        <small>Unavailable in browser</small>
      </label>
    </div>
  </fieldset>;
}
function Permission({ allowed, disabled, onChange }: { allowed: boolean; disabled?: boolean; onChange: (value: boolean) => void }) {
  return <label className={`permission ${allowed ? 'allowed' : ''}`}><input type="checkbox" checked={allowed} disabled={disabled} onChange={e => onChange(e.target.checked)} /><span><strong>Allow shop to edit & download</strong><small>{allowed ? 'The shop can save the original and edit it in any app.' : 'The shop receives your file for printing. This switch controls the app’s download and edit button.'}</small></span><LockKeyhole size={19} /></label>;
}
function Preview({ job, secret }: { job: Job; secret: string }) {
  const available = localDocument(job.id);
  const [page, setPage] = useState(1), [preview, setPreview] = useState<LocalPage | null>(null), [error, setError] = useState(''), [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setPreview(null); setError('');
    pageImage(job.id, page, secret, controller.signal).then(value => { if (!controller.signal.aborted) setPreview(value); }).catch(e => { if (!controller.signal.aborted) setError(e.message); });
    return () => controller.abort();
  }, [job.id, job.received, available, page, secret, retry]);
  return <div className="document-preview"><div className="preview-bar"><span><FileText size={15} /> Document preview</span><div><button className="icon-button" aria-label="Previous page" disabled={page <= 1} onClick={() => setPage(n => n - 1)}><ChevronLeft size={17} /></button><span>{page} / {job.pages}</span><button className="icon-button" aria-label="Next page" disabled={page >= (job.pages ?? 1)} onClick={() => setPage(n => n + 1)}><ChevronRight size={17} /></button></div></div><div className="paper-stage">{preview ? <LocalPageView page={preview} alt={`Page ${page} of ${job.name}`} grayscale={job.settings.colour === 'bw'} /> : error ? <div className="preview-message">{error}<button className="secondary" onClick={() => setRetry(n => n + 1)}>Retry preview</button></div> : <span className="muted">Preparing preview…</span>}</div><p className="preview-note"><LockKeyhole size={13} /> Local preview · download button {job.allowEdit ? 'allowed by customer' : 'locked'}</p></div>;
}

export default function Home() {
  const [role, setRole] = useState<'customer' | 'shop'>('customer');
  const [owned, setOwned] = useState<Shop | null>(null), [shop, setShop] = useState<Shop | null>(null);
  const [code, setCode] = useState(''), [shopName, setShopName] = useState(''), [bw, setBw] = useState('2'), [colourPrice, setColourPrice] = useState('10');
  const [job, setJob] = useState<Job | null>(null), [jobs, setJobs] = useState<Job[]>([]), [selected, setSelected] = useState('');
  const [file, setFile] = useState<File | null>(null), [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('');
  const [transferMode, setTransferMode] = useState<TransferMode>('internet');
  const [uploadPhase, setUploadPhase] = useState<'checking' | 'opening' | null>(null);
  const [colour, setColour] = useState<'bw' | 'colour'>('bw'), [sides, setSides] = useState<'single' | 'double'>('single'), [range, setRange] = useState('all'), [copies, setCopies] = useState(1), [allowEdit, setAllowEdit] = useState(false);
  const [scanner, setScanner] = useState(false), [invite, setInvite] = useState(''), [notification, setNotification] = useState(false), [loaded, setLoaded] = useState(false);
  const input = useRef<HTMLInputElement>(null), seen = useRef(new Set<string>());
  const jobRevision = useRef(0), queueRevision = useRef(0);
  const draftAttempt = useRef<DraftAttempt | null>(null);
  const transfer = usePrintTransfer(owned, job, file, jobs, transferMode);
  const visibleJobs = jobs.filter(item => item.status !== 'draft');
  const picked = visibleJobs.find(j => j.id === selected) || visibleJobs.find(j => j.status === 'pending') || visibleJobs[0];
  const pending = jobs.filter(j => j.status === 'pending').length;
  useEffect(() => {
    try {
      if (sessionStorage.getItem('droply-transfer-mode') === 'wifi') setTransferMode('wifi');
      const savedShop = sessionStorage.getItem('droply-shop');
      if (savedShop) { const value = JSON.parse(savedShop); setOwned(value); if (!location.hash) setRole('shop'); }
      const savedJob = sessionStorage.getItem('droply-job');
      if (savedJob) { const value = JSON.parse(savedJob); setJob(value); void api<Shop>(`shops/${value.shopCode}`).then(setShop).catch(() => {}); }
    } catch { /* Invalid local state can be replaced with a new session. */ }
    const params = new URLSearchParams(location.hash.slice(1));
    const initial = params.get('shop');
    if (initial) { try { const saved = JSON.parse(sessionStorage.getItem('droply-job') || 'null'); if (saved && saved.shopCode !== initial) setJob(null); } catch {} setCode(initial); setRole('customer'); void api<Shop>(`shops/${initial}`).then(setShop).catch(e => setError(e.message)); }
    setLoaded(true);
  }, []);
  useEffect(() => { if (owned) { sessionStorage.setItem('droply-shop', JSON.stringify(owned)); setInvite(`${location.origin}/#shop=${owned.code}`); } }, [owned]);
  useEffect(() => { if (loaded) { if (job) sessionStorage.setItem('droply-job', JSON.stringify(job)); else sessionStorage.removeItem('droply-job'); } }, [job, loaded]);
  useEffect(() => {
    if (!owned) return;
    let stopped = false, timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      const revision = queueRevision.current;
      try {
        const list = await api<Job[]>(`shops/${owned.code}/jobs`, owned.token);
        if (stopped) return;
        if (revision !== queueRevision.current) { timer = setTimeout(poll, 2000); return; }
        for (const item of list) if (item.status === 'pending' && !seen.current.has(item.id)) {
          setNotice(`New request ${item.code} is waiting for your approval`);
          if ('Notification' in window && Notification.permission === 'granted') new Notification(`${brandName} · New print request`, { body: `${item.code} · ${item.name}` });
        }
        seen.current = new Set(list.map(j => j.id)); setJobs(list);
      } catch (e) { if (!stopped) { setError((e as Error).message); if ((e as Error & { status?: number }).status === 404) { setOwned(null); setJobs([]); sessionStorage.removeItem('droply-shop'); } } }
      if (!stopped) timer = setTimeout(poll, 2000);
    };
    void poll(); return () => { stopped = true; clearTimeout(timer); };
  }, [owned]);
  useEffect(() => {
    if (!job || !active(job)) return;
    let stopped = false, timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      const revision = jobRevision.current;
      try { const next = await api<Job>(`jobs/${job.id}`, job.token); if (!stopped && revision === jobRevision.current) setJob(old => old?.id === next.id ? { ...next, token: old.token } : old); }
      catch (e) { if (!stopped) { setError((e as Error).message); if ([404, 410].includes((e as Error & { status?: number }).status || 0)) setJob(old => old?.id === job.id ? { ...old, status: 'expired' } : old); } }
      if (!stopped) timer = setTimeout(poll, 2000);
    };
    timer = setTimeout(poll, 1500); return () => { stopped = true; clearTimeout(timer); };
  }, [job?.id, job?.token, job?.status]);
  useEffect(() => { if (job && !active(job)) setFile(null); }, [job?.status]);
  useEffect(() => { document.title = role === 'shop' && pending ? `(${pending}) Print requests · ${brandName}` : brandTitle; }, [role, pending]);
  async function perform(work: () => Promise<void>) { setBusy(true); setError(''); try { await work(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); } }
  function updateJob(value: Job) { jobRevision.current++; setJob(old => ({ ...value, token: old?.token })); }
  async function changePermission(value: boolean) {
    if (!job || busy) return;
    const previous = job;
    updateJob({ ...job, allowEdit: value });
    await perform(async () => {
      try { updateJob(await api<Job>(`jobs/${previous.id}/permission`, previous.token, { allowEdit: value })); }
      catch (e) { updateJob(previous); throw e; }
    });
  }
  async function shopAction(item: Job, action: string) {
    if (!owned) return;
    const popup = action === 'approve' ? window.open('about:blank', '_blank') : null;
    if (action === 'approve' && !popup) { setError('Allow pop-ups for this site to open the print window.'); return; }
    await perform(async () => {
      queueRevision.current++;
      try {
        const next = await api<Job>(`jobs/${item.id}/action`, owned.token, { action });
        queueRevision.current++;
        setJobs(old => old.map(j => j.id === item.id ? next : j));
        if (popup) popup.location.href = `/print/${item.id}`;
      } catch (e) { popup?.close(); throw e; }
    });
  }
  async function download(item: Job) {
    if (!owned) return;
    await perform(async () => {
      if (!item.allowEdit) throw new Error('The customer has not allowed editing or downloading.');
      const local = localDocument(item.id);
      if (!local) throw new Error('File is not in this browser. Ask the customer to transfer it again.');
      const url = URL.createObjectURL(local.file); const a = document.createElement('a'); a.href = url; a.download = item.name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
      setNotice('Original downloaded. Open it in your preferred app. Delete your local copy when finished.');
    });
  }
  function chooseFile(value: File | null) {
    if (uploadPhase) return;
    draftAttempt.current = null;
    const invalid = value && printFileError(value);
    if (invalid) { setFile(null); setError(invalid); if (input.current) input.current.value = ''; return; }
    if (value && job && (value.name !== job.name || value.size !== job.size)) { setFile(null); setError('Select the same document, or cancel this request to choose another file.'); return; }
    setFile(value); setError('');
  }
  function changeTransferMode(mode: TransferMode) {
    setTransferMode(mode);
    try { sessionStorage.setItem('droply-transfer-mode', mode); } catch { /* The selection still applies for this page. */ }
    if (job && file && !job.received) transfer.retry(job.id, mode);
  }
  async function openPrintSettings() {
    if (!file || !shop || busy) return;
    const shopCode = shop.code;
    await perform(async () => {
      if (!window.isSecureContext || !window.crypto?.subtle) throw new Error('Device-to-device transfer requires HTTPS. Open this site using its HTTPS address.');
      const previous = draftAttempt.current;
      const attempt: DraftAttempt = previous?.file === file && previous.shopCode === shopCode
        ? previous
        : { file, shopCode, requestKey: crypto.randomUUID() };
      draftAttempt.current = attempt;
      try {
        if (attempt.pages === undefined) {
          if (isPdfName(file.name)) {
            attempt.pages = null;
          } else {
            setUploadPhase('checking');
            const document = await prepareDocument(file);
            attempt.pages = document.pages;
            document.dispose();
          }
        }
        setUploadPhase('opening');
        const next = await api<Job>(`shops/${shopCode}/jobs`, undefined, {
          name: file.name,
          size: file.size,
          pages: attempt.pages,
          requestKey: attempt.requestKey,
        });
        draftAttempt.current = null;
        setJob(next);
        setColour('bw');
        setSides('single');
        setRange('all');
        setCopies(1);
        setAllowEdit(false);
      } catch (error) {
        if ((error as { status?: number }).status === 409) draftAttempt.current = null;
        throw error;
      } finally {
        setUploadPhase(null);
      }
    });
  }
  const estimatedPages = job?.pages ? pageNumbers(range, job.pages).length : 0;
  const estimated = estimatedPages * copies * (colour === 'bw' ? shop?.bw || 0 : shop?.colour || 0);
  const step = !job ? 1 : job.status === 'draft' ? 2 : 3;
  const showUpload = role === 'customer' && shop && !job;
  const errorAlert = error && <div className="alert" role="alert"><span>{error}</span><button aria-label="Dismiss error" className="icon-button" onClick={() => setError('')}><X size={16} /></button></div>;

  return <><header className="site-header"><a className="brand" href="/"><img className="brand-icon" src={brandIcon} alt="" width={39} height={39} />{brandName}</a><div className="role-tabs" role="tablist" aria-label="Choose your role"><button role="tab" disabled={!!uploadPhase} aria-selected={role === 'customer'} onClick={() => { setRole('customer'); setError(''); }}>Customer</button><button role="tab" disabled={!!uploadPhase} aria-selected={role === 'shop'} onClick={() => { setRole('shop'); setError(''); }}>Shop dashboard</button></div><span className="header-note"><ShieldCheck size={15} /> Permission comes first</span></header>
  <main className={role === 'shop' && owned ? 'dashboard-main' : ''}>
    {!showUpload && errorAlert}
    {role === 'customer' ? <div className="customer-layout"><section className="intro"><div className="eyebrow"><span /> A SMALLER QUEUE. A BETTER DAY.</div><h1>Your file.<br />Their printer.<br /><em>Just like that.</em></h1><p>Skip the cables, messages and crowded counter. Send your document straight to your print shop.</p><div className="intro-steps">{[['01', 'Scan the shop QR'], ['02', 'Choose how to print'], ['03', 'Collect when it’s ready']].map(([n, title]) => <div key={n}><span>{n}</span>{title}<Check size={15} /></div>)}</div><div className="privacy-blurb"><ShieldCheck size={25} /><p><strong>Your document. Your permission.</strong><span>The app’s download button stays disabled unless you allow editing. Files travel between devices. No server document storage.</span></p></div></section>
    <section className="customer-card"><div className="card-kicker"><span>{shop?.name || 'YOUR NEXT PRINT STARTS HERE'}</span><span className="secure-dot"><LockKeyhole size={12} /> Private session</span></div><div className="stepper">{['Upload', 'Settings', 'Track'].map((name, i) => <div className={step >= i + 1 ? 'current' : ''} key={name}><span>{step > i + 1 ? <Check size={13} /> : `0${i + 1}`}</span>{name}</div>)}</div>
    {!shop ? <div className="card-body">
      <div className="small-icon"><QrCode /></div>
      <h2>Meet your print shop.</h2>
      <p className="muted">Scan the QR at the counter, or enter the shop code. Your file goes only to this shop.</p>
      <TransferMethod mode={transferMode} onChange={changeTransferMode} disabled={busy} />
      <button className="primary full" onClick={() => setScanner(true)}><QrCode size={17} /> Scan shop QR</button>
      <div className="or-divider">or use a code</div>
      <form onSubmit={e => { e.preventDefault(); void perform(async () => { setShop(await api<Shop>(`shops/${code.trim().toUpperCase()}`)); }); }}>
        <label className="field-label" htmlFor="shop-code">Shop code</label><input id="shop-code" autoComplete="off" placeholder="e.g. 6AF01B7C20" value={code} onChange={e => setCode(e.target.value.toUpperCase())} maxLength={10} required />
        <button className="secondary full" disabled={busy || code.trim().length !== 10}>Connect to shop <ArrowRight size={16} /></button>
      </form>
    </div>
    : !job ? <div className="card-body">
      <h2>Upload your file</h2>
      <p className="muted">One document, transferred directly to <strong>{shop.name}</strong>.</p>
      <TransferMethod mode={transferMode} onChange={changeTransferMode} disabled={busy} />
      <input ref={input} className="hidden-input" type="file" accept=".pdf,.docx,.png,.jpg,.jpeg,.webp" aria-label="Choose print file" disabled={busy} onChange={e => chooseFile(e.target.files?.[0] || null)} />
      <button className={`upload-zone ${file ? 'has-file' : ''}`} disabled={busy} onClick={() => input.current?.click()} onDragOver={e => e.preventDefault()} onDrop={e => { e.preventDefault(); if (!busy) chooseFile(e.dataTransfer.files[0] || null); }}>
        <span className="upload-icon">{file ? <FileText /> : <Upload />}</span>
        <strong>{file ? file.name : 'Add a document'}</strong>
        <span>{file ? `${(file.size / 1024 / 1024).toFixed(2)} MB · Click to change` : 'Choose a file or drop it here'}</span>
        <small>PDF, Word (.docx) or image · up to 20 MB</small>
      </button>
      <div className="soft-note"><LockKeyhole size={17} /><p>Your file transfers between devices over an encrypted connection. Keep both tabs open. Maximum file size is 20 MB.</p></div>
      {errorAlert}
      <button className="primary full" disabled={!file || busy} onClick={() => void openPrintSettings()}>
        <span aria-live="polite">{uploadPhase === 'checking' ? 'Checking pages on your device…' : uploadPhase === 'opening' ? 'Opening print settings…' : 'Continue'}</span>
        <ArrowRight size={17} />
      </button>
      <button className="text-button" disabled={busy} onClick={() => { draftAttempt.current = null; setShop(null); setFile(null); setError(''); history.replaceState(null, '', location.pathname); }}>Change shop</button>
    </div>
    : job.status === 'draft' ? <div className="card-body"><h2>Make it your print.</h2><div className="soft-note" role="status"><p>{job.received ? 'File received by the shop.' : transfer.states[job.id] || 'Waiting for the shop device…'}</p></div>{job.fileError && <div className="alert" role="alert">{job.fileError}</div>}{!job.received && <><TransferMethod mode={transferMode} onChange={changeTransferMode} disabled={busy} /><input ref={input} className="hidden-input" type="file" accept=".pdf,.docx,.png,.jpg,.jpeg,.webp" aria-label="Choose print file" onChange={e => chooseFile(e.target.files?.[0] || null)} /><button className="text-button" onClick={() => input.current?.click()}>Select file again</button><button className="secondary full" disabled={!file} onClick={() => transfer.retry(job.id)}>Retry device connection</button></>}<p className="muted file-summary"><FileText size={17} />{job.name}<span>{job.pages === null ? 'Waiting for the shop to count PDF pages' : `${job.pages} ${job.pages === 1 ? 'page' : 'pages'} detected`}</span></p><fieldset><legend>Colour</legend><div className="segmented"><button aria-pressed={colour === 'bw'} onClick={() => setColour('bw')}>Black & white</button><button aria-pressed={colour === 'colour'} onClick={() => setColour('colour')}>Colour</button></div></fieldset><fieldset><legend>Sides</legend><div className="segmented"><button aria-pressed={sides === 'single'} onClick={() => setSides('single')}>Single sided</button><button aria-pressed={sides === 'double'} onClick={() => setSides('double')}>Double sided</button></div></fieldset><div className="settings-row"><label>Pages<input aria-label="Page range" value={range} placeholder="all or 1-3, 5" onChange={e => setRange(e.target.value)} /></label><label>Copies<input aria-label="Copies" type="number" min="1" max="20" value={copies} onChange={e => setCopies(Number(e.target.value))} /></label></div>{job.pages !== null && !estimatedPages && <p className="field-error">Use “all” or a valid range, for example 1-3, 5.</p>}<Permission allowed={allowEdit} onChange={setAllowEdit} /><div className="cost-row"><span>Estimated cost<small>{money(colour === 'bw' ? shop.bw : shop.colour)} / printed page</small></span><strong>{job.pages === null ? '—' : money(estimated)}</strong></div><button className="primary full" disabled={busy || !job.received || !estimatedPages || copies < 1 || copies > 20 || copies * estimatedPages > 200} onClick={() => void perform(async () => { updateJob(await api<Job>(`jobs/${job.id}/submit`, job.token, { colour, sides, range, copies, allowEdit })); })}>Send to shop <ArrowRight size={17} /></button><button className="text-button" disabled={busy} onClick={() => void perform(async () => { await api(`jobs/${job.id}/action`, job.token, { action: 'cancel' }); setJob(null); setFile(null); })}>Choose another file</button></div>
    : <div className="card-body tracking"><div className={`status-symbol ${job.status === 'ready' ? 'done' : ''}`}>{job.status === 'ready' ? <Check size={26} /> : <Printer size={26} />}</div><h2>{job.status === 'pending' ? 'Waiting for approval' : labels[job.status]}</h2><p className="muted">{job.status === 'ready' ? 'Your print is ready. Pick it up at the counter.' : job.status === 'printing' ? 'The shop has approved your request.' : active(job) ? 'You can leave this screen open for live updates.' : 'This request is closed. The app has released its local copy.'}</p><div className="collection-code"><span>Your collection code</span><strong>{job.code}</strong><small>Show this at the counter</small></div>{['pending', 'printing', 'ready'].includes(job.status) && <ol className="timeline">{['File sent', 'Operator approval', 'Printing', 'Ready to collect'].map((title, i) => { const phase = job.status === 'ready' ? 4 : job.status === 'printing' ? 3 : 1; return <li className={i < phase ? 'complete' : ''} key={title}><span>{i < phase ? <Check size={12} /> : i + 1}</span>{title}<small>{i < phase ? 'Done' : i === phase ? 'Now' : 'Next'}</small></li>; })}</ol>}<div className="tracking-file"><FileText size={17} /><span>{job.name}<small>{job.pages} pages · {job.settings.colour === 'bw' ? 'B&W' : 'Colour'} · {job.settings.copies} {job.settings.copies === 1 ? 'copy' : 'copies'}</small></span><strong>{money(job.total)}</strong></div>{active(job) && !job.received && <div className="transfer-recovery"><div className="soft-note" role="status"><p>{transfer.states[job.id] || 'Keep both devices open to transfer the file again.'}</p></div><TransferMethod mode={transferMode} onChange={changeTransferMode} disabled={busy} /><input ref={input} type="file" accept=".pdf,.docx,.png,.jpg,.jpeg,.webp" aria-label="Choose print file" onChange={e => chooseFile(e.target.files?.[0] || null)} /><button className="secondary" disabled={!file} onClick={() => transfer.retry(job.id)}>Retry transfer</button></div>}{active(job) && <Permission allowed={job.allowEdit} disabled={busy} onChange={value => void changePermission(value)} />}<div className="soft-note"><ShieldCheck size={18} /><p>{active(job) ? 'No document is stored on the server. The app releases its local copy when this request closes.' : 'The app released its local copy. Downloads previously saved must be deleted by the shop.'}</p></div>{job.status === 'pending' ? <button className="secondary full danger-text" disabled={busy} onClick={() => void perform(async () => updateJob(await api<Job>(`jobs/${job.id}/action`, job.token, { action: 'cancel' })))}>Cancel request</button> : !active(job) ? <button className="primary full" onClick={() => { setJob(null); setFile(null); }}>Print another file <ArrowRight size={17} /></button> : null}</div>}
    <div className="card-footer"><ShieldCheck size={14} /> A little less waiting. A little more privacy.</div></section></div>
    : !owned ? <div className="setup-wrap"><div className="eyebrow">YOUR COUNTER, WITHOUT THE CROWD</div><h1>A print queue.<br /><em>Made simple.</em></h1><p className="muted">Open your shop on this computer. Customers scan, upload and wait for your approval.</p><section className="setup-card"><h2>Open your print counter</h2><form onSubmit={e => { e.preventDefault(); void perform(async () => { const result = await api<Shop>('shops', undefined, { name: shopName, bw: Number(bw), colour: Number(colourPrice) }); seen.current.clear(); setOwned(result); }); }}><label>Shop name<input value={shopName} onChange={e => setShopName(e.target.value)} placeholder="e.g. Campus Print Corner" maxLength={60} required /></label><div className="settings-row"><label>B&W / page (৳)<input type="number" min="0" max="1000" step="0.01" value={bw} onChange={e => setBw(e.target.value)} required /></label><label>Colour / page (৳)<input type="number" min="0" max="1000" step="0.01" value={colourPrice} onChange={e => setColourPrice(e.target.value)} required /></label></div><button className="primary full" disabled={busy}>Open shop & create QR <QrCode size={18} /></button></form><p className="fine-print"><LockKeyhole size={13} /> This tab holds your private operator key. Keep it open and don’t share this browser session.</p></section></div>
    : <><div className="dashboard-heading"><div><div className="eyebrow">YOUR PRINT COUNTER</div><h1>{owned.name}</h1><p className="muted">Approve each request. Keep your counter moving.</p></div><div className="dashboard-tools"><button className="secondary" onClick={() => void perform(async () => { if (!('Notification' in window)) throw new Error('Desktop notifications are unavailable in this browser.'); const permission = await Notification.requestPermission(); setNotification(permission === 'granted'); if (permission !== 'granted') setNotice('Desktop notifications are blocked. New requests still appear here.'); })}><Bell size={16} />{notification ? 'Notifications on' : 'Enable notifications'}</button><button className="text-button" disabled={busy} onClick={() => void perform(async () => { await api(`shops/${owned.code}`, owned.token, undefined, 'DELETE'); setOwned(null); setJobs([]); sessionStorage.removeItem('droply-shop'); })}>Close counter</button></div></div><div className="dashboard-grid"><aside className="queue-panel"><div className="queue-heading"><h2>Print requests</h2><span>{pending} new</span></div><div className="queue-list">{visibleJobs.length ? [...visibleJobs].reverse().map(item => <button className={`queue-item ${picked?.id === item.id ? 'selected' : ''}`} key={item.id} onClick={() => setSelected(item.id)}><div><strong>{item.code}</strong><span className={`status-dot ${item.status}`} /></div><p>{item.pages} pages · {item.settings.colour === 'bw' ? 'B&W' : 'Colour'} · {item.settings.copies}×</p><span className={`status-label ${item.status}`}>{labels[item.status]}</span></button>) : <div className="empty-queue"><Printer size={29} /><strong>All quiet at the counter.</strong><p>New requests appear here automatically.</p></div>}</div><div className="shop-qr"><div className="qr-heading"><QrCode size={16} /><strong>Scan to print</strong></div>{invite && <div className="qr-code"><QRCodeSVG value={invite} size={144} level="M" marginSize={2} /></div>}<strong className="shop-code">{owned.code}</strong><p>This code works only for your shop.<br />Expires in 8 hours.</p><button className="text-button" onClick={() => void perform(async () => { await navigator.clipboard.writeText(invite); setNotice('Customer link copied.'); })}>Copy customer link <ArrowRight size={13} /></button></div></aside><section className="workspace"><div className={`notification-banner ${notice ? '' : 'quiet'}`} role="status"><Bell size={17} />{notice || 'Your counter is open. Waiting for the next print.'}{notice && <button className="icon-button" aria-label="Dismiss notification" onClick={() => setNotice('')}><X size={15} /></button>}</div>{picked && ['pending', 'printing'].includes(picked.status) ? <div className="request-workspace">{(!picked.received || !localDocument(picked.id)) && <div className="soft-note" role="status"><p>{transfer.states[picked.id] || 'File is missing from this browser. Keep the customer tab open to transfer again.'}</p><button className="secondary" onClick={() => transfer.retry(picked.id)}>Retry transfer</button></div>}<Preview key={picked.id} job={picked} secret={owned.token!} /><div className="request-details"><section className="detail-card"><div className="detail-title"><h2>{picked.code}</h2><span className={`status-label ${picked.status}`}>{labels[picked.status]}</span></div><dl><div><dt>File</dt><dd>{picked.name}</dd></div><div><dt>Pages</dt><dd>{picked.pages}</dd></div><div><dt>Colour</dt><dd>{picked.settings.colour === 'bw' ? 'Black & white' : 'Colour'}</dd></div><div><dt>Sides</dt><dd>{picked.settings.sides === 'single' ? 'Single' : 'Double'}</dd></div><div><dt>Page range</dt><dd>{picked.settings.range === 'all' ? 'All pages' : picked.settings.range}</dd></div><div><dt>Copies</dt><dd>{picked.settings.copies}</dd></div><div className="total-detail"><dt>Estimated cost</dt><dd>{money(picked.total)}</dd></div></dl></section><section className={`edit-card ${picked.allowEdit ? 'enabled' : ''}`}><span className="edit-icon">{picked.allowEdit ? <Download size={20} /> : <LockKeyhole size={20} />}</span><strong>{picked.allowEdit ? 'Editing allowed by customer' : 'Download button is locked'}</strong><p>{picked.allowEdit ? 'Download the original, then rotate, crop or edit it in any app. Print the edited file from that app.' : 'The customer needs to enable the app’s download and edit button.'}</p><button className="secondary full" disabled={!picked.allowEdit || !picked.received || !localDocument(picked.id) || busy} onClick={() => void download(picked)}><Download size={16} /> Edit file · download</button></section><div className="print-actions">{picked.status === 'pending' ? <><button className="primary full" disabled={busy || !picked.received || !localDocument(picked.id)} onClick={() => void shopAction(picked, 'approve')}><Printer size={18} /> Approve and print</button><button className="secondary full danger-text" disabled={busy} onClick={() => void shopAction(picked, 'reject')}>Reject request</button></> : <><button className="primary full" disabled={busy} onClick={() => void shopAction(picked, 'complete')}><Check size={18} /> Mark printed & ready</button><button className="secondary full" onClick={() => window.open(`/print/${picked.id}`, '_blank')}>Reopen print window</button></>}<p className="fine-print">Confirm paper, copies and {picked.settings.sides === 'double' ? 'double-sided' : 'single-sided'} settings in the print dialog. Mark ready only after printing succeeds.</p><p className="fine-print"><ShieldCheck size={15} /> Files stay on the devices. A receiving browser can save file contents outside this app; the download switch controls the app’s button. Delete any saved copies after printing.</p></div></div></div> : <div className="workspace-empty"><span><Printer size={40} /></span><h2>{picked ? labels[picked.status] : 'A clear counter. A fresh start.'}</h2><p>{picked ? `Request ${picked.code} is closed. The app has released its local copy.` : 'Share the shop QR with your customers. Select a request here to preview, approve and print.'}</p><div className="empty-features"><span><ShieldCheck size={17} /> Customer controls</span><span><Check size={17} /> Approve before printing</span></div></div>}</section></div></>}
  </main><footer><span className="footer-brand">{brandName}</span><span>Less sharing. More printing.</span><span><LockKeyhole size={12} /> Your permission is part of the process.</span></footer>{scanner && <QrScanner onClose={() => setScanner(false)} onScan={value => { setScanner(false); let scanned = value; try { const parsed = new URL(value); if (parsed.origin !== location.origin) throw new Error(); scanned = new URLSearchParams(parsed.hash.slice(1)).get('shop') || ''; } catch { if (!/^[A-F0-9]{10}$/i.test(value)) { setError('Scan a shop QR from this website.'); return; } } setCode(scanned); void perform(async () => setShop(await api<Shop>(`shops/${scanned.toUpperCase()}`))); }} />}</>;
}
