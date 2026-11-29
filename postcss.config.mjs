import { resolve } from 'node:path';

const config = {
  plugins: {
    // Next's Lightning CSS pass owns browser targets and minification.
    '@tailwindcss/postcss': { optimize: false },
    // Turbopack bundles postcss.config.mjs into `.next/build/chunks/`, where `import.meta.dirname` is undefined.
    [resolve('scripts/build/postcssChrome109.cjs')]: {},
  },
};

export default config;
