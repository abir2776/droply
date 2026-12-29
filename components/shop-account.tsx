'use client';

import { useEffect, useState } from 'react';
import { ArrowRight, Building2, Mail, Pencil, Phone, Printer, QrCode, Store, UserRound } from 'lucide-react';
import { asciiDigits, useLanguage } from '../lib/language';
import { api, money, type Account, type Profile } from '../lib/print-client';
import { deviceLocation, type Coordinates } from '../lib/location';

export type AuthMode = 'login' | 'register' | 'forgot' | 'verify' | 'reset';

export function AccountForm({ account, mode, setMode, submit, busy, message }: {
  account: Account | null;
  mode: AuthMode;
  setMode: (mode: AuthMode) => void;
  submit: (mode: AuthMode, data: object) => void;
  busy: boolean;
  message: string;
}) {
  const { t } = useLanguage();
  const [email, setEmail] = useState('');
  const titles: Record<AuthMode, string> = {
    login: 'Log in to Scaprin',
    register: 'Create your account',
    forgot: 'Forgot your password?',
    verify: 'Verify your email',
    reset: 'Reset your password',
  };
  const actions: Record<AuthMode, string> = {
    login: 'Log in',
    register: 'Send verification email',
    forgot: 'Send reset link',
    verify: 'Verify email and create account',
    reset: 'Save new password',
  };
  const newPassword = mode === 'verify' || mode === 'reset';
  const canUseGoogle = mode === 'login' || mode === 'register';
  return <section className="setup-card">
    <h1>{t(titles[mode])}</h1>
    {mode === 'register' && <p className="muted">{t('Verify your email first, then create your password.')}</p>}
    {mode === 'verify' && <p className="muted">{t('Create a password to finish registering.')}</p>}
    {message && <p className="soft-note" role="status">{t(message)}</p>}
    <form key={mode} onSubmit={event => {
      event.preventDefault();
      submit(mode, Object.fromEntries(new FormData(event.currentTarget)));
    }}>
      {mode === 'register' && <div className="settings-row">
        <label>{t('First name')}<input name="firstName" autoComplete="given-name" maxLength={150} required /></label>
        <label>{t('Last name')}<input name="lastName" autoComplete="family-name" maxLength={150} required /></label>
      </div>}
      {!newPassword && <label>{t('Email')}<input name="email" type="email" autoComplete="username" maxLength={150} value={email} onChange={event => setEmail(event.target.value)} required /></label>}
      {(mode === 'login' || newPassword) && <label>{t(newPassword ? 'New password' : 'Password')}<input name="password" type="password" autoComplete={newPassword ? 'new-password' : 'current-password'} minLength={newPassword ? 10 : undefined} maxLength={128} required /></label>}
      <button className="primary full" disabled={busy || !account}>{t(actions[mode])} <ArrowRight size={16} /></button>
    </form>
    {mode === 'login' && <button className="text-button auth-switch" type="button" disabled={busy} onClick={() => setMode('forgot')}>{t('Forgot your password?')}</button>}
    {canUseGoogle && account?.google && <>
      <div className="or-divider">{t('or use your Google account')}</div>
      <GoogleLink>{t('Continue with Google')}</GoogleLink>
    </>}
    <button className="text-button auth-switch" type="button" disabled={busy} onClick={() => setMode(mode === 'login' ? 'register' : 'login')}>
      {t(mode === 'login' ? 'New to Scaprin? Register' : 'Back to log in')}
    </button>
  </section>;
}

export function GoogleLink({ children, full = true }: { children: string; full?: boolean }) {
  return <a className={full ? 'secondary full' : 'secondary'} href="/api/account/google" onClick={() => {
    sessionStorage.setItem('scaprin-google-return', location.hash || 'dashboard');
  }}>{children}</a>;
}

export function ProfileForm({ profile, submit, busy, cancel, initialLocation, locationAttempted }: {
  profile?: Profile;
  submit: (data: object) => void;
  busy: boolean;
  cancel?: () => void;
  initialLocation?: Coordinates | null;
  locationAttempted?: boolean;
}) {
  const { t, errorText } = useLanguage();
  const [name, setName] = useState(profile?.name || '');
  const [operator, setOperator] = useState(profile?.operator || '');
  const [phone, setPhone] = useState(profile?.phone || '');
  const [kind, setKind] = useState(profile?.kind || 'shop');
  const [paper, setPaper] = useState(profile?.paper || 'A4');
  const [sides, setSides] = useState(profile?.sides || 'single');
  const [defaultColour, setDefaultColour] = useState(profile?.defaultColour || 'bw');
  const [bw, setBw] = useState(String(profile?.bw ?? 2));
  const [colour, setColour] = useState(String(profile?.colour ?? 10));
  const [location, setLocation] = useState<Coordinates | null>(null);
  const [locationError, setLocationError] = useState('');
  const [locating, setLocating] = useState(false);
  const [asked, setAsked] = useState(false);
  const savedLocation = location || initialLocation;
  async function locate() {
    setAsked(true);
    setLocating(true);
    setLocationError('');
    try {
      const result = await deviceLocation();
      setLocation(result);
      return result;
    } catch (error) {
      setLocationError((error as Error).message);
      return null;
    } finally {
      setLocating(false);
    }
  }
  return <section className={profile ? 'setup-card profile-editor' : 'setup-card'}>
    <h2>{profile ? t("Edit profile") : t("Set up your print counter")}</h2>
    <form onSubmit={async event => {
      event.preventDefault();
      const position = kind === 'shop' && !profile?.locationSaved
        ? savedLocation || (!profile && !asked && !locationAttempted ? await locate() : null)
        : null;
      submit({ name, operator, phone: asciiDigits(phone), kind, paper, sides, defaultColour, bw, colour, location: position });
    }}>
      <label>{t("Counter type")}<select value={kind} onChange={event => setKind(event.target.value as Profile['kind'])}><option value="shop">{t("Print shop")}</option><option value="office">{t("Private office")}</option></select></label>
      <label>{kind === 'shop' ? t("Shop name") : t("Office name")}<input value={name} onChange={event => setName(event.target.value)} maxLength={60} required /></label>
      <div className="settings-row">
        <label>{t("Operator name")}<input value={operator} onChange={event => setOperator(event.target.value)} maxLength={60} required /></label>
        <label>{t("Phone number")}<input type="tel" autoComplete="tel" value={phone} onChange={event => setPhone(event.target.value)} maxLength={30} required /></label>
      </div>
      <label>{t("Paper size")}<select value={paper} onChange={event => setPaper(event.target.value)}>{['A4', 'Letter', 'Legal', 'A3'].map(size => <option key={size} value={size}>{t(size)}</option>)}</select></label>
      <div className="settings-row">
        <label>{t("Default sides")}<select value={sides} onChange={event => setSides(event.target.value as Profile['sides'])}><option value="single">{t("Single sided")}</option><option value="double">{t("Double sided")}</option></select></label>
        <label>{t("Default colour")}<select value={defaultColour} onChange={event => setDefaultColour(event.target.value as Profile['defaultColour'])}><option value="bw">{t("Black & white")}</option><option value="colour">{t("Colour")}</option></select></label>
      </div>
      <div className="settings-row">
        <label>{t("B&W / page (৳)")}<input type="number" min="0" max="1000" step="0.01" value={bw} onChange={event => setBw(event.target.value)} required /></label>
        <label>{t("Colour / page (৳)")}<input type="number" min="0" max="1000" step="0.01" value={colour} onChange={event => setColour(event.target.value)} required /></label>
      </div>
      {kind === 'office' && <p className="fine-print">{t("Office members need an invitation. You control the queue and printing from this dashboard.")}</p>}
      {kind === 'shop' && <div className="shop-location">
        <p className="muted">{t(profile?.locationSaved || savedLocation ? 'Shop location captured.' : 'Share your shop location once so customers nearby can find your QR.')}</p>
        {!profile?.locationSaved && !savedLocation && <button className="secondary" type="button" disabled={busy || locating} onClick={() => void locate()}>{t(locating ? 'Finding your location…' : 'Use current shop location')}</button>}
        {locationError && <p className="field-error" role="status">{errorText(locationError)}</p>}
      </div>}
      {profile && kind !== profile.kind && <p className="fine-print">{t("Changing the counter type closes active requests and turns off automatic printing.")}</p>}
      <button className="primary full" disabled={busy || locating}>{profile ? t("Save profile") : t("Register counter & create QR")} <QrCode size={17} /></button>
      {cancel && <button type="button" className="text-button" onClick={cancel}>{t("Close settings")}</button>}
    </form>
  </section>;
}

export function ProfileSummary({ profile, email, google, edit, busy }: {
  profile: Profile;
  email: string;
  google: boolean;
  edit: () => void;
  busy: boolean;
}) {
  const { language, t } = useLanguage();
  const CounterIcon = profile.kind === 'shop' ? Store : Building2;
  const defaults = [
    ['Paper size', t(profile.paper)],
    ['Default sides', t(profile.sides === 'single' ? 'Single sided' : 'Double sided')],
    ['Default colour', t(profile.defaultColour === 'bw' ? 'Black & white' : 'Colour')],
  ];
  return <section className="profile-summary" aria-label={t('Counter profile')}>
    <header className="profile-hero">
      <div className="profile-identity">
        <span className="profile-counter-icon"><CounterIcon aria-hidden="true" size={26} /></span>
        <div><h2>{profile.name}</h2><p>{t(profile.kind === 'shop' ? 'Print shop' : 'Private office')}</p></div>
      </div>
      <div className="profile-hero-actions">
        <div className="profile-code"><QrCode aria-hidden="true" size={20} /><div><span>{t('Shop code')}</span><strong>{profile.code}</strong></div></div>
        <button className="primary" type="button" disabled={busy} onClick={edit}><Pencil size={16} />{t('Edit profile')}</button>
      </div>
    </header>
    <div className="profile-grid">
      <section className="profile-card">
        <h3>{t('Contact details')}</h3>
        <dl className="profile-contacts">
          <div><UserRound aria-hidden="true" size={18} /><dt>{t('Operator name')}</dt><dd>{profile.operator}</dd></div>
          <div><Phone aria-hidden="true" size={18} /><dt>{t('Phone number')}</dt><dd><a href={`tel:${profile.phone}`}>{profile.phone}</a></dd></div>
          {email && <div><Mail aria-hidden="true" size={18} /><dt>{t('Email')}</dt><dd>{email}</dd></div>}
        </dl>
        {google && <div className="profile-account"><GoogleLink full={false}>{t('Link a Google account')}</GoogleLink></div>}
      </section>
      <section className="profile-card">
        <h3><Printer aria-hidden="true" size={18} />{t('Print defaults')}</h3>
        <dl className="profile-defaults">{defaults.map(([label, value]) => <div key={label}><dt>{t(label)}</dt><dd>{value}</dd></div>)}</dl>
        <h3 className="profile-pricing-heading">{t('Price per printed page')}</h3>
        <dl className="profile-prices">
          <div><dt>{t('Black & white')}</dt><dd>{money(profile.bw, language)}</dd></div>
          <div><dt>{t('Colour')}</dt><dd>{money(profile.colour, language)}</dd></div>
        </dl>
      </section>
    </div>
  </section>;
}

type Member = { id: number; user__email: string };

export function OfficeMembers() {
  const { t, errorText } = useLanguage();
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
    <h2>{t("Office access")}</h2>
    <p className="muted">{t("Send a one-use invitation to each employee. Links expire in 24 hours.")}</p>
    <button className="secondary" disabled={busy} onClick={() => void change('invite')}>{t("Create invitation link")}</button>
    {invite && <label>{t("Invitation link")}<input value={invite} readOnly onFocus={event => event.target.select()} /></label>}
    {members?.length ? <ul className="office-list">{members.map(member => <li key={member.id}>{member.user__email} <button className="text-button" disabled={busy} onClick={() => void change('remove', member.id)}>{t("Remove access")}</button></li>)}</ul> : members && <p className="fine-print">{t("No employees have joined yet.")}</p>}
    {error && <p role="alert" className="field-error">{errorText(error)}</p>}
  </section>;
}
