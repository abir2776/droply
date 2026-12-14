import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'Droply · Scan. Send. Print.',
  description: 'Scan your print shop QR, upload a document, choose print settings and track approval. Original downloads require customer permission.',
  applicationName: 'Droply',
  icons: { icon: '/icon.svg' },
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="en"><body>{children}</body></html>;
}
