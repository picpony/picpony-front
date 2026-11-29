/**
 * Cold-load hydration probe (`bun run perf:hydration [route...]`).
 *
 * Checks whether expected SSR content is present in the first HTML response and reports any
 * React hydration warnings in the browser console.
 * Defaults to `/`, `/about`, `/user/1` when no routes are supplied.
 *
 * Environment:
 *   PROBE_IMAGE_LINE=1   Seed non-default direct image line preferences before measuring
 */

import { withCdpSession } from '../lib/cdpHarness.mjs';
import { withNextFixtureServer } from '../lib/nextServer.mjs';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const DEFAULT_ROUTES = ['/', '/about', '/user/1'];
const routes = process.argv.slice(2).filter((arg) => !arg.startsWith('--'));
const targets = routes.length ? routes : DEFAULT_ROUTES;
const forceLine = Boolean(process.env.PROBE_IMAGE_LINE);

const PATTERNS = {
  'image cards': /image-card/g,
  'gallery <img>': /_next\/image\?url/g,
  'profile hero': /profile-hero|data-profile-hero/g,
  'level bar': /aria-label="[^"]*等级|role="progressbar"/g,
  'team rows': /data-team-member|team-member/g,
  'fixture user': /fixture/g,
};

await withNextFixtureServer({ label: 'perf:hydration', readyPath: '/' }, async ({ origin }) => {
  await withCdpSession({ width: 1440, height: 900, profilePrefix: 'pp-hyd-' }, async ({ cdp }) => {
    const logs = [];
    await cdp.send('Runtime.enable');
    await cdp.send('Log.enable');
    cdp.on('Runtime.consoleAPICalled', (params) => {
      logs.push(`${params.type}: ${params.args.map((a) => a.value ?? a.description ?? '').join(' ')}`);
    });
    cdp.on('Log.entryAdded', (params) => {
      logs.push(`${params.entry.level}: ${params.entry.text} ${params.entry.url ?? ''}`);
    });

    if (forceLine) {
      await cdp.send('Page.navigate', { url: `${origin}/` });
      await sleep(2500);
      await cdp.evaluate(`(() => {
        localStorage.setItem('picpony_use_proxy', 'false');
        localStorage.setItem('trixie_use_cdn', 'false');
        return 1;
      })()`);
      await sleep(1500);
      const cookie = await cdp.evaluate('document.cookie');
      console.log('  seeded prefs; cookie =', cookie);
    }

    for (const target of targets) {
      logs.length = 0;
      const url = `${origin}${target}`;
      const html = await (await fetch(url)).text();
      await cdp.send('Page.navigate', { url: 'about:blank' });
      await cdp.send('Page.navigate', { url });
      await sleep(5000);
      const bad = logs.filter((line) => /hydrat|did not match|server rendered HTML/i.test(line));
      console.log(`\n${target}`);
      console.log(`  html bytes             ${html.length}`);
      for (const [label, re] of Object.entries(PATTERNS)) {
        const n = (html.match(re) || []).length;
        if (n) console.log(`  ${label.padEnd(22)} ${n}`);
      }
      console.log(`  console warnings       ${bad.length}`);
      for (const line of bad.slice(0, 8)) console.log(`    ${line.slice(0, 220)}`);
    }
  });
});
