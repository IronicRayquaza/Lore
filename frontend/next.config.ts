import type { NextConfig } from 'next';

const config: NextConfig = {
  // The repo root has its own lockfile; this site stands on its own.
  turbopack: { root: import.meta.dirname },
  devIndicators: false,
};

export default config;
