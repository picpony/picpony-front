/**
 * Route JS weight: sums the bytes of every `<script src>` a document pulls, raw and Brotli.
 * `bun run net:audit` measures requests; `bun run perf:weight [route...]` measures bytes.
 *
 * Defaults to `/`, `/about`, `/user/1` when no routes are supplied.
 */

import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { brotliCompressSync } from 'node:zlib';
import { withNextFixtureServer } from '../lib/nextServer.mjs';
import { REPO_ROOT } from '../lib/tsResolve.mjs';

const DEFAULT_ROUTES = ['/', '/about', '/user/1'];
const routes = process.argv.slice(2).filter((arg) => !arg.startsWith('--'));
const targets = routes.length ? routes : DEFAULT_ROUTES;

const brSize = (file) => {
  try {
    return brotliCompressSync(readFileSync(file)).length;
  } catch {
    return 0;
  }
};

const rawSize = (file) => {
  try {
    return statSync(file).size;
  } catch {
    return 0;
  }
};

await withNextFixtureServer({ label: 'perf:weight', readyPath: '/policy' }, async ({ origin }) => {
  for (const target of targets) {
    const html = await (await fetch(`${origin}${target}`)).text();
    const srcs = [...html.matchAll(/<script[^>]+src="([^"]+)"/g)].map((m) => m[1]);
    const seen = new Set();
    let raw = 0;
    let br = 0;
    const rows = [];
    for (const src of srcs) {
      if (!src.startsWith('/_next/') || seen.has(src)) continue;
      seen.add(src);
      const file = path.join(REPO_ROOT, '.next', src.replace('/_next/', ''));
      const r = rawSize(file);
      const b = brSize(file);
      raw += r;
      br += b;
      rows.push([src.split('/').pop(), r, b]);
    }
    rows.sort((a, b) => b[2] - a[2]);
    console.log(`\n${target}  ${srcs.length} scripts   raw ${raw.toLocaleString()}   br ${br.toLocaleString()}`);
    for (const [name, r, b] of rows.slice(0, 8)) {
      console.log(`  ${String(b).padStart(7)} br  ${String(r).padStart(8)} raw  ${name}`);
    }
  }
});
