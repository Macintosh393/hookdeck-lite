// The root layout: the HTML shell, the stylesheet, and the client-side providers.
// Everything below it renders in the browser; the dashboard calls the api directly.
import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import './globals.css';
import { Providers } from './providers';

export const metadata: Metadata = {
  title: 'hookdeck-lite',
  description: 'Webhook gateway dashboard',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
