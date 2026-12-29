'use client';

import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { ArrowRight, Bell, Camera, Check, ChevronLeft, ChevronRight, Download, FileText, LockKeyhole, Printer, QrCode, Settings, ShieldCheck, Upload, X } from 'lucide-react';
import { LocalPageView } from '../components/local-page';
import { localDocument, prepareDocument, type LocalPage } from '../lib/local-document';
import { isPdfName, isPresentationName, normalizePrintFile, printFileError, printFileTypes } from '../lib/print-limits.mjs';
import { usePrintTransfer } from '../lib/use-print-transfer';
import { QrScanner } from '../components/qr-scanner';
import { AccountForm, type AuthMode, GoogleLink, OfficeMembers, ProfileForm, ProfileSummary } from '../components/shop-account';
import { PrintReports } from '../components/print-reports';
import { preparePrintOutput } from '../lib/print-output';
import { pairStation, sendToPrinter, usePrinterConnection } from '../lib/printer-connection';
import { PrinterGuide } from '../components/printer-guide';
import { asciiDigits, LanguageSelect, useLanguage } from '../lib/language';
import { brandIcon, brandName } from '../lib/brand.mjs';
import { account, api, type Account, type Job, type Profile, type ProfileState, type Shop, jobFiles, labels, money, pageNumbers, paperSizes, samePrintFile, shopLink } from '../lib/print-client';
import { NearbyShops } from '../components/nearby-shops';
import { ImageEditor } from '../components/image-editor';
import { createIdSheet } from '../lib/scan-image';
import { ShopQR } from '../components/shop-qr';
import { deviceLocation, type Coordinates } from '../lib/location';

const active = (job: Job) => ['draft', 'pending', 'printing'].includes(job.status);
const roleLabels = { customer: 'Customer', shop: 'Shop dashboard' } as const;
type Role = keyof typeof roleLabels;
const dashboardViews = { queue: 'Print queue', reports: 'Print reports', profile: 'Shop profile' } as const;
type DashboardView = keyof typeof dashboardViews;
type DraftAttempt = { file: File; requestKey: string; pages?: number | null };
type UploadLayout = 'separate' | 'sheet';
function Permission({ allowed, disabled, onChange }: { allowed: boolean; disabled?: boolean; onChange: (value: boolean) => void }) {
  const { t } = useLanguage();
  return <label className={`permission ${allowed ? 'allowed' : ''}`}><input type="checkbox" checked={allowed} disabled={disabled} onChange={e => onChange(e.target.checked)} /><span><strong>{t("Allow shop to edit & download")}</strong><small>{allowed ? t("The shop can save the original and edit it in any app.") : t("The shop receives your file for printing. This switch controls the app’s download and edit button.")}</small></span><LockKeyhole size={19} /></label>;
}
function Preview({ job }: { job: Job }) {
  const { t, digits, errorText } = useLanguage();
  const available = localDocument(job.id);
  const [page, setPage] = useState(1), [preview, setPreview] = useState<LocalPage | null>(null), [error, setError] = useState(''), [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setPreview(null); setError('');
    if (!available) return;
    available.page(page).then(value => { if (!controller.signal.aborted) setPreview(value); }).catch(e => { if (!controller.signal.aborted) setError(e.message); });
    return () => controller.abort();
  }, [job.id, job.received, available, page, retry]);
  return <div className="document-preview"><div className="preview-bar"><span><FileText size={15} /> {t("Document preview")}</span><div><button className="icon-button" aria-label={t("Previous page")} disabled={page <= 1} onClick={() => setPage(n => n - 1)}><ChevronLeft size={17} /></button><span>{digits(page)} / {digits(job.pages)}</span><button className="icon-button" aria-label={t("Next page")} disabled={page >= (job.pages ?? 1)} onClick={() => setPage(n => n + 1)}><ChevronRight size={17} /></button></div></div><div className="paper-stage">{preview ? <LocalPageView page={preview} alt={t('Page {page} of {name}', { page, name: job.name })} grayscale={job.settings.colour === 'bw'} /> : error ? <div className="preview-message">{errorText(error)}<button className="secondary" onClick={() => setRetry(n => n + 1)}>{t("Retry preview")}</button></div> : <span className="muted">{t("Preparing preview…")}</span>}</div><p className="preview-note"><LockKeyhole size={13} /> {t('Local preview · download button {state}', { state: t(job.allowEdit ? 'allowed by customer' : 'locked') })}</p></div>;
}

export default function Home() {
  const { t, language, digits, errorText } = useLanguage();
  const [guideOpen, setGuideOpen] = useState(false);
  const [role, setRole] = useState<Role>('customer');
  const roleTabs = useRef<HTMLDivElement>(null);
  const [owned, setOwned] = useState<Profile | null>(null), [shop, setShop] = useState<Shop | null>(null);
  const [code, setCode] = useState('');
  const [identity, setIdentity] = useState<Account | null>(null), [authMode, setAuthMode] = useState<AuthMode>('login');
  const [authMessage, setAuthMessage] = useState('');
  const [authLink, setAuthLink] = useState<{ mode: 'verify' | 'reset'; token: string } | null>(null);
  const [dashboardView, setDashboardView] = useState<DashboardView>('queue');
  const [offices, setOffices] = useState<Shop[]>([]), [officeInvite, setOfficeInvite] = useState(''), [editingProfile, setEditingProfile] = useState(false);
  const [returnShop, setReturnShop] = useState('');
  const [googleLocation, setGoogleLocation] = useState<Coordinates | null>(null);
  const [locationAttempted, setLocationAttempted] = useState(false);
  const [googleLocating, setGoogleLocating] = useState(false);
  const showAccount = role === 'shop' && (!identity?.email || !!authLink);
  const showPrinterSetup = role === 'shop' && !showAccount && !officeInvite && !returnShop;
  const showGuide = showPrinterSetup && guideOpen;
  const [pairingCode, setPairingCode] = useState('');
  const automaticReady = !!(owned?.open && owned.stationOnline && owned.printerSizes.length);
  const [printStatus, setPrintStatus] = useState('');
  const printing = useRef<AbortController | null>(null);
  const [pageLimit, setPageLimit] = useState(5);
  const { key: printerKey, printer, disconnect: disconnectPrinter } = usePrinterConnection(role === 'shop' && !!owned && !owned.stationPaired);
  const [job, setJob] = useState<Job | null>(null), [jobs, setJobs] = useState<Job[]>([]), [selected, setSelected] = useState('');
  const previousQueueSelection = useRef<Job | undefined>(undefined);
  const [files, setFiles] = useState<File[]>([]), [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('');
  const [uploadKind, setUploadKind] = useState<'documents' | 'id'>('documents');
  const [idSides, setIdSides] = useState<{ front?: File; back?: File }>({});
  const [idSheet, setIdSheet] = useState<{ front: File; back: File; sheet: File } | null>(null);
  const [imageEdit, setImageEdit] = useState<{ file: File; target: 'scan' | 'front' | 'back' } | null>(null);
  const scanInput = useRef<HTMLInputElement>(null);
  const [layout, setLayout] = useState<UploadLayout>('separate');
  const [batch, setBatch] = useState<Job[]>([]);
  const [batchFiles, setBatchFiles] = useState(new Map<string, File[]>());
  const [batchSent, setBatchSent] = useState(false);
  const [paper, setPaper] = useState('A4');
  const [uploadPhase, setUploadPhase] = useState<'checking' | 'opening' | null>(null);
  const [colour, setColour] = useState<'bw' | 'colour'>('bw'), [sides, setSides] = useState<'single' | 'double'>('single'), [range, setRange] = useState('all'), [copies, setCopies] = useState(1), [allowEdit, setAllowEdit] = useState(false);
  const [scanner, setScanner] = useState(false), [invite, setInvite] = useState(''), [notification, setNotification] = useState(false), [loaded, setLoaded] = useState(false);
  const input = useRef<HTMLInputElement>(null), seen = useRef(new Set<string>());
  const scanButton = useRef<HTMLButtonElement>(null), codeInput = useRef<HTMLInputElement>(null);
  const jobRevision = useRef(0), queueRevision = useRef(0);
  const googleFlow = useRef<{ result: string; hash: string } | null>(null);
  const translateNow = useRef(t);
  translateNow.current = t;
  const draftAttempt = useRef<{ shopCode: string; paper: string; layout: UploadLayout; entries: DraftAttempt[] } | null>(null);
  const combined = !!job?.sheetFiles?.length;
  const sending = role === 'customer' ? job ? [job] : batch : [];
  const selectedFiles = job && files.length ? new Map([[job.id, files]]) : batchFiles;
  const transfer = usePrintTransfer(role === 'shop' && owned?.open && !owned.stationPaired ? owned : null, sending, selectedFiles, role === 'shop' ? jobs : [], identity?.email ?? null);
  const visibleJobs = jobs.filter(item => item.status !== 'draft');
  const queueSelection = visibleJobs.find(j => j.id === selected);
  const picked = queueSelection || visibleJobs.find(j => j.status === 'pending') || visibleJobs.find(j => j.status === 'printing') || visibleJobs.at(-1);
  const pending = jobs.filter(j => j.status === 'pending').length;
  function applyProfile(profile: ProfileState) {
    setOwned(profile.counter);
    setOffices(profile.offices);
  }
  useEffect(() => {
    let stop = false;
    const accountResult = new URLSearchParams(location.search);
    const googleResult = accountResult.get('account') || googleFlow.current?.result;
    let hash = location.hash;
    if (googleResult) {
      const saved = sessionStorage.getItem('scaprin-google-return');
      sessionStorage.removeItem('scaprin-google-return');
      if (saved?.startsWith('#')) hash = saved;
      if (googleFlow.current) hash = googleFlow.current.hash;
      googleFlow.current = { result: googleResult, hash };
      if (googleResult === 'google_link') setError('Log in with your password, then link Google from your account.');
      else if (googleResult !== 'google_ok' && googleResult !== 'google_new') setError('Google sign-in could not finish. Please try again.');
      history.replaceState(null, '', location.pathname + hash);
    }
    const route = new URLSearchParams(hash.slice(1));
    const scanned = route.get('shop');
    const invitation = route.get('invite');
    function followAccountLink(route: URLSearchParams) {
      const action = route.get('action'), token = route.get('token');
      if ((action !== 'verify' && action !== 'reset') || !token) return false;
      setAuthLink({ mode: action, token });
      setAuthMode(action);
      setAuthMessage('');
      setRole('shop');
      return true;
    }
    followAccountLink(route);
    const dashboard = accountResult.has('dashboard') || (!!googleResult && !hash) || sessionStorage.getItem('scaprin-dashboard') === 'true';
    let savedJob: Job | null = null;
    let savedBatch: { jobs: Job[]; sent: boolean } | null = null;
    try { savedJob = JSON.parse(sessionStorage.getItem('droply-job') || 'null'); } catch {}
    try { savedBatch = JSON.parse(sessionStorage.getItem('scaprin-batch') || 'null'); } catch {}
    const initial = scanned || (dashboard || invitation ? '' : savedJob?.shopCode || savedBatch?.jobs[0]?.shopCode || '');
    if (initial) {
      setCode(initial);
      if (savedJob?.shopCode === initial) setJob(savedJob);
      else if (savedBatch?.jobs[0]?.shopCode === initial) { setBatch(savedBatch.jobs); setBatchSent(savedBatch.sent); }
    }
    if (invitation) setOfficeInvite(invitation);
    if (invitation || (dashboard && !scanned)) setRole('shop');
    setLoaded(true);
    void account().then(async state => {
      if (stop) return;
      setIdentity(state);
      if (state.email) {
        const profile = await api<ProfileState>('profile');
        if (!stop) {
          applyProfile(profile);
          if (googleResult === 'google_new' && !profile.counter && dashboard && !invitation && !scanned) {
            setLocationAttempted(true);
            if (sessionStorage.getItem('scaprin-location-prompt') !== state.email) {
              sessionStorage.setItem('scaprin-location-prompt', state.email);
              setGoogleLocating(true);
              void deviceLocation().then(value => { if (!stop) setGoogleLocation(value); }).catch(() => {}).finally(() => { if (!stop) setGoogleLocating(false); });
            }
          }
        }
      }
      if (initial && !stop) await connectToShop(initial);
    }).catch(error => { if (!stop) setError(error.message); });
    function followLink() {
      const route = new URLSearchParams(location.hash.slice(1));
      const invitation = route.get('invite');
      const scanned = route.get('shop');
      setError('');
      if (followAccountLink(route)) return;
      setOfficeInvite(invitation || '');
      if (invitation) {
        setRole('shop');
      } else if (scanned) {
        setRole('customer');
        setCode(scanned);
        setShop(null);
        void connectToShop(scanned).catch(error => { if (!stop) setError(error.message); });
      } else {
        resetCustomer(true);
      }
    }
    window.addEventListener('hashchange', followLink);
    return () => { stop = true; window.removeEventListener('hashchange', followLink); };
  }, []);
  useEffect(() => {
    if (owned) setInvite(shopLink(location.origin, owned.code));
    else setInvite('');
  }, [owned?.code]);
  useEffect(() => {
    if (loaded) sessionStorage.setItem('scaprin-dashboard', String(role === 'shop'));
  }, [role, loaded]);
  useEffect(() => { if (loaded) { if (job) sessionStorage.setItem('droply-job', JSON.stringify(job)); else sessionStorage.removeItem('droply-job'); } }, [job, loaded]);
  useEffect(() => {
    if (!loaded) return;
    if (batch.length) sessionStorage.setItem('scaprin-batch', JSON.stringify({ jobs: batch, sent: batchSent }));
    else sessionStorage.removeItem('scaprin-batch');
  }, [batch, batchSent, loaded]);
  useEffect(() => {
    if (role !== 'shop' || !owned?.open) return;
    let stopped = false, timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      const revision = queueRevision.current;
      try {
        const list = await api<Job[]>(`shops/${owned.code}/jobs`);
        if (stopped) return;
        if (revision !== queueRevision.current) { timer = setTimeout(poll, 850); return; }
        for (const item of list) if (item.status === 'pending' && !seen.current.has(item.id)) {
          setNotice(`New print request ${item.code}.`);
          if ('Notification' in window && Notification.permission === 'granted') new Notification(translateNow.current('{brand} · New print request', { brand: brandName }), { body: `${item.code} · ${item.name}` });
        }
        seen.current = new Set(list.filter(j => j.status === 'pending').map(j => j.id)); setJobs(list);
      } catch (e) { if (!stopped) { setError((e as Error).message); if ((e as Error & { status?: number }).status === 401) { setOwned(null); setJobs([]); void account().then(setIdentity).catch(() => {}); } } }
      if (!stopped) timer = setTimeout(poll, 850);
    };
    void poll(); return () => { stopped = true; clearTimeout(timer); };
  }, [owned?.code, owned?.open, owned?.autoPrint, role]);
  useEffect(() => {
    if (role !== 'shop' || !owned?.code) return;
    let stopped = false, timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      const revision = queueRevision.current;
      try {
        const { counter } = await api<ProfileState>('profile');
        if (!stopped && revision === queueRevision.current && counter) setOwned(previous => previous?.code === counter.code ? {
          ...previous, stationOnline: counter.stationOnline, stationPaired: counter.stationPaired,
          printerSizes: counter.printerSizes, paperSizes: counter.paperSizes, autoPrint: counter.autoPrint, autoPageLimit: counter.autoPageLimit,
        } : previous);
      } catch { /* Queue and actions surface errors for the operator. */ }
      if (!stopped) timer = setTimeout(poll, 3000);
    };
    void poll();
    return () => { stopped = true; clearTimeout(timer); };
  }, [owned?.code, role]);
  useEffect(() => {
    if (!job || !active(job)) return;
    let stopped = false, timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      const revision = jobRevision.current;
      try { const next = await api<Job>(`jobs/${job.id}`, job.token); if (!stopped && revision === jobRevision.current) setJob(old => old?.id === next.id ? { ...next, token: old.token } : old); }
      catch (e) { if (!stopped) { setError((e as Error).message); if ([403, 404, 410].includes((e as Error & { status?: number }).status || 0)) setJob(old => old?.id === job.id ? { ...old, status: 'expired' } : old); } }
      if (!stopped) timer = setTimeout(poll, 850);
    };
    timer = setTimeout(poll, 650); return () => { stopped = true; clearTimeout(timer); };
  }, [job?.id, job?.token, job?.status]);
  useEffect(() => { if (job && !active(job)) setFiles([]); }, [job?.status]);
  const batchKey = batch.filter(active).map(item => item.id).join(':');
  useEffect(() => {
    if (!batchKey) return;
    let stopped = false, timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      const revision = jobRevision.current;
      const updates = await Promise.all(batch.filter(active).map(async item => {
        try { return { ...await api<Job>(`jobs/${item.id}`, item.token), token: item.token }; }
        catch (error) {
          if ([403, 404, 410].includes((error as { status: number }).status)) return { ...item, status: 'expired' as const };
          return item;
        }
      }));
      if (stopped) return;
      if (revision === jobRevision.current) setBatch(previous => previous.map(item => updates.find(next => next.id === item.id) || item));
      timer = setTimeout(poll, 900);
    };
    timer = setTimeout(poll, 650);
    return () => { stopped = true; clearTimeout(timer); };
  }, [batchKey]);
  useEffect(() => {
    const previous = previousQueueSelection.current;
    previousQueueSelection.current = queueSelection;
    if (previous && queueSelection && previous.id === queueSelection.id && active(previous) && !active(queueSelection)) {
      setSelected(id => id === queueSelection.id ? '' : id);
    }
  }, [queueSelection]);
  useEffect(() => {
    document.title = role === 'shop' && pending
      ? t('({count}) Print requests · {brand}', { count: pending, brand: brandName })
      : t('{brand} · Scan to Print', { brand: brandName });
  }, [role, pending, t]);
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
  async function connectToShop(value: string) {
    const shopCode = asciiDigits(value.trim()).toUpperCase();
    if (!/^[A-F0-9]{10}$/.test(shopCode)) throw new Error('Enter a valid shop or office code.');
    try {
      const next = await api<Shop>(`shops/${shopCode}`);
      setShop(next);
      setJob(previous => previous?.shopCode === shopCode ? previous : null);
      setBatch(previous => previous[0]?.shopCode === shopCode ? previous : []);
      setPaper(next.paperSizes.includes(next.paper) ? next.paper : next.paperSizes[0] || next.paper);
      setReturnShop('');
      setCode(shopCode);
      return true;
    } catch (error) {
      if ((error as { status?: number }).status === 401) {
        setReturnShop(shopCode);
        history.replaceState(null, '', `/#shop=${shopCode}`);
      }
      throw error;
    }
  }

  function changeAuthMode(mode: AuthMode) {
    if (authLink) history.replaceState(null, '', location.pathname + location.search);
    setAuthLink(null);
    setAuthMode(mode);
    setAuthMessage('');
    setError('');
  }

  async function authenticate(mode: AuthMode, details: object) {
    setAuthMessage('');
    const state = await account(mode, { ...details, ...(authLink?.mode === mode ? { token: authLink.token } : {}) });
    setIdentity(state);
    if (mode === 'register' || mode === 'forgot') {
      setAuthMessage(mode === 'register' ? 'Check your email for the verification link.'
        : 'If the address has a password account, check your email for a reset link.');
      return;
    }
    if (mode === 'verify' || mode === 'reset') changeAuthMode('login');
    if (mode === 'reset') {
      if (state.email) setIdentity(await account('logout'));
      setAuthMessage('Password updated. Log in with your new password.');
      return;
    }
    applyProfile(await api<ProfileState>('profile'));
    if (returnShop && !officeInvite) {
      const where = returnShop;
      setRole('customer');
      await connectToShop(where);
    }
  }

  function resetCustomer(home: boolean) {
    jobRevision.current++;
    setJob(null);
    setFiles([]);
    setLayout('separate');
    setUploadKind('documents');
    setIdSides({});
    setIdSheet(null);
    setImageEdit(null);
    setBatch([]);
    setBatchFiles(new Map());
    setBatchSent(false);
    setError('');
    setNotice('');
    draftAttempt.current = null;
    if (input.current) input.current.value = '';
    if (home) {
      setShop(null);
      setCode('');
      setReturnShop('');
      setOfficeInvite('');
      setRole('customer');
      history.replaceState(null, '', location.pathname);
    }
  }

  async function changeCustomerFile(item: Job, keepSelection: boolean) {
    if (busy) return;
    await perform(async () => {
      if (item.status === 'draft' || item.status === 'pending') {
        try {
          await api(`jobs/${item.id}/action`, item.token, { action: 'cancel' });
        } catch (error) {
          if ((error as { status?: number }).status !== 409) throw error;
          const current = await api<Job>(`jobs/${item.id}`, item.token);
          if (current.status === 'printing') {
            updateJob(current);
            throw new Error('This request is already printing. Upload the replacement as a new request.');
          }
          if (active(current)) throw error;
        }
      }
      resetCustomer(false);
      if (keepSelection) {
        setUploadKind(uploadKind);
        setIdSides(idSides);
        setIdSheet(idSheet);
        setFiles(files);
        setPaper(item.paper);
        setLayout(item.sheetFiles?.length ? 'sheet' : 'separate');
      }
    });
  }

  async function shopAction(item: Job, action: 'approve' | 'retry' | 'reject') {
    if (!owned || printing.current || busy) return;
    if (action === 'retry' && item.dispatchState !== 'failed' &&
      !window.confirm(t('Check the Windows print queue before printing again. Continue?'))) return;
    await perform(async () => {
      if (action === 'reject') {
        await updateQueue(item, action);
        return;
      }
      if (owned.stationPaired) {
        await updateQueue(item, action);
        setNotice('Request approved. Scaprin Print will send it to the assigned printer.');
        return;
      }
      if (!printerKey || !printer) throw new Error('Connect a physical printer in the dashboard first.');
      const controller = new AbortController();
      printing.current = controller;
      setPrintStatus(`Preparing request ${item.code}…`);
      try {
        const output = await preparePrintOutput(item, controller.signal);
        controller.signal.throwIfAborted();
        const { dispatch } = await updateQueue(item, action);
        if (!dispatch) throw new Error('Could not obtain the print dispatch.');
        setSelected(item.id);
        setPrintStatus(`Sending request ${item.code} to ${printer}…`);
        try {
          const destination = await sendToPrinter(printerKey, {
            ...output, id: dispatch.id, requestId: item.id, ticket: dispatch.token,
          }, controller.signal);
          setNotice(`Request ${item.code} was queued on ${destination}.`);
        } catch (error) {
          await api(`jobs/${item.id}/dispatch`, dispatch.token, { state: 'unconfirmed' }).catch(() => {});
          throw error;
        }
      } finally {
        if (printing.current === controller) printing.current = null;
        setPrintStatus('');
      }
    });
  }

  async function updateQueue(item: Job, action: string) {
    queueRevision.current++;
    try {
      const next = await api<Job>(`jobs/${item.id}/action`, undefined, { action });
      setJobs(old => old.map(j => j.id === item.id ? next : j));
      if (action === 'reject') setSelected(id => id === item.id ? '' : id);
      return next;
    } finally {
      queueRevision.current++;
    }
  }

  useEffect(() => {
    if (role === 'shop' && owned?.open) return;
    printing.current?.abort();
  }, [role, owned?.open]);
  async function download(item: Job) {
    if (!owned) return;
    await perform(async () => {
      if (!item.allowEdit) throw new Error('The customer has not allowed editing or downloading.');
      if (owned.stationPaired) {
        await updateQueue(item, 'download');
        setNotice('Choose where to save the original on the Windows print computer.');
        return;
      }
      const local = localDocument(item.id);
      if (!local) throw new Error('File is not in this browser. Ask the customer to transfer it again.');
      let original = local.files[0];
      if (local.files.length > 1) {
        const { default: JSZip } = await import('jszip');
        const archive = new JSZip();
        for (const [index, file] of local.files.entries()) archive.file(`${index + 1}-${file.name}`, await file.arrayBuffer());
        original = new File([await archive.generateAsync({ type: 'blob' })], `Scaprin ${item.code}.zip`);
      }
      const url = URL.createObjectURL(original); const a = document.createElement('a'); a.href = url; a.download = original.name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
      setNotice('Original downloaded. Open it in your preferred app. Delete your local copy when finished.');
    });
  }
  function chooseFiles(selection: File[]) {
    const values: File[] = selection.map(normalizePrintFile);
    if (busy) return;
    if (!values.length) return;
    const invalid = values.map(printFileError).find(Boolean);
    if (invalid) { setError(invalid); return; }
    if (job) {
      const remaining = [...values];
      const ordered: File[] = [];
      for (const expected of jobFiles(job)) {
        const index = remaining.findIndex(file => samePrintFile(file, expected));
        if (index < 0) break;
        ordered.push(remaining.splice(index, 1)[0]);
      }
      if (remaining.length || ordered.length !== jobFiles(job).length) {
        setError(combined ? 'Select the same files again to transfer them to the shop.' : 'Select the same document, or cancel this request to choose another file.');
        return;
      }
      setFiles(ordered);
    } else {
      const selected = [...files];
      for (const value of values) {
        if (!selected.some(file => samePrintFile(file, value) && file.lastModified === value.lastModified)) selected.push(value);
      }
      if (selected.length > 8) { setError('Choose up to 8 files at a time.'); return; }
      setFiles(selected);
    }
    setError('');
  }
  async function openPrintSettings() {
    if (!shop || busy) return;
    const shopCode = shop.code;
    const idCard = uploadKind === 'id';
    const jobPaper = idCard ? 'A4' : paper;
    if (!shop.open || !shop.paperSizes.includes(jobPaper)) return;
    await perform(async () => {
      let uploadFiles = files;
      setUploadPhase('checking');
      try {
        if (idCard) {
          const { front, back } = idSides;
          if (!front || !back) throw new Error('Choose both sides of the ID card.');
          const sheet = idSheet?.front === front && idSheet.back === back ? idSheet.sheet : await createIdSheet(front, back);
          setIdSheet({ front, back, sheet });
          uploadFiles = [sheet];
        }
        if (!uploadFiles.length) return;
        const jobLayout = idCard ? 'separate' : layout;
        const together = uploadFiles.length > 1 && jobLayout === 'sheet';
        if (!window.isSecureContext || !window.crypto?.subtle) throw new Error('Device-to-device transfer requires HTTPS. Open this site using its HTTPS address.');
        const previous = draftAttempt.current;
        const attempt = previous?.shopCode === shopCode && previous.paper === jobPaper && previous.layout === jobLayout && previous.entries.length === uploadFiles.length && previous.entries.every((entry, index) => entry.file === uploadFiles[index])
          ? previous
          : { shopCode, paper: jobPaper, layout: jobLayout, entries: uploadFiles.map(file => ({ file, requestKey: crypto.randomUUID() } as DraftAttempt)) };
        draftAttempt.current = attempt;
        for (const entry of together ? [] : attempt.entries) {
          if (entry.pages !== undefined) continue;
          if (isPdfName(entry.file.name) || isPresentationName(entry.file.name)) {
            entry.pages = null;
          } else {
            setUploadPhase('checking');
            const document = await prepareDocument(entry.file);
            entry.pages = document.pages;
            document.dispose();
          }
        }
        setUploadPhase('opening');
        const details = attempt.entries.map(({ file, pages, requestKey }) => ({ name: file.name, size: file.size, pages, requestKey }));
        const opened = together || details.length === 1
          ? [await api<Job>(`shops/${shopCode}/jobs`, undefined, together
              ? { sheetFiles: details.map(({ name, size }) => ({ name, size })), requestKey: details[0].requestKey, paper: jobPaper }
              : { ...details[0], paper: jobPaper })]
          : await api<Job[]>(`shops/${shopCode}/batch`, undefined, { files: details, paper: jobPaper });
        draftAttempt.current = null;
        if (opened.length === 1) {
          setFiles(uploadFiles);
          setJob(opened[0]);
        } else {
          setBatch(opened);
          setBatchFiles(new Map(opened.map((item, index) => [item.id, [uploadFiles[index]]])));
        }
        const [next] = opened;
        setColour(next.settings.colour);
        setSides(idCard ? 'single' : next.settings.sides);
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
  const fixedSheet = combined || uploadKind === 'id';
  const pageRange = fixedSheet || range.trim() === 'সব' ? 'all' : asciiDigits(range.trim());
  const estimatedPages = job?.pages ? pageNumbers(pageRange, job.pages).length : 0;
  const estimated = estimatedPages * copies * (colour === 'bw' ? shop?.bw || 0 : shop?.colour || 0);
  const batchPages = batch.reduce((sum, item) => sum + (item.pages || 0), 0);
  const batchInSettings = batch.length > 0 && !batchSent && batch.every(item => item.status === 'draft');
  const step = batch.length ? batchInSettings ? 2 : 3 : !job ? 1 : job.status === 'draft' ? 2 : 3;
  const showUpload = role === 'customer' && shop && !job && !batch.length;
  useEffect(() => {
    if (!showUpload || !shop) return;
    let stopped = false, timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const current = await api<Shop>(`shops/${shop.code}`);
        if (!stopped) setShop(previous => previous?.code === current.code ? current : previous);
      } catch { /* The customer's next action will surface any connection error. */ }
      if (!stopped) timer = setTimeout(poll, 5000);
    };
    timer = setTimeout(poll, 5000);
    return () => { stopped = true; clearTimeout(timer); };
  }, [!!showUpload, shop?.code]);
  const errorAlert = error && <div className="alert" role="alert"><span>{errorText(error)}</span><button aria-label={t("Dismiss error")} className="icon-button" onClick={() => setError('')}><X size={16} /></button></div>;

  const roleSwitchDisabled = !loaded || !!uploadPhase;
  function switchRole(next: Role) {
    setRole(next);
    setError('');
  }
  function handleRoleKeys(event: KeyboardEvent<HTMLButtonElement>) {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const next = event.key === 'Home' ? 'customer' : event.key === 'End' ? 'shop' : role === 'customer' ? 'shop' : 'customer';
    switchRole(next);
    roleTabs.current?.querySelector<HTMLButtonElement>(`#${next}-tab`)?.focus();
  }
  function openAuth(mode: 'login' | 'register') {
    setGuideOpen(false);
    changeAuthMode(mode);
    switchRole('shop');
  }
  const saveProfile = (data: object) => void perform(async () => {
    const profile = await api<Profile>('profile', undefined, data);
    if (owned?.kind !== profile.kind) { queueRevision.current++; setJobs([]); seen.current.clear(); }
    setOwned(profile);
    setGoogleLocation(null);
    setEditingProfile(false);
  });
  const counterSettings = (data: { open?: boolean; autoPrint?: boolean; autoPageLimit?: number; disconnect?: boolean }) => void perform(async () => {
    queueRevision.current++;
    try {
      const next = await api<Profile>('profile/settings', undefined, data);
      if (!next.open) { setJobs([]); seen.current.clear(); }
      if (data.disconnect) setPairingCode('');
      setOwned(next);
    } finally {
      queueRevision.current++;
    }
  });
  const connectPrinter = () => void perform(async () => {
    const pairing = await api<{ ticket: string; name: string }>('profile/station', undefined, {});
    setPairingCode('');
    await pairStation(pairing);
    disconnectPrinter();
    applyProfile(await api<ProfileState>('profile'));
  });
  function changeBatchFile(item: Job, value?: File) {
    if (!value) return;
    value = normalizePrintFile(value);
    const invalid = printFileError(value);
    if (invalid || value.name !== item.name || value.size !== item.size) {
      setError(invalid || 'Select the same document, or cancel this request to choose another file.');
      return;
    }
    setError('');
    setBatchFiles(previous => new Map(previous).set(item.id, [value]));
    setTimeout(() => transfer.retry(item.id), 100);
  }
  function submitBatch() {
    if (!shop) return;
    void perform(async () => {
      jobRevision.current++;
      const sent = await api<Job[]>(`shops/${shop.code}/batch/submit`, undefined, {
        jobs: batch.map(item => ({ id: item.id, token: item.token })), colour, sides, range: 'all', copies, allowEdit,
      });
      setBatch(previous => sent.map(item => ({ ...item, token: previous.find(old => old.id === item.id)?.token })));
      setBatchSent(true);
    });
  }
  function cancelBatch() {
    void perform(async () => {
      jobRevision.current++;
      const results = await Promise.allSettled(batch.filter(item => ['draft', 'pending'].includes(item.status)).map(item =>
        api<Job>(`jobs/${item.id}/action`, item.token, { action: 'cancel' })));
      const updated = batch.map(item => {
        const result = results.find(result => result.status === 'fulfilled' && result.value.id === item.id);
        return result?.status === 'fulfilled' ? { ...result.value, token: item.token } : item;
      });
      if (updated.every(item => item.status === 'cancelled')) {
        resetCustomer(false);
        if (batchInSettings) setFiles(batch.flatMap(item => batchFiles.get(item.id) || []));
      }
      else {
        setBatch(updated);
        const failure = results.find(result => result.status === 'rejected');
        if (failure?.status === 'rejected') throw failure.reason;
      }
    });
  }
  const signOut = () => void perform(async () => {
    setIdentity(await account('logout'));
    closeGuide();
    setOwned(null);
    setJobs([]);
    setOffices([]);
    setGoogleLocation(null);
    setLocationAttempted(false);
    setEditingProfile(false);
    setDashboardView('queue');
    seen.current.clear();
  });
  function closeGuide() {
    setGuideOpen(false);
    setPairingCode('');
    setError('');
  }
  function openGuide() {
    setError('');
    setGuideOpen(true);
  }

  return <>
    <header className="site-header" data-role={role}>
      <a className="brand" href="/" onClick={event => { event.preventDefault(); resetCustomer(true); }}>
        <img className="brand-icon" src={brandIcon} alt="" width={39} height={39} />
        <span className="brand-copy">{brandName}<small>{t("Scan to Print")}</small></span>
      </a>
      <LanguageSelect />
      {role === 'shop' && !returnShop && !officeInvite && <div className="role-tabs" role="tablist" aria-label={t("Choose your role")} ref={roleTabs}>
        {(Object.keys(roleLabels) as Role[]).map(item => (
          <button key={item} type="button" role="tab" id={`${item}-tab`} aria-controls={`${item}-panel`}
            aria-selected={role === item} tabIndex={role === item ? 0 : -1} disabled={roleSwitchDisabled}
            onClick={() => switchRole(item)} onKeyDown={handleRoleKeys}>
            {t(roleLabels[item])}
          </button>
        ))}
      </div>}
      <div className="account-actions">
        {showPrinterSetup && (!owned || dashboardView !== 'queue') && <button className="text-button guide-toggle" type="button" aria-expanded={showGuide} aria-controls={showGuide ? "printer-setup" : undefined}
          onClick={openGuide}>
          <Printer size={16} /><span>{t('Printer setup')}</span>
        </button>}
        <div className="login-actions">
          {role === 'shop' && (identity?.email ? <button className="secondary" type="button" disabled={busy} onClick={signOut}>{t("Log out")}</button> : <>
            <button className="secondary" type="button" disabled={roleSwitchDisabled || busy} onClick={() => openAuth('login')}>{t("Log in")}</button>
            <button className="primary" type="button" disabled={roleSwitchDisabled || busy} onClick={() => openAuth('register')}>{t("Register")}</button>
          </>)}
          {loaded && role === 'customer' && !shop && !code && !returnShop && <button className="secondary" type="button" onClick={() => openAuth('login')}>{t('For shop owners')}</button>}
        </div>
      </div>
    </header>
  <main className={role === 'shop' && owned ? 'dashboard-main' : ''}>
    {showGuide && <PrinterGuide busy={busy} onClose={closeGuide}>
      {owned ? <div className="printer-pairing">
        <p className="printer-state" data-online={owned.stationOnline && !!owned.printerSizes.length} role="status">
          {t(owned.stationOnline && owned.printerSizes.length ? 'Connected' : 'Background printer offline')}
        </p>
        {pairingCode && <div className="pairing-code" role="status">
          <strong>{pairingCode}</strong>
          <p>{t('Enter this code in Scaprin Print within five minutes.')}</p>
        </div>}
        <div className="printer-controls">
          <button className="primary" disabled={busy} onClick={() => void perform(async () => {
            const { ticket } = await api<{ ticket: string }>('profile/station', undefined, { manual: true });
            setPairingCode(ticket.toUpperCase().match(/.{4}/g)!.join('-'));
          })}>{t('Generate pairing code')}</button>
          <button className="secondary" disabled={busy || owned.stationOnline} onClick={connectPrinter}>{t('Connect')}</button>
          {owned.stationPaired && <button className="secondary" disabled={busy} onClick={() => counterSettings({ disconnect: true })}>{t('Disconnect printer')}</button>}
        </div>
      </div> : <p className="muted">{t('Create a print counter to generate a pairing code.')}</p>}
      {errorAlert}
    </PrinterGuide>}
    {!showUpload && !showGuide && errorAlert}
    <div id="customer-panel" role="tabpanel" aria-label={t("Customer")} hidden={role !== 'customer'}>
    {role === 'customer' && <div className={shop ? 'customer-layout connected' : 'customer-layout'}>{!shop && <section className="intro"><h1>{t("Scan to Print")}</h1><p>{t("Skip the cables, messages and crowded counter. Send your document straight to your print shop.")}</p><div className="intro-steps">{[['01', 'Scan the shop QR'], ['02', 'Choose how to print'], ['03', 'Collect when it’s ready']].map(([n, title]) => <div key={n}><span>{digits(n)}</span>{t(title)}<Check size={15} /></div>)}</div><div className="privacy-blurb"><ShieldCheck size={25} /><p><strong>{t("Your document. Your permission.")}</strong><span>{t("The app’s download button stays disabled unless you allow editing. Files are transferred directly to the shop. PowerPoint uses temporary PDF conversion.")}</span></p></div></section>}
    <section className="customer-card">
    {shop && <>
      <div className="card-kicker">
        <span>{shop.name}</span>
        <span className="secure-dot"><LockKeyhole size={14} /> {t("Private session")}</span>
      </div>
      <div className="stepper">{['Upload', 'Settings', 'Track'].map((name, i) =>
        <div className={step >= i + 1 ? 'current' : ''} aria-current={step === i + 1 ? 'step' : undefined} key={name}>
          <span aria-hidden="true">{step > i + 1 ? <Check size={13} /> : digits(i + 1)}</span>
          {t(name)}
        </div>
      )}</div>
    </>}
    {!shop ? <div className="card-body">
      <h2>{t("Meet your print shop.")}</h2>
      <p className="muted">{t("Scan the QR at the counter, or enter the shop code. Your file goes only to this shop.")}</p>
      {returnShop && <button className="secondary full" onClick={() => openAuth('login')}>{t("Log in to print at this office")}</button>}
      <button className="primary full" ref={scanButton} onClick={() => setScanner(true)}><QrCode size={17} /> {t("Scan shop QR")}</button>
      <div className="or-divider">{t("or use a code")}</div>
      <form onSubmit={e => { e.preventDefault(); void perform(async () => { await connectToShop(code); }); }}>
        <label className="field-label" htmlFor="shop-code">{t("Shop code")}</label><input id="shop-code" ref={codeInput} autoComplete="off" placeholder={t("e.g. 6AF01B7C20")} value={code} onChange={e => setCode(asciiDigits(e.target.value).toUpperCase())} maxLength={10} required />
        <button className="secondary full" disabled={busy || code.trim().length !== 10}>{t("Connect to shop")} <ArrowRight size={16} /></button>
      </form>
    </div>
    : !job && !batch.length ? <div className="card-body">
      <h2>{t("Upload your file")}</h2>
      {!shop.open && <p className="alert" role="status">{t("This counter is closed. Ask the operator to reopen it.")} <button className="text-button" onClick={() => void perform(async () => { await connectToShop(shop.code); })}>{t("Check again")}</button></p>}
      <div className="upload-prices">
        <span>{t('Black & white')} <strong>{t('{price} / printed page', { price: money(shop.bw, language) })}</strong></span>
        <span>{t('Colour')} <strong>{t('{price} / printed page', { price: money(shop.colour, language) })}</strong></span>
      </div>
      <fieldset className="upload-kind" disabled={busy}>
        <legend>{t('What are you printing?')}</legend>
        <div className="segmented">
          <button type="button" aria-pressed={uploadKind === 'documents'} onClick={() => setUploadKind('documents')}>{t('Documents')}</button>
          <button type="button" aria-pressed={uploadKind === 'id'} onClick={() => setUploadKind('id')}>{t('ID card')}</button>
        </div>
      </fieldset>
      {uploadKind === 'id' ? <div className="id-upload">
        <p className="muted">{t('Both sides print together on one side of an A4 sheet.')}</p>
        {(['front', 'back'] as const).map(side => {
          const file = idSides[side];
          return <div key={side} className="id-side">
            <label>{t(side === 'front' ? 'Front side' : 'Back side')}
              <input type="file" accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp" disabled={busy} onChange={event => {
                const raw = event.currentTarget.files?.[0];
                const selected: File | undefined = raw && normalizePrintFile(raw);
                if (!selected) return;
                const invalid = printFileError(selected);
                if (invalid) { setError(invalid); event.currentTarget.value = ''; return; }
                setIdSides(old => ({ ...old, [side]: selected }));
                setError('');
              }} />
            </label>
            {file && <button type="button" className="secondary" disabled={busy} onClick={() => setImageEdit({ file, target: side })}>
              {t(side === 'front' ? 'Crop front' : 'Crop back')}
            </button>}
          </div>;
        })}
      </div> : <>
      <input ref={scanInput} type="file" hidden accept="image/*" capture="environment" onChange={event => {
        const file = event.currentTarget.files?.[0];
        event.currentTarget.value = '';
        if (file) setImageEdit({ file, target: 'scan' });
      }} />
      <button type="button" className="secondary full" disabled={busy || files.length >= 8} onClick={() => scanInput.current?.click()}>
        <Camera size={17} /> {t('Scan document')}
      </button>
      <input ref={input} className="hidden-input" type="file" multiple accept={printFileTypes} aria-label={t("Choose print file")} disabled={busy}
        onChange={e => { chooseFiles(Array.from(e.target.files || [])); e.target.value = ''; }} />
      <button className={`upload-zone ${files.length ? 'has-file' : ''}`} disabled={busy} onClick={() => input.current?.click()}
        onDragOver={e => e.preventDefault()} onDrop={e => { e.preventDefault(); if (!busy) chooseFiles(Array.from(e.dataTransfer.files)); }}>
        <span className="upload-icon">{files.length ? <FileText /> : <Upload />}</span>
        <strong>{files.length ? t(files.length === 1 ? '1 file selected' : '{count} files selected', { count: files.length }) : t("Add documents")}</strong>
        <span>{files.length ? t('Add more files') : t("Choose files or drop them here")}</span>
        <small>{t("PDF, Word, PowerPoint or image · 20 MB per file")}</small>
      </button>
      {!!files.length && <ul className="upload-list">{files.map((file, index) => <li key={index}>
        <span>{file.name}</span><button type="button" className="icon-button" disabled={busy} aria-label={t('Remove {name}', { name: file.name })}
          onClick={() => { setFiles(current => current.filter((_, position) => position !== index)); setError(''); }}><X size={16} /></button>
      </li>)}</ul>}
      <label className="paper-picker">{t('Paper size')}<select value={paper} disabled={busy} onChange={event => setPaper(event.target.value)}>
        {paperSizes.map(size => <option key={size} value={size}>{size}{shop.paperSizes.includes(size) ? '' : ` · ${t('Unavailable')}`}</option>)}
      </select></label>
      </>}
      {!shop.paperSizes.includes(uploadKind === 'id' ? 'A4' : paper) && <p className="field-error" role="status">{t('This size printer is not available.')} <button className="text-button" onClick={() => void perform(async () => { await connectToShop(shop.code); })}>{t('Check again')}</button></p>}
      {uploadKind === 'documents' && files.length > 1 && <fieldset disabled={busy} className="upload-layout">
        <legend>{t('How should the files be printed?')}</legend>
        <div className="segmented">
          <button type="button" aria-pressed={layout === 'separate'} onClick={() => setLayout('separate')}>{t('Print separately')}</button>
          <button type="button" aria-pressed={layout === 'sheet'} onClick={() => setLayout('sheet')}>{t('Together on one sheet')}</button>
        </div>
        <p className="muted">{t(layout === 'sheet' ? 'All pages are scaled to fit on one side of the selected paper.' : 'Each file starts on a new sheet and gets its own serial number.')}</p>
      </fieldset>}
      <div className="soft-note"><LockKeyhole size={17} /><p>{t(files.length > 1 && layout === 'sheet'
        ? 'Keep your tab open until the shop receives your files. Word and PowerPoint use temporary PDF conversion for this layout.'
        : 'Keep your tab open until the shop receives your files. PowerPoint uses temporary PDF conversion.')}</p></div>
      {!showGuide && errorAlert}
      <button className="primary full" disabled={busy || !shop.open || (uploadKind === 'id' ? !idSides.front || !idSides.back || !shop.paperSizes.includes('A4') : !files.length || !shop.paperSizes.includes(paper))} onClick={() => void openPrintSettings()}>
        <span aria-live="polite">{uploadPhase === 'checking' ? t("Checking pages on your device…") : uploadPhase === 'opening' ? t("Opening print settings…") : t("Continue")}</span>
        <ArrowRight size={17} />
      </button>
      <button className="text-button" disabled={busy} onClick={() => resetCustomer(true)}>{t("Change shop")}</button>
    </div>
    : !job ? <div className="card-body batch-card">
      <h2>{t(batchInSettings ? 'Review files and print' : 'Track your files')}</h2>
      <p className="muted">{t('Each file has its own serial number.')}</p>
      <ul className="batch-list">{batch.map(item => <li key={item.id}>
        <strong>{item.name}</strong><span>{t('Serial number {code}', { code: item.code })} · {item.paper}</span>
        <span>{item.status === 'draft' ? item.received ? t('{count} pages', { count: item.pages ?? 0 }) : t(transfer.states[item.id] || 'Waiting for the shop device…') : t(labels[item.status])}</span>
        {item.fileError && <p className="field-error" role="alert">{errorText(item.fileError)}</p>}
        {active(item) && !item.received && <div className="batch-recovery">
          {!batchFiles.has(item.id) && <label>{t('Select file again')}<input type="file" accept={printFileTypes} onChange={event => changeBatchFile(item, event.target.files?.[0])} /></label>}
          <button className="text-button" disabled={!batchFiles.has(item.id)} onClick={() => transfer.retry(item.id)}>{t('Retry transfer')}</button>
        </div>}
      </li>)}</ul>
      {batchInSettings && <>
        <fieldset><legend>{t('Colour')}</legend><div className="segmented"><button aria-pressed={colour === 'bw'} onClick={() => setColour('bw')}>{t('Black & white')}</button><button aria-pressed={colour === 'colour'} onClick={() => setColour('colour')}>{t('Colour')}</button></div></fieldset>
        <fieldset><legend>{t('Sides')}</legend><div className="segmented"><button aria-pressed={sides === 'single'} onClick={() => setSides('single')}>{t('Single sided')}</button><button aria-pressed={sides === 'double'} onClick={() => setSides('double')}>{t('Double sided')}</button></div></fieldset>
        <label className="batch-copies">{t('Copies per file')}<input type="number" min="1" max="20" value={copies} onChange={event => setCopies(Number(event.target.value))} /></label>
        <p className="muted">{t('These settings apply to all pages of the selected files.')}</p>
        <Permission allowed={allowEdit} onChange={setAllowEdit} />
        <div className="cost-row"><span>{t('Estimated cost')}<small>{t('{price} / printed page', { price: money(colour === 'bw' ? shop.bw : shop.colour, language) })}</small></span><strong>{batch.every(item => item.pages) ? money(batchPages * copies * (colour === 'bw' ? shop.bw : shop.colour), language) : '—'}</strong></div>
        <button className="primary full" disabled={busy || !Number.isInteger(copies) || copies < 1 || copies > 20 || batch.some(item => !item.received || (item.pages || 0) * copies > 200)} onClick={submitBatch}>{t('Send files to shop')} <ArrowRight size={17} /></button>
      </>}
      {batch.some(item => ['draft', 'pending'].includes(item.status)) && <button className="text-button" disabled={busy} onClick={cancelBatch}>{t(batchInSettings ? 'Back to upload' : 'Cancel waiting requests')}</button>}
      {batch.every(item => !active(item)) && <button className="primary full" onClick={() => resetCustomer(false)}>{t('Print another file')}</button>}
    </div>
    : job.status === 'draft' ? <div className="card-body">
      <h2>{t("Make it your print.")}</h2>
      <p className="draft-serial">{t("Serial number {code}", { code: job.code })}</p>
      <div className="soft-note" role="status"><p>{job.received
        ? t(combined ? 'Files received by the shop.' : 'File received by the shop.')
        : t(transfer.states[job.id] || 'Waiting for the shop device…')}</p></div>
      {job.fileError && <div className="alert" role="alert">{errorText(job.fileError)}</div>}
      {!job.received && <>
        <input ref={input} className="hidden-input" type="file" multiple={combined} accept={printFileTypes} aria-label={t("Choose print file")}
          onChange={e => { chooseFiles(Array.from(e.target.files || [])); e.target.value = ''; }} />
        <button className="text-button" onClick={() => input.current?.click()}>{t(combined ? 'Select files again' : 'Select file again')}</button>
        <button className="secondary full" disabled={!files.length} onClick={() => transfer.retry(job.id)}>{t("Retry device connection")}</button>
      </>}
      <p className="muted file-summary"><FileText size={17} />{combined ? t('Together on one sheet') : job.name}
        <span>{job.paper} · {combined ? t('One side per copy') : job.pages === null ? t("Waiting for the shop to count pages") : t(job.pages === 1 ? '{count} page detected' : '{count} pages detected', { count: job.pages })}</span>
      </p>
      {combined && <ul className="sheet-file-list">{jobFiles(job).map((file, index) => <li key={index}>{file.name}</li>)}</ul>}
      <fieldset><legend>{t("Colour")}</legend><div className="segmented">
        <button aria-pressed={colour === 'bw'} onClick={() => setColour('bw')}>{t("Black & white")}</button>
        <button aria-pressed={colour === 'colour'} onClick={() => setColour('colour')}>{t("Colour")}</button>
      </div></fieldset>
      {!fixedSheet && <fieldset><legend>{t("Sides")}</legend><div className="segmented">
        <button aria-pressed={sides === 'single'} onClick={() => setSides('single')}>{t("Single sided")}</button>
        <button aria-pressed={sides === 'double'} onClick={() => setSides('double')}>{t("Double sided")}</button>
      </div></fieldset>}
      <div className={fixedSheet ? 'batch-copies' : 'settings-row'}>
        {!fixedSheet && <label>{t("Pages")}<input aria-label={t("Page range")} value={pageRange === 'all' ? (language === 'bn' ? 'সব' : 'all') : range} placeholder={t("all or 1-3, 5")} onChange={e => setRange(e.target.value)} /></label>}
        <label>{t("Copies")}<input aria-label={t("Copies")} type="number" min="1" max="20" value={copies} onChange={e => setCopies(Number(e.target.value))} /></label>
      </div>
      {job.pages !== null && !estimatedPages && <p className="field-error">{t("Use “all” or a valid range, for example 1-3, 5.")}</p>}
      <Permission allowed={allowEdit} onChange={setAllowEdit} />
      <div className="cost-row"><span>{t("Estimated cost")}<small>{t('{price} / printed page', { price: money(colour === 'bw' ? shop.bw : shop.colour, language) })}</small></span><strong>{job.pages === null ? '—' : money(estimated, language)}</strong></div>
      <button className="primary full" disabled={busy || !job.received || !estimatedPages || !Number.isInteger(copies) || copies < 1 || copies > 20 || copies * estimatedPages > 200}
        onClick={() => void perform(async () => {
          updateJob(await api<Job>(`jobs/${job.id}/submit`, job.token, { colour, sides: fixedSheet ? 'single' : sides, range: pageRange, copies, allowEdit }));
        })}>{t("Send to shop")} <ArrowRight size={17} /></button>
      <div className="customer-file-actions">
        <button className="text-button" disabled={busy} onClick={() => void changeCustomerFile(job, true)}><ChevronLeft size={15} />{t('Back to upload')}</button>
        <button className="text-button" disabled={busy} onClick={() => void changeCustomerFile(job, false)}>{t(combined ? 'Choose different files' : 'Choose another file')}</button>
      </div>
    </div>
    : <div className="card-body tracking"><div className={`status-symbol ${job.status === 'ready' ? 'done' : ''}`}>{job.status === 'ready' ? <Check size={26} /> : <Printer size={26} />}</div><h2>{job.status === 'pending' ? t("Waiting for approval") : t(labels[job.status])}</h2><p className="muted">{job.status === 'ready' ? t("Your print is ready. Pick it up at the counter.") : job.status === 'printing' ? t(job.canRetryPrint ? "The shop is checking the printer." : "The shop has approved your request.") : active(job) ? t("You can leave this screen open for live updates.") : t("This request is closed. The app has released its local copy.")}</p><div className="collection-code"><span>{t("Serial number")}</span><strong>{job.code}</strong><small>{t("Show this number at the counter")}</small></div>{['pending', 'printing', 'ready'].includes(job.status) && <ol className="timeline">{['File sent', 'Operator approval', 'Printing', 'Ready to collect'].map((title, i) => { const phase = job.status === 'ready' ? 4 : job.status === 'printing' ? 3 : 1; return <li className={i < phase ? 'complete' : ''} key={title}><span>{i < phase ? <Check size={12} /> : digits(i + 1)}</span>{t(title)}<small>{i < phase ? t("Done") : i === phase ? t("Now") : t("Next")}</small></li>; })}</ol>}<div className="tracking-file"><FileText size={17} /><span>{combined ? t("Together on one sheet") : job.name}<small>{t("{count} pages", { count: job.pages ?? 0 })} · {job.settings.colour === 'bw' ? t('B&W') : t("Colour")} · {digits(job.settings.copies)} {job.settings.copies === 1 ? t("copy") : t("copies")}</small></span><strong>{money(job.total, language)}</strong></div>{combined && <ul className="sheet-file-list">{jobFiles(job).map((file, index) => <li key={index}>{file.name}</li>)}</ul>}{active(job) && !job.received && <div className="transfer-recovery"><div className="soft-note" role="status"><p>{t(transfer.states[job.id] || 'Keep both devices open to transfer the file again.')}</p></div><input ref={input} type="file" multiple={combined} accept={printFileTypes} aria-label={t("Choose print file")} onChange={e => { chooseFiles(Array.from(e.target.files || [])); e.target.value = ''; }} /><button className="secondary" disabled={!files.length} onClick={() => transfer.retry(job.id)}>{t("Retry transfer")}</button></div>}{active(job) && <Permission allowed={job.allowEdit} disabled={busy} onChange={value => void changePermission(value)} />}<div className="soft-note"><ShieldCheck size={18} /><p>{active(job) ? t("The app releases its local copy when this request closes.") : t("The app released its local copy. Downloads previously saved must be deleted by the shop.")}</p></div>{job.status === 'pending' ? <><button className="secondary full" disabled={busy} onClick={() => void changeCustomerFile(job, false)}>{t('Change file')}</button><button className="secondary full danger-text" disabled={busy} onClick={() => void perform(async () => updateJob(await api<Job>(`jobs/${job.id}/action`, job.token, { action: 'cancel' })))}>{t("Cancel request")}</button></> : job.status === 'printing' ? <a className="secondary full" href={`/#shop=${job.shopCode}`} target="_blank" rel="noopener">{t('Upload another file')}</a> : !active(job) ? <><button className="primary full" onClick={() => resetCustomer(false)}>{t("Print another file")} <ArrowRight size={17} /></button><button className="secondary full" onClick={() => resetCustomer(true)}>{t("Back to home")}</button></> : null}</div>}
    </section></div>}
    {role === 'customer' && !shop && !returnShop && <NearbyShops onChoose={value => void perform(async () => {
      if (await connectToShop(value)) history.replaceState(null, '', `/#shop=${value}`);
    })} />}
    </div>
    <div id="shop-panel" role="tabpanel" aria-label={t("Shop dashboard")} hidden={role !== 'shop'}>
    {role === 'shop' && (showAccount ? <div className="setup-wrap"><AccountForm account={identity} mode={authMode} setMode={changeAuthMode} busy={busy} message={authMessage} submit={(mode, data) => void perform(() => authenticate(mode, data))} /></div>
    : officeInvite ? <div className="setup-wrap"><section className="setup-card"><h1>{t("Join your office")}</h1><p>{t('Accept the invitation as {email} to send requests to the office printer.', { email: identity?.email ?? '' })}</p><button className="primary full" disabled={busy} onClick={() => void perform(async () => {
      const office = await api<Shop>('office/join', undefined, { invite: officeInvite });
      resetCustomer(true);
      setShop(office);
      setCode(office.code);
      history.replaceState(null, '', `/#shop=${office.code}`);
      applyProfile(await api<ProfileState>('profile'));
    })}>{t("Accept office invitation")}</button><button className="text-button" onClick={() => { setOfficeInvite(''); history.replaceState(null, '', location.pathname); }}>{t("Cancel")}</button></section></div>
    : !owned ? <div className="setup-wrap">
      {offices.length > 0 && <section className="setup-card office-list"><h2>{t("Your offices")}</h2>{offices.map(office => <a key={office.code} href={`/#shop=${office.code}`} onClick={event => { event.preventDefault(); resetCustomer(true); setShop(office); setCode(office.code); history.replaceState(null, '', `/#shop=${office.code}`); }}>{office.name}</a>)}</section>}
      <ProfileForm busy={busy || googleLocating} submit={saveProfile} initialLocation={googleLocation} locationAttempted={locationAttempted} />
      {identity?.google && <GoogleLink>{t("Link a Google account")}</GoogleLink>}
    </div>
    : <><div className="dashboard-heading"><div><h1>{dashboardView === 'profile' ? t("Shop profile") : owned.name}</h1>{dashboardView !== 'profile' && <p className="muted">{owned.open ? t(owned.autoPrint ? 'Automatic printing is enabled.' : 'Approve requests to print from this computer.') : t("The counter is closed. Your QR stays the same.")}</p>}</div><div className="dashboard-tools"><button className="secondary" onClick={() => void perform(async () => { if (!('Notification' in window)) throw new Error('Desktop notifications are unavailable in this browser.'); const permission = await Notification.requestPermission(); setNotification(permission === 'granted'); if (permission !== 'granted') setNotice('Desktop notifications are blocked. New requests still appear here.'); })}><Bell size={16} />{notification ? t("Notifications on") : t("Enable notifications")}</button><button className="secondary" disabled={busy} onClick={() => { setDashboardView('profile'); setEditingProfile(true); }}><Settings size={16} />{t("Counter settings")}</button><button className="text-button" disabled={busy} onClick={() => counterSettings({ open: !owned.open })}>{owned.open ? t("Close counter") : t("Open counter")}</button></div></div>
    <nav className="dashboard-navigation" aria-label={t('Shop dashboard sections')}>
      {(Object.entries(dashboardViews) as [DashboardView, string][]).map(([view, label]) =>
        <button type="button" className="secondary" key={view} aria-pressed={dashboardView === view}
          onClick={() => { setDashboardView(view); setEditingProfile(false); }}>{t(label)}</button>)}
    </nav>
    {dashboardView === 'profile' ? <div className="profile-workspace">
      {editingProfile ? <ProfileForm profile={owned} busy={busy} submit={saveProfile} cancel={() => setEditingProfile(false)} />
        : <ProfileSummary profile={owned} email={identity?.email ?? ''} google={!!identity?.google} edit={() => setEditingProfile(true)} busy={busy} />}
      {owned.kind === 'office' && <OfficeMembers />}
    </div> : dashboardView === 'reports' ? <PrintReports key={owned.code} /> : <div className="dashboard-grid"><aside className="queue-panel"><div className="queue-heading"><h2>{t("Print requests")}</h2><span>{t('{count} new', { count: pending })}</span></div><div className="queue-list">{visibleJobs.length ? [...visibleJobs].reverse().map(item => <button className={`queue-item ${picked?.id === item.id ? 'selected' : ''}`} key={item.id} onClick={() => setSelected(item.id)}><div><strong>{t("Serial number {code}", { code: item.code })}</strong><span className={`status-dot ${item.status}`} /></div><p>{t("{count} pages", { count: item.pages ?? 0 })} · {item.settings.colour === 'bw' ? t('B&W') : t("Colour")} · {digits(item.settings.copies)}×</p><span className={`status-label ${item.status}`}>{t(labels[item.status])}</span></button>) : <div className="empty-queue"><Printer size={29} /><strong>{t("All quiet at the counter.")}</strong><p>{t("New requests appear here automatically.")}</p></div>}</div><ShopQR code={owned.code} name={owned.name} link={invite} /></aside><section className="workspace">
      <section className="printer-panel">
        <h2><Printer size={18} /> {t("Shop printer")}</h2>
        <div className="printer-summary">
          <div>
            <p className="printer-state" data-online={owned.stationOnline && !!owned.printerSizes.length} role="status">
              {t(owned.stationOnline && owned.printerSizes.length ? 'Connected' : printer ? 'Local printing only' : 'Background printer offline')}
            </p>
            {owned.stationOnline && !!owned.printerSizes.length && <p className="muted">{t('Available paper sizes')} · {owned.printerSizes.join(', ')}</p>}
            {printer && !owned.stationPaired && <p className="muted">{printer}</p>}
          </div>
          {showPrinterSetup && <button className="secondary" type="button" onClick={openGuide}>{t('Printer setup')}</button>}
        </div>
        <form className="auto-print-settings" onSubmit={event => { event.preventDefault(); counterSettings({ autoPrint: true, autoPageLimit: pageLimit }); }}>
          <h3>{t('Automatic printing')}</h3>
          <p className="muted">{t('The limit applies across all unapproved requests in a rolling hour, including copies. Larger jobs wait for your approval.')}</p>
          {owned.autoPrint
            ? <><p>{t('{count} pages per hour without approval', { count: owned.autoPageLimit })}</p><button className="secondary" type="button" disabled={busy} onClick={() => counterSettings({ autoPrint: false })}>{t('Turn off automatic printing')}</button></>
            : <><label>{t('Pages per hour without approval')}<input type="number" min="1" max="10" required value={pageLimit} onChange={event => setPageLimit(Number(event.target.value))} /></label>
              <button className="secondary" disabled={busy || !automaticReady}>{t('Enable automatic printing')}</button>
              {!automaticReady && <p className="muted" role="status">{t(!owned.open ? 'Open the counter to enable automatic printing.' : 'Pair Scaprin Print and assign an available printer in Printer setup.')}</p>}</>}
        </form>
      </section>
      {printStatus && <p className="print-status" role="status">{t(printStatus)}</p>}
      <div className={`notification-banner ${notice ? '' : 'quiet'}`} role="status"><Bell size={17} />{t(notice || (owned.open ? 'Waiting for the next print.' : 'Open the counter to receive new requests.'))}{notice && <button className="icon-button" aria-label={t("Dismiss notification")} onClick={() => setNotice('')}><X size={15} /></button>}</div>{picked && ['pending', 'printing'].includes(picked.status) ? <div className="request-workspace">{(!owned.stationPaired && (!picked.received || !localDocument(picked.id))) && <div className="soft-note request-recovery" role="status"><p>{t(transfer.states[picked.id] || 'File is missing from this browser. Keep the customer tab open to transfer again.')}</p><button className="secondary" onClick={() => transfer.retry(picked.id)}>{t("Retry transfer")}</button></div>}{owned.stationPaired ? <div className="soft-note"><p>{t('Scaprin Print receives files in the background.')}</p></div> : <Preview key={picked.id} job={picked} />}<div className="request-details"><section className="detail-card"><div className="detail-title"><h2>{t("Serial number {code}", { code: picked.code })}</h2><span className={`status-label ${picked.status}`}>{t(labels[picked.status])}</span></div><dl><div><dt>{t("File")}</dt><dd>{picked.sheetFiles?.length ? <>{t("Together on one sheet")}<ul className="sheet-file-list">{jobFiles(picked).map((file, index) => <li key={index}>{file.name}</li>)}</ul></> : picked.name}</dd></div><div><dt>{t("Paper size")}</dt><dd>{picked.paper}</dd></div><div><dt>{t("Pages")}</dt><dd>{digits(picked.pages)}</dd></div><div><dt>{t("Colour")}</dt><dd>{picked.settings.colour === 'bw' ? t("Black & white") : t("Colour")}</dd></div><div><dt>{t("Sides")}</dt><dd>{picked.settings.sides === 'single' ? t("Single") : t("Double")}</dd></div><div><dt>{t("Page range")}</dt><dd>{picked.settings.range === 'all' ? t("All pages") : digits(picked.settings.range)}</dd></div><div><dt>{t("Copies")}</dt><dd>{digits(picked.settings.copies)}</dd></div><div className="total-detail"><dt>{t("Estimated cost")}</dt><dd>{money(picked.total, language)}</dd></div></dl></section><section className={`edit-card ${picked.allowEdit ? 'enabled' : ''}`}><span className="edit-icon">{picked.allowEdit ? <Download size={20} /> : <LockKeyhole size={20} />}</span><strong>{picked.allowEdit ? t("Editing allowed by customer") : t("Download button is locked")}</strong><p>{picked.allowEdit ? t("Download the original, then rotate, crop or edit it in any app. Print the edited file from that app.") : t("The customer needs to enable the app’s download and edit button.")}</p><button className="secondary full" disabled={!picked.allowEdit || !picked.received || busy || (owned.stationPaired ? !owned.stationOnline || picked.downloadRequested : !localDocument(picked.id))} onClick={() => void download(picked)}><Download size={16} /> {t("Edit file · download")}</button></section><div className="print-actions">{picked.status === 'pending' ? <>
      <button className="primary full" disabled={busy || picked.operatorApproved || !picked.received || (owned.stationPaired
        ? !owned.paperSizes.includes(picked.paper) : !printer || !localDocument(picked.id))}
        onClick={() => void shopAction(picked, 'approve')}><Printer size={18} /> {t(picked.operatorApproved ? 'Approved for printing' : 'Approve and print')}</button>
      {owned.stationPaired && !owned.paperSizes.includes(picked.paper) && <p className="field-error">{t('This size printer is not available.')}</p>}
      <button className="secondary full danger-text" disabled={busy} onClick={() => void shopAction(picked, 'reject')}>{t("Reject request")}</button>
    </> : <>
      <p className="fine-print" role="status">{t(picked.dispatchState === 'failed'
        ? 'Windows could not start this print. Check your printer and try again.'
        : picked.canRetryPrint
          ? 'Windows has not confirmed completion. Check the printer queue before trying again.'
          : 'The customer will see Ready to collect when Windows reports that printing is complete.')}</p>
      {picked.canRetryPrint && <button className="secondary full" disabled={busy || !picked.received || (owned.stationPaired ? !owned.paperSizes.includes(picked.paper) : !printer || !localDocument(picked.id))} onClick={() => void shopAction(picked, 'retry')}>{t("Print again")}</button>}
    </>}<p className="fine-print"><ShieldCheck size={15} /> {t("The download button follows the customer’s permission. Delete saved copies after printing.")}</p></div></div></div> : picked ? <p className="soft-note closed-request"><strong>{t("Serial number {code}", { code: picked.code })}</strong> · {t(labels[picked.status])}</p> : null}</section></div>}</>)}
    </div>
    {showUpload && imageEdit && <ImageEditor file={imageEdit.file} scan={imageEdit.target === 'scan'} onClose={() => setImageEdit(null)} onSave={edited => {
      if (imageEdit.target === 'scan') chooseFiles([edited]);
      else {
        const side = imageEdit.target;
        setIdSides(old => ({ ...old, [side]: edited }));
      }
      setImageEdit(null);
    }} />}
  </main><footer><span className="footer-brand">{brandName}</span><span>{t("Scan to Print")}</span><span><LockKeyhole size={12} /> {t("Your permission is part of the process.")}</span></footer>{scanner && <QrScanner
    onClose={() => { setScanner(false); scanButton.current?.focus(); }}
    onEnterCode={() => { setScanner(false); codeInput.current?.focus(); }}
    onScan={value => { setScanner(false); let scanned = value; try { const parsed = new URL(value); if (parsed.origin !== location.origin) throw new Error(); scanned = new URLSearchParams(parsed.hash.slice(1)).get('shop') || ''; } catch { if (!/^[A-F0-9]{10}$/i.test(value)) { setError('Scan a shop QR from this website.'); return; } } setCode(scanned); void perform(async () => { await connectToShop(scanned); }); }} />}</>;
}
