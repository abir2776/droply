import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'Droply — a little closer, a lot easier.',
  description: 'Send files and whole projects between devices. Pair with a QR code, approve the connection, and share over Wi-Fi or the internet.',
  applicationName: 'Droply',
  icons: { icon: '/icon.svg' },
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="en"><body>{children}</body></html>;
}
