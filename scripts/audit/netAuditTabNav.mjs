/**
 * Fixture-backed tab → thread → Back regression (`bun run net:tabnav`).
 *
 * A missing control or an incorrect landing fails with exit code 1.
 * Options (flag or legacy positional):
 *   --width=<px>             Viewport width (default: 1280)
 *   --back=button|history    Return mechanism (default: button)
 *   --gap=<ms>               Wait between tapping 论坛 and opening a row (default: 2500)
 *   --control                Load `/?tab=forum` directly instead of tapping 论坛
 */

import { withCdpSession } from '../lib/cdpHarness.mjs';
import { withNextFixtureServer } from '../lib/nextServer.mjs';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const rawArgs = process.argv.slice(2);
const flagValue = (name) => {
  const hit = rawArgs.find((arg) => arg.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : null;
};
const positional = rawArgs.filter((arg) => !arg.startsWith('--'));

const WIDTH = Number(flagValue('width') ?? positional[0] ?? 1280) || 1280;
const BACK_KIND = flagValue('back') ?? positional[1] ?? 'button';
const GAP_MS = Number(flagValue('gap') ?? positional[2] ?? 2500);
const CONTROL = rawArgs.includes('--control') || positional[3] === 'control';

const STATE_EXPR = `(() => {
  const tabs = [...document.querySelectorAll('[role="tab"], [role="tablist"] [data-tab]')]
    .map((t) => ({ tab: t.dataset.tab, selected: t.getAttribute('aria-selected') }));
  const panes = [...document.querySelectorAll('[data-tab-pane]')].map((p) => ({
    pane: p.dataset.tabPane,
    active: p.hasAttribute('data-tab-pane-active'),
    display: getComputedStyle(p).display,
    h: Math.round(p.getBoundingClientRect().height),
  }));
  return { url: location.pathname + location.search, tabs, panes };
})()`;

// The SSR pill looks clickable before React attaches its handlers. The idle forum mount
// only runs after hydration. Wait for observable state, never retry a click or Back.
async function waitFor(cdp, label, condition) {
  const ready = await cdp.evaluate(`new Promise((resolve) => {
    const deadline = performance.now() + 15_000;
    const check = () => {
      if (${condition}) resolve(true);
      else if (performance.now() >= deadline) resolve(false);
      else requestAnimationFrame(check);
    };
    check();
  })`);
  if (!ready) throw new Error(`Timed out waiting for ${label}: ${JSON.stringify(await cdp.evaluate(STATE_EXPR))}`);
}

const FORUM_VISIBLE = `location.pathname === '/' && new URLSearchParams(location.search).get('tab') === 'forum'
  && document.querySelector('[data-tab="forum"][aria-selected="true"]')
  && document.querySelector('[data-tab-pane="forum"][data-tab-pane-active]')?.getBoundingClientRect().height > 0`;

const logs = [];
const failures = [];
const check = (condition, message) => {
  if (!condition) failures.push(message);
};

await withNextFixtureServer({ label: 'net:tabnav', readyPath: '/' }, async ({ origin }) => {
  await withCdpSession({ width: WIDTH, height: 900, profilePrefix: 'pp-back-' }, async ({ cdp }) => {
    await cdp.send('Runtime.enable');
    cdp.on('Runtime.consoleAPICalled', (params) => {
      logs.push(`${params.type}: ${params.args.map((a) => a.value ?? a.description ?? '').join(' ')}`);
    });
    cdp.on('Runtime.exceptionThrown', (params) => {
      logs.push(`EXC: ${params.exceptionDetails.exception?.description || params.exceptionDetails.text}`);
    });

    await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `try{localStorage.setItem('picpony_motion','standard')}catch(e){}`,
    });
    await cdp.send('Page.navigate', { url: `${origin}/${CONTROL ? '?tab=forum' : ''}` });
    await waitFor(
      cdp,
      'interactive home tabs',
      `document.readyState === 'complete'
      && document.querySelector('[data-tab="forum"]') && document.querySelector('[data-tab-pane="forum"]')`,
    );
    console.log('A. cold              ', JSON.stringify(await cdp.evaluate(STATE_EXPR)));

    await cdp.evaluate(`window.__control = ${CONTROL}; 1`);
    await cdp.evaluate(`(() => {
      window.__hist = [];
      for (const k of ['pushState', 'replaceState']) {
        const orig = history[k].bind(history);
        history[k] = (a, b, url) => { window.__hist.push([k, String(url), Math.round(performance.now())]); return orig(a, b, url); };
      }
      window.__t0 = performance.now();
      window.__clicks = [];
      document.addEventListener('click', (e) => {
        const a = e.target instanceof Element ? e.target.closest('a,button') : null;
        window.__clicks.push({
          at: Math.round(performance.now()),
          tag: a?.tagName, href: a?.getAttribute('href'),
          phase: 'capture', prevented: e.defaultPrevented,
        });
      }, true);
      document.addEventListener('click', (e) => {
        const a = e.target instanceof Element ? e.target.closest('a,button') : null;
        window.__clicks.push({
          at: Math.round(performance.now()),
          tag: a?.tagName, href: a?.getAttribute('href'),
          phase: 'bubble', prevented: e.defaultPrevented,
        });
      });
      window.onerror = (m) => { window.__clicks.push({ error: String(m).slice(0, 120) }); };
      const t = [...document.querySelectorAll('[data-tab]')].find((e) => e.dataset.tab === 'forum');
      if (!window.__control) t?.click();
      return 1;
    })()`);

    await sleep(GAP_MS);
    await waitFor(
      cdp,
      'forum rows',
      `${FORUM_VISIBLE} && document.querySelector('[data-tab-pane="forum"] a[href^="/forum/"]')`,
    );
    console.log('B. tapped 论坛        ', JSON.stringify(await cdp.evaluate(STATE_EXPR)));

    const opened = await cdp.evaluate(`(() => {
      const pane = document.querySelector('[data-tab-pane="forum"]');
      const row = pane?.querySelector('a[href^="/forum/"]');
      if (!row) return 'no forum row';
      row.click();
      return row.getAttribute('href');
    })()`);
    console.log('C. clicked row        ', opened);
    check(typeof opened === 'string' && /^\/forum\/\d+$/.test(opened), 'No actual forum row was opened');
    console.log('   history calls       ', JSON.stringify(await cdp.evaluate('window.__hist')));
    console.log('   clicks              ', JSON.stringify(await cdp.evaluate('window.__clicks')));
    console.log(
      '   offline banner?     ',
      await cdp.evaluate(
        `Boolean([...document.querySelectorAll('[role="status"]')].find((e) => (e.textContent||'').includes('网络不可用')))`,
      ),
    );
    await waitFor(
      cdp,
      'thread and return control',
      `location.pathname === ${JSON.stringify(opened)}
      && document.querySelector('[data-page-back-slot] button[aria-keyshortcuts="Escape"]')`,
    );
    console.log('   thread history      ', JSON.stringify(await cdp.evaluate('window.__hist')));

    if (BACK_KIND === 'button') {
      const clicked = await cdp.evaluate(`(() => {
        const b = document.querySelector('[data-page-back-slot] button[aria-keyshortcuts="Escape"]');
        if (!b) return 'no back control';
        b.click();
        return b.tagName + ':' + (b.getAttribute('aria-label') || b.textContent || '').trim().slice(0, 12);
      })()`);
      console.log('   back control       ', clicked);
      check(clicked !== 'no back control', 'The thread never offered its return control');
    } else {
      await cdp.evaluate('history.back(); 1');
    }

    await waitFor(cdp, 'forum restored by Back', FORUM_VISIBLE);
    const returned = await cdp.evaluate(STATE_EXPR);
    console.log('D. after back        ', JSON.stringify(returned));
    const address = new URL(returned.url, 'http://fixture.invalid');
    check(
      address.pathname === '/' && address.searchParams.get('tab') === 'forum',
      'Back did not restore the forum URL',
    );
    check(
      returned.tabs.some((tab) => tab.tab === 'forum' && tab.selected === 'true'),
      'Back did not select the forum tab',
    );
    check(
      returned.panes.some((pane) => pane.pane === 'forum' && pane.active && pane.h > 0),
      'Back did not reveal the forum list',
    );
    check(!logs.some((line) => line.startsWith('EXC:')), 'The journey threw a page exception');
  });
});

console.log('\nconsole:');
for (const l of logs.slice(0, 12)) console.log('  ' + l.slice(0, 200));
for (const failure of failures) console.error('FAIL ' + failure);
if (failures.length) process.exitCode = 1;
