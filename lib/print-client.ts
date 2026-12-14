export type Shop = { code: string; name: string; bw: number; colour: number; expires: number; token?: string };
export type PrintSettings = { colour: 'bw' | 'colour'; sides: 'single' | 'double'; range: string; copies: number };
export type Job = { id: string; code: string; shopCode: string; name: string; size: number; pages: number; status: 'draft' | 'pending' | 'printing' | 'ready' | 'rejected' | 'cancelled' | 'expired'; allowEdit: boolean; total: number; settings: PrintSettings; created: number; expires: number; token?: string };
export const labels: Record<Job['status'], string> = { draft: 'Choose print settings', pending: 'Needs approval', printing: 'Printing', ready: 'Ready to collect', rejected: 'Rejected', cancelled: 'Cancelled', expired: 'Expired' };
export const money = (value: number) => `৳${value.toLocaleString('en-BD', { maximumFractionDigits: 2 })}`;
export async function api<T>(url: string, secret?: string, data?: object | FormData, method?: string): Promise<T> {
  const form = data instanceof FormData;
  const response = await fetch(`/api/print/${url}`, { method: method || (data ? 'POST' : 'GET'), cache: 'no-store', headers: { ...(secret ? { Authorization: `Bearer ${secret}` } : {}), ...(data && !form ? { 'Content-Type': 'application/json' } : {}) }, body: data ? (form ? data : JSON.stringify(data)) : undefined });
  const result = await response.json();
  if (!response.ok) throw Object.assign(new Error(result.error || 'Unable to complete this request.'), { status: response.status });
  return result;
}
export async function pageImage(id: string, page: number, secret: string, signal?: AbortSignal) {
  const response = await fetch(`/api/print/jobs/${id}/pages/${page}`, { headers: { Authorization: `Bearer ${secret}` }, cache: 'no-store', signal });
  if (!response.ok) throw new Error((await response.json()).error || 'Preview unavailable.');
  return URL.createObjectURL(await response.blob());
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
