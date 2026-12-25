'use client';
import { useEffect, useRef, useState } from 'react';
import { io, type Socket } from 'socket.io-client';
import { api, type Job, type Shop } from './print-client';
import { FileTransport } from './transfer';
import { forgetAllDocuments, forgetDocument, localDocument, prepareDocument, rememberDocument, servePrintWindows, type LocalDocument } from './local-document';
import { printFileError } from './print-limits.mjs';

type Peer = { pc: RTCPeerConnection; transport?: FileTransport; candidates: RTCIceCandidateInit[]; signaling: Promise<void>; timer?: ReturnType<typeof setTimeout> };
const active = (job: Job) => ['draft', 'pending', 'printing'].includes(job.status);
export function usePrintTransfer(owned: Shop | null, job: Job | null, file: File | null, jobs: Job[]) {
  const latest = useRef({ owned, job, file, jobs }); latest.current = { owned, job, file, jobs };
  const socket = useRef<Socket | null>(null), peers = useRef(new Map<string, Peer>()), joined = useRef(new Set<string>());
  const sync = useRef<() => void>(() => {});
  const [states, setStates] = useState<Record<string, string>>({});
  const setState = (id: string, value: string) => setStates(old => ({ ...old, [id]: value }));
  useEffect(() => {
    const s = io({ transports: ['websocket'], reconnection: true }); socket.current = s;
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
    sync.current = () => {
      if (!s.connected) return;
      const { owned, job, jobs } = latest.current;
      const items = [...(owned ? jobs.filter(active) : []), ...(job && active(job) && !jobs.some(item => item.id === job.id) ? [job] : [])];
      const ids = new Set(items.map(item => item.id));
      for (const id of joined.current) if (!ids.has(id)) { s.emit('print:leave', { id }); joined.current.delete(id); clear(id); forgetDocument(id); }
      for (const item of items) if (!joined.current.has(item.id)) {
        joined.current.add(item.id);
        setState(item.id, 'Waiting for the other device. Keep both tabs open.');
        if (owned && jobs.some(ownedItem => ownedItem.id === item.id) && !localDocument(item.id) && item.received) void api(`jobs/${item.id}/received`, owned.token, { received: false }).catch(() => {});
        s.timeout(10_000).emitWithAck('print:join', { id: item.id, token: jobs.some(ownedItem => ownedItem.id === item.id) ? owned?.token : item.token }).then(result => {
          if (result.error) { joined.current.delete(item.id); fail(item.id, result.error); }
        }).catch(() => { joined.current.delete(item.id); fail(item.id, 'Cannot reach the connection server. Retry when online.'); });
      }
    };
    const resync = setInterval(() => sync.current(), 2000);
    s.on('connect', () => { joined.current.clear(); sync.current(); });
    s.on('connect_error', () => { for (const id of joined.current) setState(id, 'Cannot reach the connection server. Check your connection.'); });
    s.on('disconnect', () => { for (const id of joined.current) fail(id, 'Connection lost. Reconnecting…'); joined.current.clear(); });
    s.on('print:peer-left', ({ id }) => { clear(id); setState(id, localDocument(id) ? 'File received on this device.' : 'The other device disconnected. Keep both tabs open to retry.'); });
    s.on('print:ready', async ({ id, config, initiator }) => {
      const context = current(id);
      if (!context || !active(context.item)) return;
      try {
        if (!window.RTCPeerConnection || !crypto.subtle) throw new Error('Device-to-device transfer requires HTTPS. Open this site using its HTTPS address.');
        clear(id); setState(id, 'Connecting directly to the other device…');
        const pc = new RTCPeerConnection(config), peer: Peer = { pc, candidates: [], signaling: Promise.resolve() }; peers.current.set(id, peer);
        const attach = (channel: RTCDataChannel) => {
          channel.onopen = () => {
            clearTimeout(peer.timer);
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
              progress: value => { if (value.phase !== 'done' || !context.receiver) setState(id, value.phase === 'done' ? 'File sent. Waiting for the shop to check it…' : `${context.receiver ? 'Receiving' : 'Sending'} file… ${Math.floor(value.bytes / Math.max(1, value.total) * 100)}%`); },
              error: message => fail(id, message),
            }, context.receiver);
            peer.transport = transport;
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
        pc.onicecandidate = event => { if (event.candidate) s.emit('print:signal', { id, kind: 'candidate', value: event.candidate.toJSON() }); };
        pc.ondatachannel = event => attach(event.channel);
        pc.onconnectionstatechange = () => { if (pc.connectionState === 'failed') fail(id, 'Could not connect the devices. Try the same Wi-Fi, or ask the administrator to configure TURN.'); };
        peer.timer = setTimeout(() => fail(id, 'Connection timed out. Keep both devices online. Some networks require a TURN relay.'), 40_000);
        if (initiator) {
          attach(pc.createDataChannel('droply-print', { ordered: true }));
          await pc.setLocalDescription(await pc.createOffer());
          if (peers.current.get(id) === peer) s.emit('print:signal', { id, kind: 'offer', value: pc.localDescription?.toJSON() });
        }
      } catch (error) { fail(id, (error as Error).message); }
    });
    s.on('print:signal', message => {
      const peer = peers.current.get(message.id);
      if (!peer) return;
      peer.signaling = peer.signaling.then(async () => {
        if (peers.current.get(message.id) !== peer) return;
        if (message.kind === 'candidate') {
          if (peer.pc.remoteDescription) await peer.pc.addIceCandidate(message.value); else peer.candidates.push(message.value);
        } else {
          await peer.pc.setRemoteDescription(message.value);
          for (const candidate of peer.candidates) await peer.pc.addIceCandidate(candidate);
          peer.candidates = [];
          if (message.kind === 'offer') { await peer.pc.setLocalDescription(await peer.pc.createAnswer()); s.emit('print:signal', { id: message.id, kind: 'answer', value: peer.pc.localDescription?.toJSON() }); }
        }
      }).catch(() => fail(message.id, 'Could not negotiate the connection. Retry the transfer.'));
    });
    return () => { clearInterval(resync); unbind(); s.removeAllListeners(); s.disconnect(); for (const id of peers.current.keys()) clear(id); joined.current.clear(); forgetAllDocuments(); };
  }, []);
  const key = `${owned?.token || ''}:${job?.id || ''}:${job?.status || ''}:${jobs.map(item => `${item.id}:${item.status}`).join(',')}`;
  useEffect(() => { sync.current(); }, [key]);
  const retry = (id: string) => { socket.current?.emit('print:leave', { id }); joined.current.delete(id); sync.current(); };
  return { states, retry };
}
