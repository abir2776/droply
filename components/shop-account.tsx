'use client';

import { useEffect, useState } from 'react';
import { ArrowRight, QrCode } from 'lucide-react';
import { api, type Account, type Profile } from '../lib/print-client';

export function AccountForm({ account, mode, setMode, submit, busy }: {
  account: Account | null;
  mode: 'login' | 'register';
  setMode: (mode: 'login' | 'register') => void;
  submit: (mode: 'login' | 'register', data: { email: string; password: string }) => void;
  busy: boolean;
}) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  return <section className="setup-card">
    <h1>{mode === 'register' ? 'Create your account' : 'Log in to Scaprin'}</h1>
    <p className="muted">Manage a permanent shop QR or access your office print queue.</p>
    <form onSubmit={event => { event.preventDefault(); submit(mode, { email, password }); }}>
      <label>Email<input type="email" autoComplete="username" maxLength={150} value={email} onChange={event => setEmail(event.target.value)} required /></label>
      <label>Password<input type="password" autoComplete={mode === 'register' ? 'new-password' : 'current-password'} minLength={mode === 'register' ? 10 : undefined} maxLength={128} value={password} onChange={event => setPassword(event.target.value)} required /></label>
      <button className="primary full" disabled={busy || !account}>{mode === 'register' ? 'Register' : 'Log in'} <ArrowRight size={16} /></button>
    </form>
    <div className="or-divider">or use your Google account</div>
    {account?.google ? <GoogleLink>Continue with Google</GoogleLink> :
      <button className="secondary full" disabled>Continue with Google</button>}
    {account && !account.google && <p className="fine-print">Google sign-in is currently unavailable.</p>}
    <button className="text-button" onClick={() => { setPassword(''); setMode(mode === 'register' ? 'login' : 'register'); }}>
      {mode === 'register' ? 'Already registered? Log in' : 'New to Scaprin? Register'}
    </button>
  </section>;
}

export function GoogleLink({ children }: { children: string }) {
  return <a className="secondary full" href="/api/account/google" onClick={() => {
    sessionStorage.setItem('scaprin-google-return', location.hash || 'dashboard');
  }}>{children}</a>;
}

export function ProfileForm({ profile, submit, busy, cancel }: {
  profile?: Profile;
  submit: (data: object) => void;
  busy: boolean;
  cancel?: () => void;
}) {
  const [name, setName] = useState(profile?.name || '');
  const [operator, setOperator] = useState(profile?.operator || '');
  const [phone, setPhone] = useState(profile?.phone || '');
  const [kind, setKind] = useState(profile?.kind || 'shop');
  const [paper, setPaper] = useState(profile?.paper || 'A4');
  const [sides, setSides] = useState(profile?.sides || 'single');
  const [defaultColour, setDefaultColour] = useState(profile?.defaultColour || 'bw');
  const [bw, setBw] = useState(String(profile?.bw ?? 2));
  const [colour, setColour] = useState(String(profile?.colour ?? 10));
  return <section className="setup-card">
    <h2>{profile ? 'Counter profile' : 'Set up your print counter'}</h2>
    <form onSubmit={event => { event.preventDefault(); submit({ name, operator, phone, kind, paper, sides, defaultColour, bw, colour }); }}>
      <label>Counter type<select value={kind} onChange={event => setKind(event.target.value as Profile['kind'])}><option value="shop">Print shop</option><option value="office">Private office</option></select></label>
      <label>{kind === 'shop' ? 'Shop name' : 'Office name'}<input value={name} onChange={event => setName(event.target.value)} maxLength={60} required /></label>
      <div className="settings-row">
        <label>Operator name<input value={operator} onChange={event => setOperator(event.target.value)} maxLength={60} required /></label>
        <label>Phone number<input type="tel" autoComplete="tel" value={phone} onChange={event => setPhone(event.target.value)} maxLength={30} required /></label>
      </div>
      <label>Paper size<select value={paper} onChange={event => setPaper(event.target.value)}>{['A4', 'Letter', 'Legal', 'A3'].map(size => <option key={size}>{size}</option>)}</select></label>
      <div className="settings-row">
        <label>Default sides<select value={sides} onChange={event => setSides(event.target.value as Profile['sides'])}><option value="single">Single sided</option><option value="double">Double sided</option></select></label>
        <label>Default colour<select value={defaultColour} onChange={event => setDefaultColour(event.target.value as Profile['defaultColour'])}><option value="bw">Black & white</option><option value="colour">Colour</option></select></label>
      </div>
      <div className="settings-row">
        <label>B&W / page (৳)<input type="number" min="0" max="1000" step="0.01" value={bw} onChange={event => setBw(event.target.value)} required /></label>
        <label>Colour / page (৳)<input type="number" min="0" max="1000" step="0.01" value={colour} onChange={event => setColour(event.target.value)} required /></label>
      </div>
      {kind === 'office' && <p className="fine-print">Office members need an invitation. You control the queue and printing from this dashboard.</p>}
      {profile && kind !== profile.kind && <p className="fine-print">Changing the counter type closes active requests and turns off automatic printing.</p>}
      <button className="primary full" disabled={busy}>{profile ? 'Save profile' : 'Register counter & create QR'} <QrCode size={17} /></button>
      {cancel && <button type="button" className="text-button" onClick={cancel}>Close settings</button>}
    </form>
  </section>;
}

type Member = { id: number; user__email: string };

export function OfficeMembers() {
  const [members, setMembers] = useState<Member[] | null>(null);
  const [invite, setInvite] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let mounted = true;
    api<Member[]>('office/members').then(data => { if (mounted) setMembers(data); }).catch(err => { if (mounted) setError(err.message); });
    return () => { mounted = false; };
  }, []);
  async function change(action: 'invite' | 'remove', id?: number) {
    setBusy(true);
    setError('');
    try {
      const result = await api<{ invite?: string }>('office/members', undefined, { action, id });
      if (result.invite) setInvite(`${location.origin}/#invite=${result.invite}`);
      if (id) setMembers(current => current?.filter(member => member.id !== id) ?? null);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return <section className="setup-card">
    <h2>Office access</h2>
    <p className="muted">Send a one-use invitation to each employee. Links expire in 24 hours.</p>
    <button className="secondary" disabled={busy} onClick={() => void change('invite')}>Create invitation link</button>
    {invite && <label>Invitation link<input value={invite} readOnly onFocus={event => event.target.select()} /></label>}
    {members?.length ? <ul className="office-list">{members.map(member => <li key={member.id}>{member.user__email} <button className="text-button" disabled={busy} onClick={() => void change('remove', member.id)}>Remove access</button></li>)}</ul> : members && <p className="fine-print">No employees have joined yet.</p>}
    {error && <p role="alert" className="field-error">{error}</p>}
  </section>;
}
