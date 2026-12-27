'use client';

import { useEffect, useState } from 'react';
import type { PrintOutput } from './print-output';

const address = 'http://127.0.0.1:43182';
const savedKey = 'scaprin-printer-key';
export const printerKeyPattern = /^[a-f0-9]{64}$/;

async function printerRequest(path: string, key: string, signal: AbortSignal, data?: PrintOutput | { key: string }) {
  let response: Response;
  try {
    response = await fetch(address + path, {
      method: data ? 'POST' : 'GET',
      headers: { 'X-Scaprin-Key': key, ...(data ? { 'Content-Type': 'application/json' } : {}) },
      credentials: 'omit',
      cache: 'no-store',
      signal,
      body: data ? JSON.stringify(data) : undefined,
    });
  } catch {
    if (path === '/print') throw new Error('The printer stopped responding. Check the Windows print queue before choosing Print again.');
    throw new Error('Open Scaprin Print and allow this site to access apps on your device, then try again.');
  }
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Scaprin Print could not complete this request.');
  if (path === '/status' && result.version !== 2) throw new Error('Update Scaprin Print to use printer completion and background printing.');
  if (!result.printer) throw new Error('Choose a physical printer in Scaprin Print.');
  return result.printer as string;
}

export function sendToPrinter(key: string, output: PrintOutput, signal: AbortSignal) {
  return printerRequest('/print', key, AbortSignal.any([signal, AbortSignal.timeout(90_000)]), output);
}

export function connectStation(key: string, stationKey: string) {
  return printerRequest('/station', key, AbortSignal.timeout(15000), { key: stationKey });
}

export function usePrinterConnection(active: boolean) {
  const [key, setKey] = useState('');
  const [printer, setPrinter] = useState<string | null>(null);
  useEffect(() => {
    if (!active) return;
    const stored = localStorage.getItem(savedKey);
    if (stored && printerKeyPattern.test(stored)) setKey(stored);
  }, [active]);
  useEffect(() => {
    if (!active || !key) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const controller = new AbortController();
    const check = async () => {
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]);
      const result = await printerRequest('/status', key, signal).catch(() => null);
      if (stopped) return;
      setPrinter(result);
      timer = setTimeout(check, 5000);
    };
    void check();
    return () => { stopped = true; controller.abort(); clearTimeout(timer); };
  }, [active, key]);

  async function connect(value: string) {
    const next = value.trim().toLowerCase();
    if (!printerKeyPattern.test(next)) throw new Error('Paste the connection key copied from Scaprin Print.');
    const name = await printerRequest('/status', next, AbortSignal.timeout(30_000));
    localStorage.setItem(savedKey, next);
    setKey(next);
    setPrinter(name);
  }

  function disconnect() {
    localStorage.removeItem(savedKey);
    setKey('');
    setPrinter(null);
  }

  return { key, printer, connect, disconnect };
}
