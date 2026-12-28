'use client';

import { useState } from 'react';
import { MapPin } from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
import { deviceLocation } from '../lib/location';
import { api, shopLink, type Shop } from '../lib/print-client';
import { useLanguage } from '../lib/language';

type NearbyShop = Shop & { distance: number };

export function NearbyShops({ onChoose }: { onChoose: (code: string) => void }) {
  const { t, errorText } = useLanguage();
  const [shops, setShops] = useState<NearbyShop[] | null>(null);
  const [expanded, setExpanded] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function findShops() {
    setBusy(true);
    setError('');
    setExpanded('');
    setShops(null);
    try {
      setShops(await api<NearbyShop[]>('nearby', undefined, await deviceLocation()));
    } catch (error) {
      setError((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return <section className="nearby panel" aria-labelledby="nearby-heading">
    <div className="nearby-header">
      <div><h2 id="nearby-heading">{t('Nearby print shops')}</h2><p className="muted">{t('Find shops within 5 km using your current location.')}</p></div>
      <button type="button" className="secondary" disabled={busy} onClick={() => void findShops()}><MapPin size={17} />{busy ? t('Finding shops…') : t('Use my location')}</button>
    </div>
    {error && <p className="field-error" role="alert">{errorText(error)}</p>}
    {shops && (shops.length ? <ul className="nearby-list">{shops.map(shop => <li key={shop.code}>
      <div><strong>{shop.name}</strong><p className="muted">{t('{distance} km away', { distance: shop.distance })} · {t(shop.open ? 'Open' : 'Closed')}</p></div>
      <div className="nearby-actions">
        <button type="button" className="secondary" aria-expanded={expanded === shop.code}
          onClick={() => setExpanded(current => current === shop.code ? '' : shop.code)}>{t('Show QR')}</button>
        <button type="button" className="primary" onClick={() => onChoose(shop.code)}>{t('Open shop')}</button>
      </div>
      {expanded === shop.code && <div className="nearby-qr"><QRCodeSVG value={shopLink(window.location.origin, shop.code)} size={176} level="M" marginSize={4} title={shop.name} /></div>}
    </li>)}</ul> : <p role="status">{t('No print shops found within 5 km.')}</p>)}
  </section>;
}
