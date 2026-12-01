// Next.js configuration for the dashboard. The dashboard is a client-side app: every page is a
// client component that calls the api from the browser (docs/adr/0002-service-split.md).
import type { NextConfig } from 'next';

const config: NextConfig = {
  reactStrictMode: true,
  // No "X-Powered-By: Next.js" header: it tells an attacker which framework to look up.
  poweredByHeader: false,
};

export default config;
