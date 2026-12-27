import type { Metadata } from 'next';
import { brandIcon, brandName, brandTitle } from '../lib/brand.mjs';
import { LanguageProvider } from '../lib/language';
import './globals.css';

export const metadata: Metadata = {
  title: brandTitle,
  description: 'Scan your print shop QR, transfer a document between devices, choose print settings and track approval. No server document storage.',
  applicationName: brandName,
  icons: { icon: { url: brandIcon, type: 'image/png', sizes: '128x128' } },
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="en"><body><LanguageProvider>{children}</LanguageProvider></body></html>;
}
