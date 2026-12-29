export type Account = { email: string | null; csrf: string; google: boolean; printerGuideSeen: boolean };
export const paperSizes = ['A4', 'A3', 'Letter', 'Legal'];
export const paperDimensions: Record<string, [number, number]> = {
  A4: [210, 297], A3: [297, 420], Letter: [215.9, 279.4], Legal: [215.9, 355.6],
};
export const shopLink = (origin: string, code: string) => `${origin}/#shop=${code}`;
export type Shop = { code: string; name: string; bw: number; colour: number; open: boolean; kind: 'shop' | 'office'; paper: string; paperSizes: string[]; defaultColour: PrintSettings['colour']; sides: PrintSettings['sides'] };
export type Profile = Shop & { operator: string; phone: string; autoPrint: boolean; autoPageLimit: number; stationPaired: boolean; stationOnline: boolean; printerSizes: string[]; locationSaved: boolean };
export type ProfileState = { counter: Profile | null; offices: Shop[] };
export type PrintSettings = { colour: 'bw' | 'colour'; sides: 'single' | 'double'; range: string; copies: number };
export type Dispatch = { id: string; token: string };
export type PrintFile = { name: string; size: number };
export type Job = PrintFile & { dispatchState?: 'queued' | 'finished' | 'failed' | 'unconfirmed' | ''; dispatch?: Dispatch; canRetryPrint?: boolean; id: string; code: string; shopCode: string; sheetFiles?: PrintFile[]; pages: number | null; paper: string; received: boolean; fileError?: string; status: 'draft' | 'pending' | 'printing' | 'ready' | 'rejected' | 'cancelled' | 'expired'; allowEdit: boolean; total: number; settings: PrintSettings; created: number; token?: string; operatorApproved?: boolean; downloadRequested?: boolean };
export const jobFiles = (job: Job): PrintFile[] => job.sheetFiles?.length ? job.sheetFiles : [job];
export const samePrintFile = (file: PrintFile, expected: PrintFile) => file.name === expected.name && file.size === expected.size;
export const labels: Record<Job['status'], string> = { draft: 'Choose print settings', pending: 'Needs approval', printing: 'Printing', ready: 'Ready to collect', rejected: 'Rejected', cancelled: 'Cancelled', expired: 'Expired' };
export const money = (value: number, language: 'en' | 'bn' = 'en') => `৳${value.toLocaleString(language === 'bn' ? 'bn-BD' : 'en-BD', { maximumFractionDigits: 2 })}`;

let csrfToken = '';
let sessionRequest: Promise<Account> | undefined;

export async function account(action = 'session', data?: object) {
  if (action === 'session') {
    if (!sessionRequest) {
      sessionRequest = request<Account>('/api/account/session').then(result => {
        csrfToken = result.csrf;
        return result;
      }).finally(() => { sessionRequest = undefined; });
    }
    return sessionRequest;
  }
  const result = await request<Account>(`/api/account/${action}`, undefined, data ?? {});
  csrfToken = result.csrf;
  return result;
}

async function request<T>(url: string, secret?: string, data?: object, method = data ? 'POST' : 'GET'): Promise<T> {
  const mutation = method !== 'GET';
  const stationHeartbeat = url === '/api/print/station' && !!secret;
  if (mutation && !stationHeartbeat && !csrfToken) await account();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const response = await fetch(url, {
      method,
      cache: 'no-store',
      signal: controller.signal,
      headers: {
        ...(secret ? { Authorization: `Bearer ${secret}` } : {}),
        ...(mutation && !stationHeartbeat ? { 'X-CSRFToken': csrfToken } : {}),
        ...(data ? { 'Content-Type': 'application/json' } : {}),
      },
      body: data ? JSON.stringify(data) : undefined,
    });
    let result;
    try { result = await response.json(); } catch {
      throw Object.assign(new Error(response.status === 413 ? 'The request exceeds the server limit. Maximum file size is 20 MB.' : `Server returned an unexpected response (HTTP ${response.status}). Please retry.`), { status: response.status });
    }
    if (!response.ok) throw Object.assign(new Error(typeof result?.error === 'string' ? result.error : 'Unable to complete this request.'), { status: response.status });
    return result;
  } catch (error) {
    if (controller.signal.aborted) throw new Error('The print server took too long to respond. Please retry.');
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

export function api<T>(url: string, secret?: string, data?: object) {
  return request<T>(`/api/print/${url}`, secret, data);
}

export async function convertedPdf(file: File, jobId: string, secret: string | undefined, signal: AbortSignal, index?: number) {
  if (!csrfToken) await account();
  const data = new FormData();
  data.set('file', file);
  if (index !== undefined) data.set('index', String(index));
  const response = await fetch(`/api/print/jobs/${jobId}/presentation`, {
    method: 'POST', body: data, signal,
    headers: { 'X-CSRFToken': csrfToken, ...(secret ? { Authorization: `Bearer ${secret}` } : {}) },
  });
  if (!response.ok) {
    const result = await response.json().catch(() => null);
    throw new Error(result?.error || 'Document conversion is unavailable. Try a PDF export.');
  }
  return response.blob();
}

export function pageNumbers(range: string, count: number) {
  if (range === 'all') return Array.from({ length: count }, (_, i) => i + 1);
  const result = new Set<number>();
  for (const part of range.split(',')) {
    const match = part.trim().match(/^(\d+)(?:\s*-\s*(\d+))?$/);
    if (!match) return [];
    const a = Number(match[1]), b = Number(match[2] || match[1]);
    if (a < 1 || b < a || b > count) return [];
    for (let n = a; n <= b; n++) result.add(n);
  }
  return [...result].sort((a, b) => a - b);
}
