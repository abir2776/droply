'use client';
import { useEffect, useState } from 'react';
import type { LocalPage } from '../lib/local-document';

export function LocalPageView({ page, alt, grayscale = false }: { page: LocalPage; alt: string; grayscale?: boolean }) {
  const [url, setUrl] = useState('');
  useEffect(() => { if (!page.image) return; const value = URL.createObjectURL(page.image); setUrl(value); return () => URL.revokeObjectURL(value); }, [page]);
  if (page.html) return <div className={`local-word-page ${grayscale ? 'grayscale' : ''}`} dangerouslySetInnerHTML={{ __html: page.html }} />;
  return url ? <img src={url} alt={alt} className={grayscale ? 'grayscale' : ''} /> : null;
}
