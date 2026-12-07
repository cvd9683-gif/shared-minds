import { Inter, IBM_Plex_Mono } from 'next/font/google';
import './globals.css';

const inter = Inter({ subsets: ['latin'], variable: '--font-inter', display: 'swap' });
const plex = IBM_Plex_Mono({ subsets: ['latin'], weight: ['400', '500'], variable: '--font-plex', display: 'swap' });

export const metadata = {
  title: 'Temp Check',
  description: 'An anonymous thermal map of hot takes. Cool means common. Hot means rare.'
};
export const viewport = { width: 'device-width', initialScale: 1, maximumScale: 1, themeColor: '#060608' };

export default function RootLayout({ children }) {
  return (
    <html lang="en" className={`${inter.variable} ${plex.variable}`}>
      <body>{children}</body>
    </html>
  );
}
