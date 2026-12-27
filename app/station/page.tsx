'use client';

import { useEffect, useRef, useState } from 'react';
import { usePrintTransfer } from '../../lib/use-print-transfer';
import { localDocument } from '../../lib/local-document';
import { api, type Job, type Shop } from '../../lib/print-client';
import { preparePrintOutput, type PrintOutput } from '../../lib/print-output';

declare global {
  interface Window {
    scaprinStation?: { key: () => Promise<string>; print: (output: PrintOutput) => Promise<string> };
  }
}

export default function Station() {
  const [key, setKey] = useState('');
  const [queue, setQueue] = useState<{ counter: Shop; jobs: Job[] } | null>(null);
  const busy = useRef(false);
  const attempted = useRef(new Set<string>());
  const transfer = usePrintTransfer(queue?.counter ?? null, null, null, queue?.jobs ?? [], null, key || undefined);

  useEffect(() => {
    void window.scaprinStation?.key().then(setKey).catch(() => {});
  }, []);

  useEffect(() => {
    if (!key) return;
    let stopped = false, timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const result = await api<{ counter: Shop; jobs: Job[] }>('station', key);
        if (!stopped) {
          setQueue(result);
          const active = new Set(result.jobs.map(item => item.id));
          for (const id of attempted.current) if (!active.has(id)) attempted.current.delete(id);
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
    const next = queue.jobs.find(job => job.status === 'pending' && job.received && localDocument(job.id) && !attempted.current.has(job.id));
    if (!next) return;
    attempted.current.add(next.id);
    busy.current = true;
    void (async () => {
      let dispatch: Job['dispatch'];
      try {
        // Claim after rendering so a customer can still replace a pending file.
        const pages = await preparePrintOutput(next, AbortSignal.timeout(60000));
        dispatch = (await api<Job>(`jobs/${next.id}/action`, key, { action: 'approve' })).dispatch;
        if (!dispatch) throw new Error('Could not obtain the print dispatch.');
        await bridge.print({ ...pages, id: dispatch.id, requestId: next.id, ticket: dispatch.token });
      } catch {
        if (dispatch) {
          await api(`jobs/${next.id}/dispatch`, dispatch.token, { state: 'unconfirmed' }).catch(() => {});
        } else {
          await api(`jobs/${next.id}/received`, key, {
            received: false, error: 'Automatic printing could not prepare the file. Ask the operator to check the request.',
          }).catch(() => {});
        }
      } finally {
        busy.current = false;
      }
    })();
  }, [key, queue, transfer.states]);

  return null;
}
