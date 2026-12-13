'use client';

import { useEffect, useRef, useState, type ChangeEvent, type DragEvent } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { ArrowDown, ArrowDownLeft, ArrowDownToLine, ArrowLeft, ArrowRight, ArrowUpRight, Bluetooth, Check, CheckCheck, ChevronDown, CircleHelp, Clipboard, Copy, Download, File, FileArchive, FileCode2, FileImage, FileText, Folder, Globe2, Link2, LoaderCircle, LockKeyhole, MonitorSmartphone, Plus, QrCode, Radio, ScanLine, ShieldCheck, Signal, Sparkles, Upload, Wifi, X } from 'lucide-react';
import { useSession, type Mode, type Role } from '@/lib/use-session';
import { fileMeta, selectionError } from '@/lib/transfer';
import { CODE_PATTERN, normalizeCode } from '@/lib/protocol.mjs';
import { QrScanner } from '@/components/qr-scanner';

const modes = [
  { id: 'wifi' as const, title: 'Wi-Fi / hotspot', description: 'On the same network', Icon: Wifi },
  { id: 'internet' as const, title: 'Mobile internet', description: 'Across any distance', Icon: Signal },
  { id: 'bluetooth' as const, title: 'Bluetooth', description: 'About browser support', Icon: Bluetooth },
];
function bytes(value: number) {
  if (value < 1024) return `${value} B`;
  const unit = value < 1024 ** 2 ? 'KB' : value < 1024 ** 3 ? 'MB' : 'GB';
  return `${(value / 1024 ** (unit === 'KB' ? 1 : unit === 'MB' ? 2 : 3)).toFixed(1)} ${unit}`;
}
function fileIcon(name: string) {
  if (/\.(png|jpe?g|gif|webp|heic|svg)$/i.test(name)) return FileImage;
  if (/\.(zip|rar|7z|tar|gz)$/i.test(name)) return FileArchive;
  if (/\.(js|ts|tsx|jsx|html|css|py|java|json)$/i.test(name)) return FileCode2;
  return FileText;
}
function Logo({ small = false }: { small?: boolean }) { return <span className={`brand ${small ? 'brand-small' : ''}`}><span className="brand-mark"><ArrowRight size={20} /><ArrowLeft size={20} /></span>droply<span className="brand-period">.</span></span>; }

export default function Home() {
  const [role, setRole] = useState<Role>('receive');
  const [mode, setMode] = useState<Mode>('wifi');
  const [inputCode, setInputCode] = useState('');
  const [deviceName, setDeviceName] = useState('');
  const [scanner, setScanner] = useState(false);
  const [files, setFiles] = useState<globalThis.File[]>([]);
  const [dragging, setDragging] = useState(false);
  const [toast, setToast] = useState('');
  const [clock, setClock] = useState(0);
  const [zipping, setZipping] = useState(false);
  const [help, setHelp] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const session = useSession();
  const busy = !['idle', 'closed'].includes(session.stage);
  const connected = session.stage === 'connected';
  const totalBytes = files.reduce((sum, f) => sum + f.size, 0);
  const remaining = Math.max(0, Math.ceil((session.expires - clock) / 1000));
  const joinLink = session.code && typeof window !== 'undefined' ? `${window.location.origin}/#join=${session.code}&mode=${mode}` : '';

  useEffect(() => {
    setClock(Date.now());
    const hash = new URLSearchParams(window.location.hash.slice(1));
    const code = normalizeCode(hash.get('join'));
    if (CODE_PATTERN.test(code)) { setInputCode(code); setRole('send'); setMode(hash.get('mode') === 'internet' ? 'internet' : 'wifi'); history.replaceState(null, '', window.location.pathname); }
    const agent = navigator.userAgent;
    setDeviceName(/iPhone|iPad/.test(agent) ? 'My iPhone / iPad' : /Android/.test(agent) ? 'My Android' : /Mac/.test(agent) ? 'My Mac' : /Windows/.test(agent) ? 'My Windows PC' : 'My device');
    const timer = setInterval(() => setClock(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => { if (toast) { const t = setTimeout(() => setToast(''), 3000); return () => clearTimeout(t); } }, [toast]);

  const changeRole = (next: Role) => { if (next === role) return; session.reset(); setRole(next); setFiles([]); };
  const selectFiles = (selected: globalThis.File[]) => {
    if (!selected.length) return;
    const next = [...files, ...selected];
    const error = selectionError(next);
    if (error) { session.setError(error); return; }
    session.setError(''); setFiles(next);
  };
  const onFileInput = (event: ChangeEvent<HTMLInputElement>) => { selectFiles(Array.from(event.target.files || [])); event.target.value = ''; };
  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault(); setDragging(false);
    if (session.sending) return;
    if (Array.from(event.dataTransfer.items).some(item => item.webkitGetAsEntry?.()?.isDirectory)) { session.setError('Use “Choose folder” to include every file in a project folder.'); return; }
    selectFiles(Array.from(event.dataTransfer.files));
  };
  const copy = async (value: string) => { try { await navigator.clipboard.writeText(value); setToast('Copied to clipboard'); } catch { setToast('Copy unavailable. Select and copy the pairing code.'); } };
  const scanned = (text: string) => {
    setScanner(false);
    try {
      const url = new URL(text);
      if (url.origin !== window.location.origin) throw new Error('wrong site');
      const params = new URLSearchParams(url.hash.slice(1));
      const code = normalizeCode(params.get('join'));
      if (!CODE_PATTERN.test(code) || !['wifi', 'internet'].includes(params.get('mode') || '')) throw new Error('invalid code');
      if (params.get('mode') !== mode) { session.setError('Choose the same connection option as the receiver before scanning.'); return; }
      setInputCode(code); setToast('QR scanned. Connect to request permission.');
    } catch { session.setError('That is not a Droply pairing QR code from this site.'); }
  };
  const downloadZip = async () => {
    setZipping(true);
    try {
      const { default: JSZip } = await import('jszip');
      const zip = new JSZip();
      // Prefix batches if the same path was sent more than once.
      const used = new Set<string>();
      session.received.forEach((f, i) => { let path = f.path; if (used.has(path)) path = `batch-${i + 1}/${path}`; used.add(path); zip.file(path, f.blob); });
      const blob = await zip.generateAsync({ type: 'blob', compression: 'STORE' });
      const url = URL.createObjectURL(blob); const a = document.createElement('a'); a.href = url; a.download = 'droply-project.zip'; a.click(); setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch { session.setError('Could not build the ZIP. Download the files individually, or send a smaller batch.'); }
    finally { setZipping(false); }
  };

  return <>
    <header className="site-header"><a href="/" aria-label="Droply home"><Logo /></a><nav><a href="#how-it-works">How it works</a><button onClick={() => setHelp(true)} className="nav-help"><CircleHelp size={16} /> Help</button><span className="header-note"><span className="status-dot" /> No account. Just connect.</span></nav></header>

    <main>
      <section className="main-grid" aria-label="File sharing workspace">
        <div className="intro">
          <div className="eyebrow"><span /> SMALL DISTANCE. BIG POSSIBILITIES.</div>
          <h1>Your files.<br />Their device.<br /><span>Just like that.</span><svg className="headline-swoosh" width="226" height="17" viewBox="0 0 226 17" fill="none" aria-hidden="true"><path d="M3 11C63 1 145 1 222 8M19 15C87 8 152 8 196 11" stroke="currentColor" strokeWidth="3" strokeLinecap="round" /></svg></h1>
          <p className="intro-description">From a single photo to your next big project.<br className="desktop-break" /> Share straight between devices, with a scan.</p>
          <div className="intro-tags"><span><ShieldCheck size={15} /> Encrypted in transit</span><span><MonitorSmartphone size={15} /> Any device, same site</span></div>

          <div className="transfer-illustration" aria-hidden="true">
            <div className="orbit orbit-one" /><div className="orbit orbit-two" />
            <div className="floating-file code-file"><span className="file-fold" /><FileCode2 size={27} /><i /><i /></div>
            <div className="floating-file image-file"><FileImage size={29} /><span>weekend.jpg</span></div>
            <div className="device device-laptop"><div className="laptop-screen"><span /><Folder size={37} fill="currentColor" strokeWidth={1.2} /><i /></div><div className="laptop-base" /></div>
            <div className="transfer-trail"><span /><span /><span /><div><ArrowUpRight size={26} /></div><span /><span /></div>
            <div className="device device-phone"><div className="phone-camera" /><div className="phone-check"><Check size={25} strokeWidth={3} /></div><i /><i /></div>
            <div className="floating-label"><span className="status-dot" /> A little closer. A lot easier.</div>
            <Sparkles className="sparkle sparkle-one" size={20} /><Plus className="sparkle sparkle-two" size={18} />
          </div>
          <div className="privacy-note"><LockKeyhole size={15} /><span>Your files stay between you two.<br />No file storage on our servers.</span></div>
        </div>

        <div className="share-card">
          <div className="card-topline"><span>LET’S MAKE THE CONNECTION</span><span className={`server-status ${session.online ? '' : 'offline'}`}><span className="status-dot" />{session.online ? 'Ready to pair' : 'Connecting'}</span></div>
          <div className="role-tabs" role="tablist" aria-label="Choose transfer role">
            <button role="tab" aria-selected={role === 'receive'} className={role === 'receive' ? 'active' : ''} onClick={() => changeRole('receive')} disabled={session.sending || session.stage === 'creating' || session.stage === 'connecting'}><ArrowDownLeft size={19} /> Receive files</button>
            <button role="tab" aria-selected={role === 'send'} className={role === 'send' ? 'active' : ''} onClick={() => changeRole('send')} disabled={session.sending || session.stage === 'creating' || session.stage === 'connecting'}><ArrowUpRight size={19} /> Send files</button>
          </div>

          <div className="card-content">
            <div className="step-heading"><span className="step-number">{connected ? <Check size={15} /> : '1'}</span><div><h2>{connected ? 'You’re connected.' : role === 'receive' ? 'Make room for something good.' : 'Good things are meant to be shared.'}</h2><p>{connected ? 'Keep both tabs open while your files travel.' : 'First, choose how you’d like to connect.'}</p></div></div>
            {!connected && <div className="mode-options" role="radiogroup" aria-label="Connection method">
              {modes.map(({ id, title, description, Icon }) => <button key={id} role="radio" aria-checked={mode === id} className={`mode-option ${mode === id ? 'selected' : ''}`} onClick={() => { setMode(id); session.setError(''); }} disabled={busy}>
                <span className="mode-icon"><Icon size={21} /></span><span className="mode-title">{title}</span><span className="mode-description">{description}</span><span className="radio-dot">{mode === id && <span />}</span>
              </button>)}
            </div>}

            {session.error && <div className="alert" role="alert"><CircleHelp size={17} /><span>{session.error}</span><button aria-label="Dismiss message" onClick={() => session.setError('')}><X size={15} /></button></div>}

            {mode === 'bluetooth' && !busy ? <div className="bluetooth-info"><Bluetooth size={30} /><h3>A quick note on Bluetooth.</h3><p>Browsers can’t send files directly to another browser over Bluetooth. Use Wi-Fi / hotspot here, or use your device’s built-in Bluetooth file sharing where supported.</p><button className="primary full" onClick={() => setMode('wifi')}>Use Wi-Fi / hotspot <ArrowRight size={18} /></button></div>
            : connected ? <div className="connected-workspace">
              <div className="connection-banner"><span className="connection-pulse"><Radio size={19} /></span><div><strong>Secure device connection</strong><span>{mode === 'wifi' ? 'Wi-Fi / hotspot' : 'Internet'} · Pair check {session.verification}</span></div><ShieldCheck size={21} /></div>
              {role === 'send' ? <>
                <div className={`drop-zone ${dragging ? 'dragging' : ''} ${session.sending ? 'disabled' : ''}`} onDragOver={e => { e.preventDefault(); if (!session.sending) setDragging(true); }} onDragLeave={() => setDragging(false)} onDrop={onDrop}>
                  <span className="upload-icon"><Upload size={25} /></span><h3>Drop a little. Or a whole project.</h3><p>Drag files here, or choose from your device.</p>
                  <div className="file-buttons"><button className="secondary" onClick={() => fileInput.current?.click()} disabled={session.sending}><Plus size={16} /> Add files</button><button className="text-button" onClick={() => folderInput.current?.click()} disabled={session.sending}><Folder size={16} /> Choose folder</button></div>
                  <span className="limits">Any file type · 256 MB / file · 512 MB / batch</span>
                </div>
                <input ref={fileInput} type="file" multiple hidden onChange={onFileInput} />
                <input ref={folderInput} type="file" multiple hidden {...({ webkitdirectory: '', directory: '' } as object)} onChange={onFileInput} />
                {files.length > 0 && <div className="file-list" aria-label="Selected files">{files.map((f, i) => { const Icon = fileIcon(f.name); return <div className="file-row" key={`${fileMeta(f).path}-${i}`}><span className="file-type"><Icon size={19} /></span><div><strong title={fileMeta(f).path}>{fileMeta(f).path}</strong><span>{bytes(f.size)}</span></div><button className="icon-button" aria-label={`Remove ${f.name}`} disabled={session.sending} onClick={() => setFiles(old => old.filter((_, index) => index !== i))}><X size={16} /></button></div>; })}</div>}
                <button className="primary full" disabled={!files.length || session.sending} onClick={() => void session.send(files)}>{session.sending ? <><LoaderCircle size={18} className="spin" />{session.progress ? 'Sending your files…' : 'Waiting for receiver to accept…'}</> : <>Send {files.length ? `${files.length} file${files.length === 1 ? '' : 's'} · ${bytes(totalBytes)}` : 'files'} <ArrowUpRight size={19} /></>}</button>
              </> : <>
                {session.offer ? <div className="incoming-offer"><div className="small-icon"><ArrowDownToLine size={24} /></div><h3>A delivery for you.</h3><p>{session.offer.length} files · {bytes(session.offer.reduce((n, f) => n + f.size, 0))}</p><div className="offer-names">{session.offer.slice(0, 4).map(f => <span key={f.path}><File size={14} />{f.path}</span>)}{session.offer.length > 4 && <span>+ {session.offer.length - 4} more</span>}</div><div className="button-pair"><button className="secondary" onClick={() => session.acceptFiles(false)}>Decline</button><button className="primary" onClick={() => session.acceptFiles(true)}>Accept files <ArrowDown size={17} /></button></div></div> : (!session.progress || session.progress.phase === 'done') && <div className="waiting-files"><span className="upload-icon"><ArrowDownToLine size={26} /></span><h3>{session.received.length ? 'Ready for another round.' : 'Ready when they are.'}</h3><p>Your sender can now choose files or a project folder.<br />You’ll approve each batch before it arrives.</p></div>}
                <p className="memory-note">Files are held in this tab’s memory. Save your downloads before closing it.</p>
              </>}
              {session.progress && <div className={`progress-card ${session.progress.phase === 'done' ? 'finished' : ''}`} role="status"><div><strong>{session.progress.phase === 'done' ? <><CheckCheck size={17} /> All files delivered and verified</> : session.progress.phase === 'verifying' ? 'Checking file integrity…' : `${role === 'send' ? 'Sending' : 'Receiving'} ${session.progress.name}`}</strong><span>{session.progress.total === 0 ? (session.progress.phase === 'done' ? 100 : 0) : Math.floor(session.progress.bytes / session.progress.total * 100)}%</span></div><progress max={Math.max(1, session.progress.total)} value={session.progress.phase === 'done' ? Math.max(1, session.progress.total) : session.progress.bytes} /><span>{bytes(session.progress.bytes)} of {bytes(session.progress.total)} · SHA-256 integrity check</span></div>}
              <button className="end-session" onClick={session.reset}>End session{session.sending ? ' & cancel transfer' : ''} <X size={13} /></button>
            </div>
            : role === 'receive' ? <>
              <div className="section-divider" />
              <div className="step-heading second-step"><span className="step-number">2</span><div><h2>{busy && session.code ? 'Your invitation is ready.' : 'One code. Two connected devices.'}</h2><p>{busy && session.code ? 'Ask the sender to scan this QR on the same site.' : 'Create a private QR code for your sender.'}</p></div></div>
              {busy && session.code ? <>
                <div className="qr-pairing"><div className="qr-code"><QRCodeSVG value={joinLink} size={148} level="M" marginSize={1} title="Scan to request permission to send files" /><span className="qr-center"><ArrowRight size={14} /></span></div><div className="qr-details"><span className="mini-label">YOUR PAIRING CODE</span><button className="pairing-code" aria-label="Copy pairing code" onClick={() => void copy(session.code)}>{session.code.slice(0, 5)}<br />{session.code.slice(5)} <Copy size={14} /></button><span className="expiry"><span className="status-dot" />Expires in {Math.floor(remaining / 60)}:{String(remaining % 60).padStart(2, '0')}</span><button className="text-button" onClick={() => void copy(joinLink)}><Link2 size={14} /> Copy invite link</button></div></div>
                {session.request ? <div className="pair-request"><strong>{session.request.name} wants to connect</strong><p>Compare this number on both devices: <b>{session.request.verification}</b>. Only approve the person you expect.</p><div className="button-pair"><button className="secondary" onClick={() => void session.approve(false)}>Decline</button><button className="primary" onClick={() => void session.approve(true)}>Allow connection <Check size={16} /></button></div></div> : <div className="waiting-status"><LoaderCircle size={17} className="spin" />{session.stage === 'connecting' ? 'Connecting your devices…' : 'Waiting for your sender…'}</div>}
                {!session.relayAvailable && mode === 'internet' && <p className="setup-note">TURN isn’t configured on this server yet. Some mobile networks may not connect. See the deployment guide.</p>}
                <button className="end-session" onClick={session.reset}>Cancel invitation <X size={13} /></button>
              </> : <>
                <div className="qr-placeholder"><div className="placeholder-qr"><QrCode size={63} strokeWidth={1.25} /><span><Plus size={13} /></span></div><div><strong>A scan away from sharing.</strong><p>Your private QR code will appear here.<br />Only people you approve can send.</p></div><Sparkles size={19} className="placeholder-sparkle" /></div>
                <button className="primary full" disabled={!session.online || session.stage === 'creating'} onClick={() => void session.create(mode)}>{session.stage === 'creating' ? <LoaderCircle className="spin" size={19} /> : <QrCode size={19} />} Create receive code <ArrowRight size={18} /></button>
                <p className="card-footnote"><LockKeyhole size={13} /> Private session · Code expires in 15 minutes</p>
              </>}
            </> : <>
              <div className="section-divider" />
              <div className="step-heading second-step"><span className="step-number">2</span><div><h2>{busy ? 'A quick hello before you share.' : 'Find your other half.'}</h2><p>{busy ? 'Compare the pair check on both devices.' : 'Scan the receiver’s QR code, or enter their code.'}</p></div></div>
              {busy ? <div className="pending-approval"><span className="small-icon"><MonitorSmartphone size={26} /></span><span className="mini-label">PAIR CHECK</span><strong>{session.verification}</strong><p>{session.stage === 'connecting' ? 'Connecting securely…' : 'Waiting for the receiver to allow your connection.'}</p><LoaderCircle size={20} className="spin" /><button className="text-button" onClick={session.reset}>Cancel request</button></div> : <>
                <button className="scan-button" onClick={() => setScanner(true)}><span><ScanLine size={23} /></span><div><strong>Scan a QR code</strong><small>Use your device’s camera</small></div><ArrowUpRight size={20} /></button>
                <div className="or-divider"><span />or use a pairing code<span /></div>
                <form onSubmit={event => { event.preventDefault(); void session.join(normalizeCode(inputCode), mode, deviceName); }}>
                  <label className="field-label" htmlFor="pairing-input">Receiver’s code</label><div className="code-input-wrap"><QrCode size={18} /><input id="pairing-input" autoComplete="off" autoCapitalize="characters" spellCheck={false} placeholder="ABCDE FG234" maxLength={15} value={inputCode} onChange={event => setInputCode(event.target.value.toUpperCase())} /></div>
                  <label className="field-label" htmlFor="device-name">Your device name <span>visible to the receiver</span></label><input className="name-input" id="device-name" maxLength={40} value={deviceName} onChange={event => setDeviceName(event.target.value)} required />
                  <button type="submit" className="primary full" disabled={!session.online || !CODE_PATTERN.test(normalizeCode(inputCode))}>Request connection <ArrowRight size={18} /></button>
                </form>
                <p className="card-footnote"><ShieldCheck size={14} /> The receiver approves before you can send.</p>
              </>}
            </>}

            {session.received.length > 0 && <div className="downloads"><div className="downloads-heading"><h3>Your received files <span>{session.received.length}</span></h3><button className="text-button" disabled={zipping || (connected && session.progress !== null && session.progress.phase !== 'done')} onClick={() => void downloadZip()}>{zipping ? <LoaderCircle className="spin" size={14} /> : <FileArchive size={14} />} Save all as ZIP</button></div><div className="file-list">{session.received.map((f, i) => <div className="file-row" key={`${f.url}-${i}`}><span className="file-type received-type"><Check size={19} /></span><div><strong title={f.path}>{f.path}</strong><span>{bytes(f.size)} · Verified</span></div><a href={f.url} download={f.name} className="icon-button" aria-label={`Download ${f.name}`}><Download size={18} /></a></div>)}</div><button className="end-session" onClick={session.clearReceived} disabled={zipping || (connected && session.progress !== null && session.progress.phase !== 'done')}>Clear downloads from this tab <X size={13} /></button></div>}
          </div>
          <div className="card-bottom"><ShieldCheck size={15} /><span>A private connection. A simple handoff.</span><span className="tiny-lock"><LockKeyhole size={12} /></span></div>
        </div>
      </section>

      <section className="how-section" id="how-it-works"><div className="how-heading"><span className="eyebrow">LESS SETUP. MORE SHARING.</span><h2>Three little steps.<br />One less thing to worry about.</h2></div><div className="how-steps"><article><span className="how-number">01</span><div className="how-icon"><Wifi size={22} /></div><h3>Pick your connection</h3><p>Same Wi-Fi or miles apart?<br />Choose the option on both devices.</p></article><article><span className="how-number">02</span><div className="how-icon"><ScanLine size={22} /></div><h3>Scan & say hello</h3><p>The receiver creates a QR.<br />The sender scans. Both confirm.</p></article><article><span className="how-number">03</span><div className="how-icon"><Folder size={22} /></div><h3>Let your files fly</h3><p>Choose files or a whole project.<br />Accept, transfer, and save. Done.</p></article></div></section>
      <section className="bottom-banner"><span className="banner-icon"><Globe2 size={25} /></span><p>Different devices. <strong>Same little magic.</strong></p><span>Photos, videos, documents, code. Make the handoff easy.</span><ArrowUpRight size={23} /></section>
    </main>
    <footer><Logo small /><span>Made for the things you want to pass along.</span><button onClick={() => setHelp(true)}><ShieldCheck size={14} /> Privacy & connection guide</button></footer>
    {toast && <div className="toast" role="status"><Check size={17} />{toast}</div>}
    {scanner && <QrScanner onScan={scanned} onClose={() => setScanner(false)} />}
    {help && <div className="modal-backdrop" onClick={() => setHelp(false)}><section className="help-modal" role="dialog" aria-modal="true" aria-labelledby="help-title" onClick={e => e.stopPropagation()} onKeyDown={e => { if (e.key === 'Escape') setHelp(false); }}><button className="icon-button modal-close" onClick={() => setHelp(false)} aria-label="Close help" autoFocus><X size={20} /></button><span className="small-icon"><CircleHelp size={24} /></span><h2 id="help-title">A smoother little handoff.</h2><div className="help-items"><article><Wifi size={21} /><div><h3>Wi-Fi / hotspot</h3><p>Connect both devices to the same router or hotspot. Open the same site address on both. The app cannot enable Wi-Fi or select your physical network. Isolated guest Wi-Fi may block transfers.</p></div></article><article><Signal size={21} /><div><h3>Mobile internet</h3><p>Works across networks using WebRTC. The server operator should configure TURN for networks that block direct connections. Internet data charges can apply.</p></div></article><article><Bluetooth size={21} /><div><h3>Bluetooth</h3><p>General browser-to-browser Bluetooth file transfer is unavailable. Use Wi-Fi / hotspot here, or native Bluetooth sharing supported by your operating system.</p></div></article><article><LockKeyhole size={21} /><div><h3>Your files & privacy</h3><p>File bytes travel in encrypted WebRTC channels. TURN may relay encrypted traffic. The server handles pairing metadata, not file storage. Pair only with someone you trust and save downloads before closing the tab.</p></div></article><article><Folder size={21} /><div><h3>Sharing a project</h3><p>Choose a folder in a supported browser, or ZIP it first. Folder paths are preserved in “Save all as ZIP.” Limit: 200 files, 256 MB per file, 512 MB per batch. Files use browser memory; smaller batches work better on phones.</p></div></article></div><button className="primary full" onClick={() => setHelp(false)}>Got it <Check size={17} /></button></section></div>}
  </>;
}
