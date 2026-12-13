'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { io, type Socket } from 'socket.io-client';
import { FileTransport, type FileMeta, type ReceivedFile, type TransferProgress } from './transfer';

export type Mode = 'wifi' | 'internet' | 'bluetooth';
export type Role = 'receive' | 'send';
type Stage = 'idle' | 'creating' | 'waiting' | 'pending' | 'connecting' | 'connected' | 'closed';
type Reply = { error?: string; code: string; expires: number; verification?: string; relayAvailable?: boolean };

export function useSession() {
  const [stage, setStage] = useState<Stage>('idle');
  const [online, setOnline] = useState(false);
  const [error, setError] = useState('');
  const [code, setCode] = useState('');
  const [expires, setExpires] = useState(0);
  const [request, setRequest] = useState<{ name: string; verification: string } | null>(null);
  const [verification, setVerification] = useState('');
  const [relayAvailable, setRelayAvailable] = useState(true);
  const [offer, setOffer] = useState<FileMeta[] | null>(null);
  const [received, setReceived] = useState<ReceivedFile[]>([]);
  const [progress, setProgress] = useState<TransferProgress | null>(null);
  const [sending, setSending] = useState(false);
  const socket = useRef<Socket | null>(null);
  const pc = useRef<RTCPeerConnection | null>(null);
  const transport = useRef<FileTransport | null>(null);
  const roleRef = useRef<Role>('receive');
  const active = useRef(false);
  const candidates = useRef<RTCIceCandidateInit[]>([]);
  const urls = useRef<string[]>([]);
  const connectTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearConnection = useCallback(() => {
    if (connectTimer.current) clearTimeout(connectTimer.current);
    transport.current?.dispose(); transport.current = null;
    if (pc.current) { pc.current.onconnectionstatechange = null; pc.current.close(); pc.current = null; }
    candidates.current = []; setSending(false); setOffer(null);
  }, []);

  useEffect(() => {
    const s = io({ autoConnect: true, reconnectionAttempts: 4, timeout: 12_000 });
    socket.current = s;
    const fail = (message: string) => { clearConnection(); active.current = false; setStage('closed'); setError(message); s.emit('room:leave', {}); };
    s.on('connect', () => { setOnline(true); setError(''); });
    s.on('connect_error', () => { setOnline(false); setError('Cannot reach the pairing server. Check your connection and refresh.'); });
    s.on('disconnect', () => { setOnline(false); if (active.current) fail('Server connection lost. Pair again when you are back online.'); });
    s.on('session:closed', ({ reason }) => { if (active.current) { clearConnection(); active.current = false; setStage('closed'); setError(reason); setRequest(null); } });
    s.on('peer:request', value => { setRequest(value); setVerification(value.verification); });
    s.on('peer:withdrawn', () => { setRequest(null); setVerification(''); });
    s.on('peer:ready', async ({ config, initiator, expires: expiry, relayAvailable: relay }) => {
      try {
        if (!active.current) return;
        if (!window.RTCPeerConnection || !window.crypto?.subtle) throw new Error('Use an up-to-date browser over HTTPS (or localhost) for secure transfers.');
        clearConnection(); setRequest(null); setStage('connecting'); setExpires(expiry); setRelayAvailable(relay);
        const peer = new RTCPeerConnection(config); pc.current = peer;
        const attach = (channel: RTCDataChannel) => {
          channel.onopen = () => {
            if (connectTimer.current) clearTimeout(connectTimer.current);
            setStage('connected'); setError('');
            transport.current = new FileTransport(channel, {
              offer: setOffer,
              received: file => { urls.current.push(file.url); setReceived(old => [...old, file]); },
              progress: setProgress,
              error: fail,
            }, roleRef.current === 'receive');
          };
          channel.onclose = () => { if (active.current && pc.current === peer) fail('The transfer connection closed. Pair again to continue.'); };
          channel.onerror = () => { if (pc.current === peer) fail('The connection ended or was interrupted. Pair again to continue.'); };
        };
        peer.onicecandidate = event => { if (event.candidate) s.emit('signal', { kind: 'candidate', value: event.candidate.toJSON() }); };
        peer.onconnectionstatechange = () => {
          if (peer.connectionState === 'failed') fail('Could not connect the devices. Try a shared hotspot, or configure TURN for mobile internet.');
        };
        peer.ondatachannel = event => attach(event.channel);
        connectTimer.current = setTimeout(() => fail('Connection timed out. Check the network, disable Wi-Fi client isolation, or configure TURN for mobile internet.'), 40_000);
        if (initiator) {
          attach(peer.createDataChannel('droply-files', { ordered: true }));
          const description = await peer.createOffer();
          if (pc.current !== peer) return;
          await peer.setLocalDescription(description);
          if (pc.current !== peer) return;
          s.emit('signal', { kind: 'offer', value: peer.localDescription?.toJSON() });
        }
      } catch (e) { fail(e instanceof Error ? e.message : 'Unable to connect.'); }
    });
    // Serialize remote descriptions and candidates to avoid negotiation races.
    let signaling = Promise.resolve();
    s.on('signal', message => {
      signaling = signaling.then(async () => {
        const peer = pc.current;
        if (!peer) return;
        if (message.kind === 'candidate') {
          if (peer.remoteDescription) await peer.addIceCandidate(message.value);
          else candidates.current.push(message.value);
        } else {
          await peer.setRemoteDescription(message.value);
          for (const candidate of candidates.current) await peer.addIceCandidate(candidate);
          candidates.current = [];
          if (message.kind === 'offer') {
            await peer.setLocalDescription(await peer.createAnswer());
            s.emit('signal', { kind: 'answer', value: peer.localDescription?.toJSON() });
          }
        }
      }).catch(() => fail('Connection negotiation failed. Please pair the devices again.'));
    });
    return () => { active.current = false; s.removeAllListeners(); s.disconnect(); clearConnection(); urls.current.forEach(url => URL.revokeObjectURL(url)); urls.current = []; };
  }, [clearConnection]);

  const call = useCallback(async (event: string, payload: object): Promise<Reply> => {
    const s = socket.current;
    if (!s?.connected) throw new Error('Pairing server is offline. Wait for the connection or refresh.');
    const result = await s.timeout(10_000).emitWithAck(event, payload);
    if (result.error) throw new Error(result.error);
    return result;
  }, []);

  const reset = useCallback(() => {
    active.current = false; socket.current?.emit('room:leave', {}); clearConnection();
    setStage('idle'); setCode(''); setError(''); setRequest(null); setVerification(''); setProgress(null); setExpires(0);
    // Completed downloads stay available until the page is closed.
  }, [clearConnection]);
  const clearReceived = () => {
    urls.current.forEach(url => URL.revokeObjectURL(url));
    urls.current = []; setReceived([]);
  };
  const create = async (mode: Mode) => {
    if (mode === 'bluetooth') return;
    setError(''); setStage('creating'); roleRef.current = 'receive';
    try { const r = await call('room:create', { mode }); active.current = true; setCode(r.code); setExpires(r.expires); setRelayAvailable(Boolean(r.relayAvailable)); setStage('waiting'); }
    catch (e) { setStage('idle'); setError(e instanceof Error ? e.message : 'Unable to create a session.'); }
  };
  const join = async (joinCode: string, mode: Mode, name: string) => {
    if (mode === 'bluetooth') return;
    setError(''); setStage('creating'); roleRef.current = 'send';
    try { const r = await call('room:join', { code: joinCode, mode, name }); active.current = true; setCode(r.code); setExpires(r.expires); setVerification(r.verification || ''); setStage('pending'); }
    catch (e) { setStage('idle'); setError(e instanceof Error ? e.message : 'Unable to join.'); }
  };
  const approve = async (accept: boolean) => {
    try { await call('peer:approve', { accept }); setRequest(null); if (!accept) setVerification(''); }
    catch (e) { setError(e instanceof Error ? e.message : 'Unable to approve.'); }
  };
  const send = async (files: File[]) => {
    if (!transport.current || sending) return;
    setSending(true); setError(''); setProgress(null);
    try { await transport.current.send(files); }
    catch (e) { setError(e instanceof Error ? e.message : 'Transfer failed.'); }
    finally { setSending(false); }
  };
  const acceptFiles = (accept: boolean) => { try { transport.current?.accept(accept); setOffer(null); } catch (e) { setError(e instanceof Error ? e.message : 'Connection lost.'); } };
  return { stage, online, error, setError, code, expires, request, verification, relayAvailable, offer, received, progress, sending, create, join, approve, reset, send, acceptFiles, clearReceived };
}
