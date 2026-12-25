import { localPage } from './local-document';
export type Shop = { code: string; name: string; bw: number; colour: number; expires: number; token?: string };
export type PrintSettings = { colour: 'bw' | 'colour'; sides: 'single' | 'double'; range: string; copies: number };
export type Job = { id: string; code: string; shopCode: string; name: string; size: number; pages: number | null; received: boolean; fileError?: string; status: 'draft' | 'pending' | 'printing' | 'ready' | 'rejected' | 'cancelled' | 'expired'; allowEdit: boolean; total: number; settings: PrintSettings; created: number; expires: number; token?: string };
export const labels: Record<Job['status'], string> = { draft: 'Choose print settings', pending: 'Needs approval', printing: 'Printing', ready: 'Ready to collect', rejected: 'Rejected', cancelled: 'Cancelled', expired: 'Expired' };
export const money = (value: number) => `৳${value.toLocaleString('en-BD', { maximumFractionDigits: 2 })}`;
export async function api<T>(url: string, secret?: string, data?: object | FormData, method?: string): Promise<T> {
  const form = data instanceof FormData;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const response = await fetch(`/api/print/${url}`, {
      method: method || (data ? 'POST' : 'GET'),
      cache: 'no-store',
      signal: controller.signal,
      headers: {
        ...(secret ? { Authorization: `Bearer ${secret}` } : {}),
        ...(data && !form ? { 'Content-Type': 'application/json' } : {}),
      },
      body: data ? (form ? data : JSON.stringify(data)) : undefined,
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
export async function pageImage(id: string, page: number, secret: string, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const pageData = await localPage(id, page, secret);
  signal?.throwIfAborted();
  return pageData;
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
