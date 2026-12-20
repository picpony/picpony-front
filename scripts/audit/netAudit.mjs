/**
 * The request ledger, as a command (`bun run net:audit`).
 *
 * Drives a real browser over CDP through a fixed set of journeys and counts requests per step.
 * Asserts counts and the round of each step's own content request; wall-clock timings are printed
 * and asserted nowhere — a count is a property of the code, a millisecond is a property of the
 * machine.
 *
 * `--write` records the baseline; a plain run compares against it and exits non-zero if any
 * journey got more expensive. Direction is the point: prefetch may move a request earlier and
 * may never add one.
 *
 * Flags:
 *   --write           Record `scripts/audit/netAudit.baseline.json` (refuses `--live` and `--only`)
 *   --live            Talk to the real upstream instead of fixtures (report only, no baseline compare)
 *   --media           Print per-step media requests grouped by source and path
 *   --only=<substr>   Run only journeys whose name includes `<substr>`
 *   --keep            Preserve the temporary browser profile directory on exit
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { withCdpSession } from '../lib/cdpHarness.mjs';
import { isPicponyApi, isPicponyMedia, stubFor } from '../lib/fixtures.mjs';
import { createStepActivity } from '../lib/netAuditActivity.mjs';
import { withNextFixtureServer } from '../lib/nextServer.mjs';
import { opOf } from '../lib/rustRoutes.mjs';
import { REPO_ROOT } from '../lib/tsResolve.mjs';

const BASELINE_PATH = path.join(import.meta.dirname, 'netAudit.baseline.json');
const WRITE = process.argv.includes('--write');
const KEEP = process.argv.includes('--keep');
/**
 * `--live`: talk to the real upstream instead of the fixtures. Off by default — a real run is
 * not comparable to another real run (`proxyFetch`'s retry ladder turns one logical read into
 * one or three depending on which line is reachable), so the asserted count stops being a
 * property of the code. Use for a payload-shape check; never to record a baseline.
 */
const LIVE = process.argv.includes('--live');
/** `--media` prints each step's image requests, grouped by source and path with repeats counted. */
const MEDIA_DETAIL = process.argv.includes('--media');
const ONLY = (() => {
  const flag = process.argv.find((a) => a.startsWith('--only='));
  return flag ? flag.slice('--only='.length) : null;
})();

/**
 * Quiescence includes both counted requests and the documents/RSC payloads that cause server
 * reads. Server activity also restarts this quiet interval.
 */
const IDLE_MS = 900;
/** A journey step may not take longer than this, however busy it looks. */
const STEP_CAP_MS = 25_000;
/** Wide enough that the drawer is docked and its links exist. */
const VIEWPORT = { width: 1440, height: 900 };
/**
 * Non-zero stub latency: with instant answers a genuinely parallel pair and a genuinely
 * sequential pair can land in the same millisecond, and the rounds heuristic then reads a
 * waterfall as one round.
 */
const STUB_LATENCY_MS = 30;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ---------------------------------------------------------------------------
// What counts as a request
// ---------------------------------------------------------------------------

const API_PATTERNS = [
  { label: 'derpi', test: (u) => /(^|\.)(derpibooru\.org|trixiebooru\.org)$/.test(u.hostname) },
  { label: 'picpony', test: (u) => isPicponyApi(u) && !isPicponyMedia(u) },
  { label: 'relay', test: (u) => u.pathname === '/api/relay' },
  { label: 'searchapi', test: (u) => u.pathname.startsWith('/api/search/') },
];

const MEDIA_PATTERNS = [
  {
    label: 'derpicdn',
    test: (u) =>
      u.hostname === 'derpicdn.muyni.dpdns.org' ||
      u.hostname === 'derpicdn.lumiuwu.dpdns.org' ||
      /(^|\.)derpicdn\.net$/.test(u.hostname),
  },
  { label: 'next-image', test: (u) => u.pathname === '/_next/image' },
  { label: 'asset', test: isPicponyMedia },
];

function classify(rawUrl) {
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    return null;
  }
  for (const p of API_PATTERNS) if (p.test(url)) return { kind: 'api', label: p.label, url };
  for (const p of MEDIA_PATTERNS) if (p.test(url)) return { kind: 'media', label: p.label, url };
  return null;
}

/**
 * The PicPony operation (`scripts/lib/rustRoutes.mjs`) or the Derpibooru path — what a row in
 * the ledger is called.
 */
function requestName(entry, method = 'GET') {
  const { url, label } = entry;
  if (label === 'picpony') return opOf(method, url.href) ?? `${method} ${url.pathname}`;
  if (label === 'relay') {
    const inner = url.searchParams.get('url');
    if (inner) {
      try {
        return `→ ${new URL(inner).pathname.replace('/api/v1/json', '')}`;
      } catch {
        /* not a URL */
      }
    }
    return label;
  }
  if (label === 'derpi') return url.pathname.replace('/api/v1/json', '');
  return url.pathname;
}

// ---------------------------------------------------------------------------
// The journeys
// ---------------------------------------------------------------------------

const GALLERY = /\/search\/images/;

const JOURNEYS = [
  {
    name: 'cold home',
    why: 'the first paint everyone pays for',
    steps: [{ label: 'GET /', navigate: '/', content: GALLERY }],
  },
  {
    name: 'home → forum tab',
    why: 'the forum pane is mounted on idle, so the switch should cost nothing',
    steps: [
      { label: 'GET /', navigate: '/', content: GALLERY },
      {
        label: 'tap 论坛',
        click: '[role="tablist"][aria-label="首页分区"] [role="tab"]:nth-of-type(2)',
      },
    ],
  },
  {
    name: 'home → search → back',
    why: 'a screen you were just looking at must not reload',
    steps: [
      { label: 'GET /', navigate: '/', content: GALLERY },
      { label: '→ /search', click: 'a[href="/search"]' },
      { label: '← back', back: true },
    ],
  },
  {
    name: 'cold profile',
    why: 'the waterfall: profile → shared faves → images, plus two requests for an unopened tab',
    steps: [{ label: 'GET /user/1', navigate: '/user/1', content: /uploader_id/ }],
  },
  {
    name: 'profile → back → profile',
    why: 'a second visit to the same profile must cost nothing',
    steps: [
      { label: 'GET /user/1', navigate: '/user/1', content: /uploader_id/ },
      { label: '→ /', click: 'a[href="/"]', content: GALLERY },
      { label: '← back', back: true },
    ],
  },
  {
    name: 'cold about',
    why: 'one read, no auth — the floor for any screen',
    steps: [{ label: 'GET /about', navigate: '/about', content: /^GET \/team-members$/ }],
  },
  {
    name: 'cold policy',
    why: 'a static screen; every request it makes is shell overhead',
    steps: [{ label: 'GET /policy', navigate: '/policy' }],
  },
  {
    name: 'cold favorites',
    why: 'folder covers only; unopened folders, Derpibooru and privacy must not fetch',
    auth: true,
    steps: [{ label: 'GET /favorites', navigate: '/favorites', content: GALLERY, beside: ['GET /me/favorites'] }],
  },
  {
    name: 'favorites → back → favorites',
    why: 'the screen that had no snapshot at all',
    auth: true,
    steps: [
      { label: 'GET /favorites', navigate: '/favorites', content: GALLERY, beside: ['GET /me/favorites'] },
      { label: '→ /', click: 'a[href="/"]', content: GALLERY },
      { label: '→ /favorites', click: 'a[href="/favorites"]', content: GALLERY },
      { label: '← back', back: true },
    ],
  },
  {
    name: 'cold history',
    why: 'one paged read behind the shell',
    auth: true,
    steps: [{ label: 'GET /history', navigate: '/history', content: /^GET \/me\/browsing-history$/ }],
  },
  {
    name: 'cold tasks',
    why: 'one read; the floor for a signed-in screen',
    auth: true,
    steps: [{ label: 'GET /tasks', navigate: '/tasks', content: /^GET \/me\/tasks$/ }],
  },
  {
    name: 'cold messages',
    why: 'reads for three tabs when one is selected, and the shell polls unread four times',
    auth: true,
    steps: [{ label: 'GET /messages', navigate: '/messages', content: /^GET \/announcements$/ }],
  },
  {
    name: 'cold shop',
    why: 'public catalogue; browsing without an account must not read a private cart',
    steps: [{ label: 'GET /shop', navigate: '/shop', content: /^GET \/shop\/items$/ }],
  },
  {
    name: 'cold subscriptions',
    why: 'the screen and drawer share one subscription read',
    auth: true,
    steps: [{ label: 'GET /subscriptions', navigate: '/subscriptions', content: /^GET \/me\/tag-subscriptions$/ }],
  },
  {
    name: 'cold tag groups',
    why: 'one group-list read, without opening an editor or searching its pictures',
    auth: true,
    steps: [{ label: 'GET /tag-groups', navigate: '/tag-groups', content: /^GET \/me\/tag-groups$/ }],
  },
  {
    name: 'cold coin ledger',
    why: 'one ledger read, without fetching the parent task screen',
    auth: true,
    steps: [{ label: 'GET /tasks/coins', navigate: '/tasks/coins', content: /^GET \/me\/coins\/transactions$/ }],
  },
];

// ---------------------------------------------------------------------------
// A ledger for one step
// ---------------------------------------------------------------------------

const NO_SIBLINGS = new Set();

const CHROME_READS = new Set([
  'GET /me',
  'GET /me/badges',
  'GET /me/unread-counts',
  'GET /announcements/latest',
  'GET /banner-announcements',
  'GET /me/tag-subscriptions',
  'GET /me/mascot-config',
  'GET /mascots',
  'GET /me/ponies',
]);

const UNCOUNTED = new Set(['POST /site-visits']);

/** Server reads excluded from per-route counts (multi-page blocklist pagination). */
const SERVER_EVERY_ROUTE = new Set(['GET /image-blocklist']);

function computeRounds(entries, beside = NO_SIBLINGS) {
  const outside = (entry) => CHROME_READS.has(entry.name) || beside.has(entry.name);
  const chain = entries.filter((e) => !outside(e));
  const settled = chain.filter((e) => e.end !== undefined).sort((a, b) => a.end - b.end);
  let worst = 0;
  for (const entry of entries) {
    if (outside(entry)) {
      entry.round = 'c';
      continue;
    }
    let depth = 1;
    for (const earlier of settled) {
      if (earlier === entry) continue;
      if (earlier.end > entry.start) break;
      depth = Math.max(depth, (typeof earlier.round === 'number' ? earlier.round : 1) + 1);
    }
    entry.round = depth;
    worst = Math.max(worst, depth);
  }
  return worst;
}

async function runStep(cdp, step, origin, serverReads) {
  const entries = [];
  const byId = new Map();
  const activity = createStepActivity(origin, IDLE_MS, () => performance.now(), {
    waitForLoad: Boolean(step.navigate),
  });
  const t0 = performance.now();

  const off = cdp.on((message) => {
    if (message.method === 'Page.loadEventFired') {
      activity.markLoaded();
      return;
    }
    if (message.method === 'Network.requestWillBeSent') {
      const { requestId, request, timestamp, type } = message.params;
      const hit = classify(request.url);
      const counted = Boolean(hit && !UNCOUNTED.has(requestName(hit, request.method)));
      activity.start(requestId, request, type, counted);
      if (!counted) return;
      const entry = {
        ...hit,
        id: requestId,
        method: request.method,
        name: requestName(hit, request.method),
        start: timestamp,
        at: performance.now() - t0,
      };
      entries.push(entry);
      byId.set(requestId, entry);
      return;
    }
    if (message.method === 'Network.loadingFinished' || message.method === 'Network.loadingFailed') {
      activity.finish(message.params.requestId);
      const entry = byId.get(message.params.requestId);
      if (!entry) return;
      entry.end = message.params.timestamp;
      entry.failed = message.method === 'Network.loadingFailed';
      return;
    }
    if (message.method === 'Network.responseReceived') {
      const entry = byId.get(message.params.requestId);
      if (entry) {
        entry.status = message.params.response.status;
        entry.fromServiceWorker = message.params.response.fromServiceWorker === true;
      }
    }
  });

  try {
    if (step.navigate) {
      await cdp.send('Page.navigate', { url: `${origin}${step.navigate}` });
    } else if (step.click) {
      const clicked = await cdp.evaluate(
        `(() => {
           const el = document.querySelector(${JSON.stringify(step.click)});
           if (!el) return false;
           el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, isPrimary: true, button: 0 }));
           el.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, isPrimary: true, button: 0 }));
           el.click();
           return true;
         })()`,
        { awaitPromise: false },
      );
      if (!clicked) throw new Error(`no element matched ${step.click}`);
    } else if (step.back) {
      await cdp.evaluate('history.back()', { awaitPromise: false });
    }

    activity.touch();
    let serverCount = serverReads?.length ?? 0;
    const cap = performance.now() + STEP_CAP_MS;
    for (;;) {
      await sleep(120);
      if (serverReads && serverReads.length !== serverCount) {
        serverCount = serverReads.length;
        activity.touch();
      }
      if (activity.isQuiet()) break;
      if (performance.now() >= cap) throw new Error(`${step.label} did not settle within ${STEP_CAP_MS}ms`);
    }
  } finally {
    off();
  }

  const api = entries.filter((e) => e.kind === 'api');
  const media = entries.filter((e) => e.kind === 'media');
  if (MEDIA_DETAIL && media.length) {
    const groups = new Map();
    for (const e of media) {
      const inner = e.url.searchParams.get('url');
      const key = `${e.label} ${e.failed ? 'failed' : (e.status ?? '…')}${e.fromServiceWorker ? ' via-sw' : ''} ${e.url.pathname}${inner ? ` <- ${inner.slice(0, 90)}` : ''}${e.url.searchParams.get('w') ? ` w=${e.url.searchParams.get('w')}` : ''}`;
      groups.set(key, (groups.get(key) ?? 0) + 1);
    }
    const byLabel = new Map();
    for (const e of media) byLabel.set(e.label, (byLabel.get(e.label) ?? 0) + 1);
    console.log(`      media by source: ${[...byLabel].map(([k, v]) => `${k} ${v}`).join(', ')}`);
    for (const [key, count] of [...groups].sort((a, b) => b[1] - a[1]).slice(0, 12)) {
      console.log(`      ${String(count).padStart(3)}x ${key}`);
    }
  }
  const rounds = computeRounds(api, step.beside ? new Set(step.beside) : NO_SIBLINGS);
  const contentEntry = step.content
    ? api.find((e) => step.content.test(e.name) || step.content.test(e.url.href))
    : undefined;

  const serverApi = serverReads ? serverReads.slice() : [];
  const changesRoute = Boolean(step.navigate || step.click || step.back);
  const serverContent =
    step.content && changesRoute && !contentEntry ? serverApi.some((action) => step.content.test(action)) : false;

  return {
    label: step.label,
    api: api.length,
    media: media.length,
    serverApi: serverApi.length,
    serverEntries: serverApi,
    rounds,
    contentRound:
      contentEntry && typeof contentEntry.round === 'number' ? contentEntry.round : serverContent ? 0 : null,
    firstApiMs: api.length ? Math.round(Math.min(...api.map((e) => e.at))) : null,
    contentMs: contentEntry ? Math.round(contentEntry.at) : null,
    entries: api.map((e) => ({
      name: e.name,
      label: e.label,
      host: e.url.hostname,
      round: e.round,
      at: Math.round(e.at),
      status: e.status ?? (e.failed ? 'failed' : '—'),
    })),
  };
}

// ---------------------------------------------------------------------------
// Session setup
// ---------------------------------------------------------------------------

async function navigateAndWaitLoad(cdp, url, timeoutMs = 15_000) {
  let done;
  const loaded = new Promise((resolve) => {
    done = resolve;
  });
  const off = cdp.on('Page.loadEventFired', () => done(true));
  const timer = setTimeout(() => done(false), timeoutMs);
  try {
    await cdp.send('Page.navigate', { url });
    await loaded;
  } finally {
    clearTimeout(timer);
    off();
  }
}

async function resetSession(cdp, origin, { auth = false } = {}) {
  await cdp.send('Network.clearBrowserCookies');
  await navigateAndWaitLoad(cdp, `${origin}/policy`);
  const session = JSON.stringify({
    token: 'netaudit-fixture-token',
    id: 1,
    username: 'fixture',
    role: 'user',
  });
  await cdp.evaluate(
    `(() => {
       localStorage.clear();
       sessionStorage.clear();
       localStorage.setItem('picpony_motion', 'standard');
       ${auth ? `localStorage.setItem('user_info', ${JSON.stringify(session)});` : ''}
       return true;
     })()`,
    { awaitPromise: false },
  );
  await navigateAndWaitLoad(cdp, 'about:blank');
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

const failures = [];
const fail = (where, message) => failures.push(`[${where}] ${message}`);
const serverReads = [];

try {
  await withNextFixtureServer(
    {
      label: 'net:audit',
      live: LIVE,
      readyPath: '/policy',
      upstream: {
        onStubHit({ req, asUpstream }) {
          const action = req.url?.startsWith('/api/v1/json')
            ? req.url
            : (opOf(req.method ?? 'GET', asUpstream) ?? req.url ?? '');
          if (!SERVER_EVERY_ROUTE.has(action) && !UNCOUNTED.has(action)) {
            serverReads.push(action);
          }
        },
      },
    },
    async ({ origin }) => {
      if (!LIVE) {
        const html = await (await fetch(`${origin}/policy`)).text();
        if (!html.includes('__picponyRoutePolicy')) {
          fail('ssr', 'the document does not carry the inlined route policy — see lib/route.server.ts');
        }
      }

      await withCdpSession(
        {
          width: VIEWPORT.width,
          height: VIEWPORT.height,
          keepProfile: KEEP,
          profilePrefix: 'picpony-netaudit-',
          bypassServiceWorker: true,
          stub: LIVE ? null : stubFor,
          stubLatencyMs: STUB_LATENCY_MS,
        },
        async ({ cdp }) => {
          const journeys = JOURNEYS.filter((j) => !ONLY || j.name.includes(ONLY));
          const results = {};

          console.log(
            `\nnet:audit — ${origin}, ${VIEWPORT.width}x${VIEWPORT.height}, motion pinned standard, ` +
              `${LIVE ? 'LIVE upstream (counts are not comparable)' : `stubbed upstream +${STUB_LATENCY_MS}ms`}`,
          );

          for (const journey of journeys) {
            if (journey.auth && LIVE) {
              console.log(`\n${journey.name}  — skipped: an auth'd journey needs the stubbed session`);
              continue;
            }
            await resetSession(cdp, origin, { auth: journey.auth });
            console.log(`\n${journey.name}  — ${journey.why}${journey.auth ? '  [signed in]' : ''}`);
            console.log('  step                 api  srv  media  rounds   content     first');
            const steps = [];
            for (const step of journey.steps) {
              serverReads.length = 0;
              const result = await runStep(cdp, step, origin, LIVE ? null : serverReads);
              if (!LIVE) {
                const filterReads = serverReads.filter(
                  (name) => name === 'GET /filters/block-tags' || name === 'GET /bootstrap',
                ).length;
                if (filterReads > 1) fail(journey.name, `${result.label} duplicated the public filter-definition read`);
                if (step.navigate && filterReads === 0) {
                  fail(journey.name, `${result.label} did not read the public filter definitions`);
                }
              }
              steps.push(result);
              const contentCell =
                result.contentRound === null
                  ? '—'
                  : result.contentMs === null
                    ? `r${result.contentRound} ssr`
                    : `r${result.contentRound} ${result.contentMs}ms`;
              console.log(
                `  ${result.label.padEnd(20)} ${String(result.api).padStart(3)}  ${String(result.serverApi).padStart(3)}  ${String(result.media).padStart(5)}  ` +
                  `${String(result.rounds).padStart(6)}  ` +
                  `${contentCell.padStart(9)}  ` +
                  `${(result.firstApiMs === null ? '—' : `${result.firstApiMs}ms`).padStart(7)}`,
              );
              for (const entry of result.entries) {
                console.log(
                  `      r${entry.round} ${String(entry.at).padStart(5)}ms  ${String(entry.status).padStart(4)}  ` +
                    `${entry.label.padEnd(9)} ${entry.name}`,
                );
              }
              for (const name of result.serverEntries) console.log(`      srv ${name}`);
            }
            results[journey.name] = steps.map((s) => ({
              label: s.label,
              api: s.api,
              media: s.media,
              serverApi: s.serverApi,
              contentRound: s.contentRound,
            }));
          }

          if (WRITE && LIVE) {
            fail('harness', "--write refuses --live: a live run's counts are not reproducible");
          } else if (WRITE && ONLY) {
            fail('harness', '--write refuses --only: it would truncate the baseline to the filtered set');
          } else if (WRITE) {
            writeFileSync(BASELINE_PATH, `${JSON.stringify(results, null, 2)}\n`);
            console.log(`\nbaseline written — ${path.relative(REPO_ROOT, BASELINE_PATH)}`);
          } else if (LIVE) {
            console.log('\nlive run — ledger only, nothing compared');
          } else if (!existsSync(BASELINE_PATH)) {
            console.log('\nno baseline yet; run `bun run net:audit -- --write` to record one');
          } else {
            const baseline = JSON.parse(readFileSync(BASELINE_PATH, 'utf8'));
            console.log('\nagainst the baseline');
            for (const [name, steps] of Object.entries(results)) {
              const before = baseline[name];
              if (!before) {
                console.log(`  ${name.padEnd(26)} new journey, nothing to compare`);
                continue;
              }
              for (const [index, step] of steps.entries()) {
                const was = before[index];
                if (!was || was.label !== step.label) {
                  console.log(`  ${name} / ${step.label}: shape changed, re-record the baseline`);
                  continue;
                }
                const dApi = step.api - was.api;
                const wasTotal = was.api + (was.serverApi ?? 0);
                const stepTotal = step.api + (step.serverApi ?? 0);
                const dRound =
                  step.contentRound !== null && was.contentRound !== null ? step.contentRound - was.contentRound : 0;
                const mark = dApi > 0 || dRound > 0 ? '✗' : dApi < 0 || dRound < 0 ? '↓' : ' ';
                const roundCell =
                  was.contentRound === null && step.contentRound === null
                    ? 'content —'
                    : `content r${was.contentRound ?? '—'}→r${step.contentRound ?? '—'}`;
                const apiCell =
                  (was.serverApi ?? 0) || step.serverApi
                    ? `api ${was.api}+${was.serverApi ?? 0}→${step.api}+${step.serverApi}`
                    : `api ${was.api}→${step.api}`;
                console.log(`  ${mark} ${`${name} / ${step.label}`.padEnd(40)} ${apiCell.padEnd(20)} ${roundCell}`);
                if (dApi > 0) fail(name, `${step.label} sends ${dApi} more request(s) than the baseline`);
                if (stepTotal > wasTotal) {
                  fail(
                    name,
                    `${step.label} costs ${stepTotal - wasTotal} more request(s) than the baseline across both layers`,
                  );
                }
                if (dRound > 0) {
                  fail(name, `${step.label}'s own read fell ${dRound} round(s) deeper than the baseline`);
                }
                if (was.api > 0 && step.api === 0 && step.contentRound !== 0) {
                  fail(name, `${step.label} now sends no browser requests at all — the screen is not loading`);
                } else if (wasTotal > 0 && stepTotal === 0) {
                  fail(name, `${step.label} now sends no requests at all — the screen is not loading`);
                }
                if (was.contentRound !== null && step.contentRound === null) {
                  fail(name, `${step.label} no longer sends its own read at all`);
                }
              }
            }
          }
        },
      );
    },
  );
} catch (error) {
  fail('harness', error instanceof Error ? error.message : String(error));
}

if (failures.length) {
  console.error(`\n${failures.length} failure(s):`);
  for (const line of failures) console.error(`  ${line}`);
  process.exitCode = 1;
} else {
  console.log('\nall checks passed');
}
