'use client';
import { useEffect, useRef, useState } from 'react';
import { io, type Socket } from 'socket.io-client';
import { api, type Job, type Shop } from './print-client';
import { FileTransport } from './transfer';
import { forgetAllDocuments, forgetDocument, localDocument, prepareDocument, rememberDocument, servePrintWindows, type LocalDocument } from './local-document';
import { printFileError } from './print-limits.mjs';

export type TransferMode = 'wifi' | 'internet';
type Peer = { attempt: number; pc: RTCPeerConnection; transport?: FileTransport; candidates: RTCIceCandidateInit[]; signaling: Promise<void>; timer?: ReturnType<typeof setTimeout> };
const active = (job: Job) => ['draft', 'pending', 'printing'].includes(job.status);
export function usePrintTransfer(owned: Shop | null, job: Job | null, file: File | null, jobs: Job[], mode: TransferMode) {
  const latest = useRef({ owned, job, file, jobs, mode }); latest.current = { owned, job, file, jobs, mode };
  const peers = useRef(new Map<string, Peer>());
  const sync = useRef<() => void>(() => {});
  const retry = useRef<(id: string, mode?: TransferMode) => void>(() => {});
  const [states, setStates] = useState<Record<string, string>>({});
  const setState = (id: string, value: string) => setStates(old => ({ ...old, [id]: value }));
  useEffect(() => {
    const s = io({ transports: ['websocket'], reconnection: true });
    const joined = new Map<string, symbol>();
    const unbind = servePrintWindows();
    const current = (id: string) => {
      const { owned, job, jobs } = latest.current;
      if (owned) { const item = jobs.find(item => item.id === id); if (item) return { item, secret: owned.token!, receiver: true }; }
      if (job?.id === id) return { item: job, secret: job.token!, receiver: false };
    };
    const clear = (id: string) => {
      const peer = peers.current.get(id);
      if (peer) { clearTimeout(peer.timer); peer.transport?.dispose(); peer.pc.onconnectionstatechange = null; peer.pc.close(); peers.current.delete(id); }
    };
    const fail = (id: string, error: string) => { clear(id); setState(id, error); };
    const syncJobs = (retryMode?: TransferMode) => {
      if (!s.connected) return;
      const { owned, job, jobs } = latest.current;
      const items = [...(owned ? jobs.filter(active) : []), ...(job && active(job) && !jobs.some(item => item.id === job.id) ? [job] : [])];
      const ids = new Set(items.map(item => item.id));
      for (const id of joined.keys()) if (!ids.has(id)) { s.emit('print:leave', { id }); joined.delete(id); clear(id); forgetDocument(id); }
      for (const item of items) if (!joined.has(item.id)) {
        const join = Symbol();
        joined.set(item.id, join);
        setState(item.id, 'Waiting for the other device. Keep both tabs open.');
        const context = current(item.id)!;
        if (context.receiver && !localDocument(item.id) && item.received) void api(`jobs/${item.id}/received`, context.secret, { received: false }).catch(() => {});
        const joinFailed = (message: string) => {
          if (joined.get(item.id) !== join) return;
          joined.delete(item.id);
          fail(item.id, message);
        };
        const options = context.receiver ? {} : { mode: retryMode ?? latest.current.mode };
        s.timeout(10_000).emitWithAck('print:join', { id: item.id, token: context.secret, ...options }).then(result => {
          if (result.error) joinFailed(result.error);
        }).catch(() => joinFailed('Cannot reach the connection server. Retry when online.'));
      }
    };
    sync.current = syncJobs;
    retry.current = (id, mode) => {
      clear(id);
      if (s.connected) s.emit('print:leave', { id });
      joined.delete(id);
      syncJobs(mode);
    };
    const resync = setInterval(syncJobs, 2000);
    s.on('connect', () => { joined.clear(); syncJobs(); });
    s.on('connect_error', () => { for (const id of joined.keys()) setState(id, 'Cannot reach the connection server. Check your connection.'); });
    s.on('disconnect', () => { for (const id of joined.keys()) fail(id, 'Connection lost. Reconnecting…'); joined.clear(); });
    s.on('print:peer-left', ({ id }) => { clear(id); setState(id, localDocument(id) ? 'File received on this device.' : 'The other device disconnected. Keep both tabs open to retry.'); });
    s.on('print:ready', async ({ id, config, initiator, mode, attempt }) => {
      const context = current(id);
      if (!context || !active(context.item) || !joined.has(id)) return;
      const local = mode === 'wifi';
      const connectionError = local
        ? 'Could not connect over Wi-Fi. Join the same Wi-Fi or hotspot on both devices, or switch to Internet.'
        : 'Could not connect over the Internet. Keep both devices online, or try Wi-Fi / hotspot if they are nearby.';
      let peer: Peer | undefined;
      try {
        if (!window.RTCPeerConnection || !crypto.subtle) throw new Error('Device-to-device transfer requires HTTPS. Open this site using its HTTPS address.');
        clear(id);
        setState(id, local ? 'Connecting over Wi-Fi / hotspot…' : 'Connecting over the Internet…');
        const pc = new RTCPeerConnection(config);
        const connection: Peer = { attempt, pc, candidates: [], signaling: Promise.resolve() };
        peer = connection;
        peers.current.set(id, connection);
        const attach = (channel: RTCDataChannel) => {
          channel.onopen = () => {
            if (peers.current.get(id) !== connection) return;
            clearTimeout(connection.timer);
            let lastProgress = '';
            const transport = new FileTransport(channel, {
              offer: files => {
                const invalid = files.length !== 1 || files[0].name !== context.item.name || files[0].size !== context.item.size || printFileError(files[0]);
                if (invalid) { transport.accept(false); fail(id, 'Unsupported file or file exceeds the 20 MB maximum.'); } else transport.accept(true);
              },
              received: received => {
                URL.revokeObjectURL(received.url);
                void (async () => {
                  let document: LocalDocument;
                  try {
                    document = await prepareDocument(new File([received.blob], received.name, { type: received.type }));
                    if (context.item.pages !== null && document.pages !== context.item.pages) {
                      document.dispose();
                      throw new Error('Page count differs between devices. Choose a fresh copy of the document.');
                    }
                  } catch (error) {
                    if (peers.current.get(id) === peer) {
                      const message = error instanceof Error ? error.message : 'The shop could not read the document.';
                      await api(`jobs/${id}/received`, context.secret, { received: false, error: message.slice(0, 200) }).catch(() => {});
                    }
                    throw error;
                  }
                  if (peers.current.get(id) !== peer) { document.dispose(); return; }
                  rememberDocument(id, document, context.secret);
                  await api(`jobs/${id}/received`, context.secret, { received: true, pages: document.pages });
                  if (peers.current.get(id) === peer) setState(id, 'File received on this device.');
                })().catch(error => {
                  if (peers.current.get(id) !== peer) return;
                  forgetDocument(id);
                  fail(id, error.message);
                });
              },
              progress: value => {
                if (value.phase === 'done' && context.receiver) return;
                const progress = value.phase === 'done' ? 'File sent. Waiting for the shop to check it…'
                  : value.phase === 'verifying' ? (context.receiver ? 'Verifying the received file…' : 'Preparing the file for transfer…')
                  : `${context.receiver ? 'Receiving' : 'Sending'} file… ${Math.floor(value.bytes / Math.max(1, value.total) * 100)}%`;
                if (progress === lastProgress) return;
                lastProgress = progress;
                setState(id, progress);
              },
              error: message => fail(id, message),
            }, context.receiver);
            connection.transport = transport;
            if (!context.receiver) {
              const file = latest.current.file;
              if (!file || file.name !== context.item.name || file.size !== context.item.size) { setState(id, 'Select the same document again to transfer it to the shop.'); return; }
              const invalid = printFileError(file);
              if (invalid) { fail(id, invalid); return; }
              void transport.send([file]).catch(error => { if (peers.current.get(id) === peer) fail(id, error.message); });
            }
          };
          channel.onclose = () => { if (peers.current.get(id) === peer) fail(id, localDocument(id) ? 'File received on this device.' : 'Transfer connection closed. Retry with both tabs open.'); };
          channel.onerror = () => { if (peers.current.get(id) === peer) fail(id, 'Transfer interrupted. Retry with both tabs open.'); };
        };
        pc.onicecandidate = event => { if (event.candidate && peers.current.get(id) === peer) s.emit('print:signal', { id, attempt, kind: 'candidate', value: event.candidate.toJSON() }); };
        pc.ondatachannel = event => attach(event.channel);
        pc.onconnectionstatechange = () => { if (pc.connectionState === 'failed') fail(id, connectionError); };
        connection.timer = setTimeout(() => fail(id, connectionError), local ? 15_000 : 40_000);
        if (initiator) {
          attach(pc.createDataChannel('droply-print', { ordered: true }));
          await pc.setLocalDescription(await pc.createOffer());
          if (peers.current.get(id) === peer) s.emit('print:signal', { id, attempt, kind: 'offer', value: pc.localDescription?.toJSON() });
        }
      } catch (error) { if (!peer || peers.current.get(id) === peer) fail(id, (error as Error).message); }
    });
    s.on('print:signal', message => {
      const peer = peers.current.get(message.id);
      if (!peer || message.attempt !== peer.attempt) return;
      peer.signaling = peer.signaling.then(async () => {
        if (peers.current.get(message.id) !== peer) return;
        if (message.kind === 'candidate') {
          if (peer.pc.remoteDescription) await peer.pc.addIceCandidate(message.value); else peer.candidates.push(message.value);
        } else {
          await peer.pc.setRemoteDescription(message.value);
          for (const candidate of peer.candidates) await peer.pc.addIceCandidate(candidate);
          peer.candidates = [];
          if (message.kind === 'offer') {
            await peer.pc.setLocalDescription(await peer.pc.createAnswer());
            if (peers.current.get(message.id) === peer) s.emit('print:signal', { id: message.id, attempt: peer.attempt, kind: 'answer', value: peer.pc.localDescription?.toJSON() });
          }
        }
      }).catch(() => { if (peers.current.get(message.id) === peer) fail(message.id, 'Could not negotiate the connection. Retry the transfer.'); });
    });
    return () => { clearInterval(resync); unbind(); s.removeAllListeners(); s.disconnect(); for (const id of peers.current.keys()) clear(id); joined.clear(); forgetAllDocuments(); };
  }, []);
  const key = `${owned?.token || ''}:${job?.id || ''}:${job?.status || ''}:${jobs.map(item => `${item.id}:${item.status}`).join(',')}`;
  useEffect(() => { sync.current(); }, [key]);
  return { states, retry: (id: string, mode?: TransferMode) => retry.current(id, mode) };
}
