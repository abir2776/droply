'use client';
import { useEffect, useRef, useState } from 'react';
import { io, type Socket } from 'socket.io-client';
import { api, jobFiles, samePrintFile, type Job, type Shop } from './print-client';
import { FileTransport } from './transfer';
import { forgetAllDocuments, forgetDocument, localDocument, prepareDocument, rememberDocument, type LocalDocument } from './local-document';
import { printFileError } from './print-limits.mjs';
import { prepareCombinedSheet } from './combined-sheet';

type Peer = { attempt: number; pc: RTCPeerConnection; abort: AbortController; transport?: FileTransport; candidates: RTCIceCandidateInit[]; signaling: Promise<void>; timer?: ReturnType<typeof setTimeout> };
const active = (job: Job) => ['draft', 'pending', 'printing'].includes(job.status);
const connectionError = 'Could not connect to the shop over the Internet. Keep both tabs open, check both devices are online, and retry.';
export function usePrintTransfer(owned: Shop | null, sending: Job[], files: ReadonlyMap<string, File[]>, jobs: Job[], accountEmail?: string | null, receiverToken?: string) {
  const latest = useRef({ owned, sending, files, jobs }); latest.current = { owned, sending, files, jobs };
  const peers = useRef(new Map<string, Peer>());
  const sync = useRef<() => void>(() => {});
  const retry = useRef<(id: string) => void>(() => {});
  const [states, setStates] = useState<Record<string, string>>({});
  const setState = (id: string, value: string) => setStates(old => ({ ...old, [id]: value }));
  useEffect(() => {
    const s = io({ transports: ['websocket'], addTrailingSlash: false, reconnection: true });
    const joined = new Map<string, symbol>();
    const receivedIds = new Set<string>();
    const relayRetries = new Set<string>();
    const current = (id: string) => {
      const { owned, sending, jobs } = latest.current;
      const job = sending.find(item => item.id === id);
      if (job) return { item: job, secret: job.token!, receiver: false };
      if (owned) { const item = jobs.find(item => item.id === id); if (item) return { item, secret: receiverToken, receiver: true }; }
    };
    const clear = (id: string) => {
      const peer = peers.current.get(id);
      if (peer) { clearTimeout(peer.timer); peer.abort.abort(); peer.transport?.dispose(); peer.pc.onconnectionstatechange = null; peer.pc.close(); peers.current.delete(id); }
    };
    const fail = (id: string, error: string) => { clear(id); setState(id, error); };
    const syncJobs = () => {
      const { owned, sending, jobs } = latest.current;
      const items = [...(owned ? jobs.filter(active) : []), ...sending.filter(active)];
      const ids = new Set(items.map(item => item.id));
      for (const id of joined.keys()) if (!ids.has(id)) { if (s.connected) s.emit('print:leave', { id }); joined.delete(id); clear(id); }
      for (const id of receivedIds) if (!ids.has(id)) { receivedIds.delete(id); forgetDocument(id); }
      for (const id of relayRetries) if (!ids.has(id)) relayRetries.delete(id);
      if (!s.connected) return;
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
        s.timeout(10_000).emitWithAck('print:join', { id: item.id, token: context.secret }).then(result => {
          if (result.error) joinFailed(result.error);
        }).catch(() => joinFailed('Cannot reach the connection server. Retry when online.'));
      }
    };
    sync.current = syncJobs;
    retry.current = id => {
      clear(id);
      if (s.connected) s.emit('print:leave', { id });
      joined.delete(id);
      syncJobs();
    };
    const resync = setInterval(syncJobs, receiverToken ? 750 : 1500);
    s.on('connect', () => { joined.clear(); syncJobs(); });
    s.on('connect_error', () => { for (const id of joined.keys()) setState(id, 'Cannot reach the connection server. Check your connection.'); });
    s.on('disconnect', () => { for (const id of joined.keys()) fail(id, 'Connection lost. Reconnecting…'); joined.clear(); });
    s.on('print:peer-left', ({ id }) => { clear(id); setState(id, localDocument(id) ? 'File received on this device.' : 'The other device disconnected. Keep both tabs open to retry.'); });
    s.on('print:ready', async ({ id, config, initiator, attempt }) => {
      const context = current(id);
      if (!context || !active(context.item) || !joined.has(id)) return;
      let peer: Peer | undefined;
      try {
        if (!window.RTCPeerConnection || !crypto.subtle) throw new Error('Device-to-device transfer requires HTTPS. Open this site using its HTTPS address.');
        clear(id);
        setState(id, 'Connecting over the Internet…');
        const useRelay = relayRetries.has(id);
        const pc = new RTCPeerConnection(useRelay ? { ...config, iceTransportPolicy: 'relay' } : config);
        const connection: Peer = { attempt, pc, abort: new AbortController(), candidates: [], signaling: Promise.resolve() };
        peer = connection;
        peers.current.set(id, connection);
        const attach = (channel: RTCDataChannel) => {
          const startTransfer = () => {
            if (connection.transport || peers.current.get(id) !== connection) return;
            clearTimeout(connection.timer);
            let lastProgress = '';
            const expected = jobFiles(context.item);
            const combined = expected.length > 1;
            const originals: File[] = [];
            const transport = new FileTransport(channel, {
              offer: files => {
                const matches = files.length === expected.length && files.every((file, index) => samePrintFile(file, expected[index]) && !printFileError(file));
                transport.accept(matches);
                if (!matches) fail(id, 'The files do not match this print request.');
              },
              received: received => {
                URL.revokeObjectURL(received.url);
                originals.push(new File([received.blob], received.name, { type: received.type }));
                if (originals.length !== expected.length) return;
                const files = originals.splice(0);
                if (combined) setState(id, 'Preparing the combined sheet…');
                void (async () => {
                  let document: LocalDocument;
                  try {
                    const receiver = { id, secret: context.secret, signal: connection.abort.signal };
                    document = combined
                      ? await prepareCombinedSheet(files, context.item.paper, receiver)
                      : await prepareDocument(files[0], receiver);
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
                  rememberDocument(id, document);
                  receivedIds.add(id);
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
              const files = latest.current.files.get(id);
              if (!files || files.length !== expected.length || !files.every((file, index) => samePrintFile(file, expected[index]))) {
                setState(id, combined ? 'Select the same files again to transfer them to the shop.' : 'Select the same document again to transfer it to the shop.');
                return;
              }
              const invalid = files.map(printFileError).find(Boolean);
              if (invalid) { fail(id, invalid); return; }
              void transport.send(files, combined).catch(error => { if (peers.current.get(id) === peer) fail(id, error.message); });
            }
          };
          channel.onclose = () => { if (peers.current.get(id) === peer) fail(id, localDocument(id) ? 'File received on this device.' : 'Transfer connection closed. Retry with both tabs open.'); };
          channel.onerror = () => { if (peers.current.get(id) === peer) fail(id, 'Transfer interrupted. Retry with both tabs open.'); };
          channel.onopen = startTransfer;
          if (channel.readyState === 'open') startTransfer();
        };
        pc.onicecandidate = event => { if (event.candidate && peers.current.get(id) === peer) s.emit('print:signal', { id, attempt, kind: 'candidate', value: event.candidate.toJSON() }); };
        pc.ondatachannel = event => attach(event.channel);
        const retryConnection = () => {
          if (peers.current.get(id) !== connection) return;
          const hasTurn = (config as RTCConfiguration).iceServers?.some(server =>
            [server.urls].flat().some(url => /^turns?:/.test(url)));
          if (initiator && !useRelay && config.iceTransportPolicy !== 'relay' && hasTurn) {
            relayRetries.add(id);
            retry.current(id);
          } else {
            fail(id, connectionError);
          }
        };
        pc.onconnectionstatechange = () => { if (pc.connectionState === 'failed') retryConnection(); };
        connection.timer = setTimeout(retryConnection, 40_000);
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
    return () => { clearInterval(resync); s.removeAllListeners(); s.disconnect(); for (const id of peers.current.keys()) clear(id); joined.clear(); forgetAllDocuments(); };
  }, [accountEmail, receiverToken]);
  const key = `${owned?.code || ''}:${[...sending, ...jobs].map(item => `${item.id}:${item.status}`).join(',')}`;
  useEffect(() => { sync.current(); }, [key]);
  return { states, retry: (id: string) => retry.current(id) };
}
