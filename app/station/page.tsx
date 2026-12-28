'use client';

import { useEffect, useRef, useState } from 'react';
import { usePrintTransfer } from '../../lib/use-print-transfer';
import { localDocument } from '../../lib/local-document';
import { api, pageNumbers, type Job, type Shop } from '../../lib/print-client';
import { preparePrintOutput, type PrintOutput } from '../../lib/print-output';

declare global {
  interface Window {
    scaprinStation?: { key: () => Promise<string>; papers: () => Promise<string[]>; print: (output: PrintOutput) => Promise<string>; save: (name: string, bytes: ArrayBuffer) => Promise<void> };
  }
}

export default function Station() {
  const [key, setKey] = useState('');
  const [queue, setQueue] = useState<{ counter: Shop; jobs: Job[]; autoPagesRemaining: number } | null>(null);
  const busy = useRef(false);
  const transfer = usePrintTransfer(queue?.counter ?? null, [], new Map(), queue?.jobs ?? [], null, key || undefined);

  useEffect(() => {
    if (window.scaprinStation?.papers) void window.scaprinStation.key().then(setKey).catch(() => {});
  }, []);

  useEffect(() => {
    if (!key) return;
    let stopped = false, timer: ReturnType<typeof setTimeout>;
    let paperSizes: string[] = [];
    let lastCheck = 0;
    const poll = async () => {
      try {
        const heartbeat = Date.now() - lastCheck >= 4000;
        if (heartbeat) paperSizes = await window.scaprinStation!.papers();
        const result = await api<NonNullable<typeof queue>>('station', key, heartbeat ? { paperSizes } : undefined);
        if (heartbeat) lastCheck = Date.now();
        if (!stopped) {
          setQueue(result);
        }
      } catch (error) {
        if (!stopped && (error as { status?: number }).status === 403) {
          setQueue(null);
          return;
        }
      }
      if (!stopped) timer = setTimeout(poll, 600);
    };
    void poll();
    return () => { stopped = true; clearTimeout(timer); };
  }, [key]);

  useEffect(() => {
    const bridge = window.scaprinStation;
    if (!queue || !bridge || busy.current) return;
    const requested = queue.jobs.find(job => job.allowEdit && job.downloadRequested && localDocument(job.id));
    if (requested) {
      busy.current = true;
      void (async () => {
        const source = localDocument(requested.id);
        if (!source) return;
        await api(`jobs/${requested.id}/action`, key, { action: 'download' });
        for (const file of source.files) await bridge.save(file.name, await file.arrayBuffer());
      })().catch(() => {}).finally(() => { busy.current = false; });
      return;
    }
    const next = queue.jobs.find(job => job.status === 'pending' && job.received && localDocument(job.id) &&
      queue.counter.paperSizes.includes(job.paper) &&
      (job.operatorApproved || (job.pages && pageNumbers(job.settings.range, job.pages).length * job.settings.copies <= queue.autoPagesRemaining)));
    if (!next) return;
    busy.current = true;
    void (async () => {
      let dispatch: Job['dispatch'];
      try {
        // Claim after rendering so a customer can still replace a pending file.
        const pages = await preparePrintOutput(next, AbortSignal.timeout(60000)).catch(async error => {
          await api(`jobs/${next.id}/received`, key, {
            received: false, error: 'Scaprin Print could not prepare the file. Ask the operator to check the request.',
          }).catch(() => {});
          throw error;
        });
        dispatch = (await api<Job>(`jobs/${next.id}/action`, key, { action: 'approve' })).dispatch;
        if (!dispatch) throw new Error('Could not obtain the print dispatch.');
        await bridge.print({ ...pages, id: dispatch.id, requestId: next.id, ticket: dispatch.token });
      } catch {
        if (dispatch) {
          await api(`jobs/${next.id}/dispatch`, dispatch.token, { state: 'unconfirmed' }).catch(() => {});
        }
      } finally {
        busy.current = false;
      }
    })();
  }, [key, queue, transfer.states]);

  return null;
}
