/**
 * Service Worker verification probe (`bun run perf:sw`).
 *
 * Plain-CDP headless Chromium/Edge reports `navigator.webdriver === false`, so the app's own
 * `ServiceWorker.tsx` registers `sw.js` as it ships in production. Reports four checks:
 *   1. Registration & activation
 *   2. Controlled reload and static chunks
 *   3. Cache contents (`/api/*`, `/s/*` and HTML documents must be absent)
 *   4. Dead-origin navigation landing on `/offline.html` (stops the Next server because
 *      page-scoped network emulation does not reach the worker thread)
 */

import { withCdpSession } from '../lib/cdpHarness.mjs';
import { withNextFixtureServer } from '../lib/nextServer.mjs';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

await withNextFixtureServer({ label: 'perf:sw', readyPath: '/' }, async ({ origin, server }) => {
  await withCdpSession(
    {
      width: 1280,
      height: 900,
      profilePrefix: 'pp-sw-',
      bypassServiceWorker: false,
      stub: null,
    },
    async ({ cdp }) => {
      await cdp.send('Runtime.enable');
      await cdp.send('Page.navigate', { url: `${origin}/policy` });
      await sleep(3500);

      console.log('\n1. register + activate');
      const reg = await cdp.evaluate(`(async () => {
        const r = await navigator.serviceWorker.ready;
        return { scope: r.scope, active: Boolean(r.active), waiting: Boolean(r.waiting) };
      })()`);
      console.log('  ', JSON.stringify(reg));

      /* No `clients.claim()` by design, so reload to reach a controlled document. */
      await cdp.send('Page.navigate', { url: `${origin}/policy` });
      await sleep(3500);
      await cdp.send('Page.navigate', { url: `${origin}/policy` });
      await sleep(4000);

      console.log('\n2. controlled');
      const served = await cdp.evaluate(`(() => ({
        controlled: Boolean(navigator.serviceWorker.controller),
        chunks: performance.getEntriesByType('resource').filter((r) => r.name.indexOf('/_next/static/') !== -1).length,
      }))()`);
      console.log('  ', JSON.stringify(served));

      console.log('\n3. what is in the caches (nothing sensitive may appear)');
      const cached = await cdp.evaluate(`(async () => {
        const names = await caches.keys();
        const out = {};
        for (const n of names) {
          const keys = await (await caches.open(n)).keys();
          out[n] = keys.map((r) => new URL(r.url).pathname);
        }
        const all = Object.values(out).flat();
        return {
          names,
          counts: Object.fromEntries(Object.entries(out).map(([k, v]) => [k, v.length])),
          hasApi: all.some((p) => p === '/api' || p.indexOf('/api/') === 0),
          hasApiV1: all.some((p) => p === '/api/v1' || p.indexOf('/api/v1/') === 0),
          hasRelay: all.some((p) => p === '/api/relay'),
          hasSearchApi: all.some((p) => p.indexOf('/api/search/') === 0),
          hasShortLink: all.some((p) => p === '/s' || p.indexOf('/s/') === 0),
          hasDocument: all.some((p) => p === '/policy' || p === '/'),
          hasOffline: all.some((p) => p === '/offline.html'),
        };
      })()`);
      console.log('  ', JSON.stringify(cached));

      /* Stop the origin server directly: CDP network emulation is scoped to the page target and
         does not affect fetches issued from the worker's own thread. */
      console.log('\n4. origin gone: chunks still load, navigation lands on the offline file');
      await server.close();
      await sleep(1500);
      await cdp.send('Page.navigate', { url: `${origin}/tasks` });
      await sleep(4000);
      const offline = await cdp.evaluate(`(() => ({
        url: location.pathname,
        heading: (document.querySelector('h1')?.textContent || '').trim(),
        scripts: document.querySelectorAll('script[src]').length,
      }))()`);
      console.log('  ', JSON.stringify(offline));
    },
  );
});
