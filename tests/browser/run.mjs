/**
 * Unified production-build browser test & probe dispatcher.
 *
 * Starts an ephemeral fixture upstream server and `next start` against `.next/`, then spawns the
 * selected Python Playwright suite with `BASE` and `FIXTURES` origins. Neither Next nor the
 * browser sends business requests to a live service.
 *
 * Usage:
 *   node tests/browser/run.mjs [--<suite>] [--script=<path>] [suite-args...]
 *   node tests/browser/run.mjs --list | --help
 */
import { existsSync } from 'node:fs';
import path from 'node:path';
import { TAIWAN_MEDIA_ORIGIN } from '../../lib/mediaRoute.ts';
import { image, isPicponyApi, stubFor } from '../../scripts/lib/fixtures.mjs';
import { withNextFixtureServer } from '../../scripts/lib/nextServer.mjs';
import { opOf } from '../../scripts/lib/rustRoutes.mjs';
import { REPO_ROOT } from '../../scripts/lib/tsResolve.mjs';
import { runPythonScript } from './lib/harness.mjs';

const STAMP = 'Mon 2024-01-01 8:00 AM CST (UTC+08:00)';
const json = (value) => ({ body: JSON.stringify(value), contentType: 'application/json' });

/** Map of CLI selector flags to repository-relative Python suite / probe entry points. */
export const SUITES = new Map([
  ['--routes', 'tests/browser/routes.py'],
  ['--design', 'tests/browser/designConsistency.py'],
  ['--detail-access', 'tests/browser/detailAccess.py'],
  ['--admin-editors', 'tests/browser/adminEditors.py'],
  ['--dictionary-d1', 'tests/browser/dictionaryD1.py'],
  ['--dictionary-d2', 'tests/browser/dictionaryD2.py'],
  ['--dictionary-d3', 'tests/browser/dictionaryD3.py'],
  ['--dictionary-d5', 'tests/browser/dictionaryD5.py'],
  ['--dictionary-d6', 'tests/browser/dictionaryD6.py'],
  ['--dictionary-update', 'tests/browser/dictionaryUpdate.py'],
  ['--glossary-cache', 'tests/browser/glossaryCache.py'],
  ['--translation-services', 'tests/browser/translationServices.py'],
  ['--wiki-d4', 'tests/browser/wikiD4.py'],
  ['--auto-tags', 'tests/browser/autoTags.py'],
  ['--pickers', 'tests/browser/pickers.py'],
  ['--favorites', 'tests/browser/favorites.py'],
  ['--auth-loading', 'tests/browser/authLoading.py'],
  ['--profile-gallery', 'tests/browser/profileGallery.py'],
  ['--card-video', 'tests/browser/cardVideo.py'],
  ['--hero', 'tests/browser/heroInteractions.py'],
  ['--slider', 'tests/browser/slider.py'],
  ['--stats', 'tests/browser/stats.py'],
  ['--sidebar', 'tests/browser/sidebarModes.py'],
  ['--editor', 'tests/browser/richTextEditor.py'],
  ['--compat', 'tests/browser/browserCompatibility.py'],
  ['--motion', 'tests/browser/motionRegression.py'],
  ['--hero-stress', 'tests/browser/heroStress.py'],
  ['--hero-visuals', 'tests/browser/heroVisuals.py'],
  ['--hero-matrix', 'tests/browser/heroMatrix.py'],
  ['--hero-performance', 'scripts/probes/probeHeroPerformance.py'],
  ['--hero-pending-scroll', 'scripts/probes/probeHeroPendingScroll.py'],
  ['--hero-gestures', 'scripts/probes/probeHeroGestures.py'],
  ['--hero-open-probe', 'scripts/probes/probeHeroOpening.py'],
  ['--hero-scroll-thread', 'scripts/probes/probeHeroScrollThread.py'],
  ['--hero-cost', 'scripts/probes/probeHeroCost.py'],
]);

const DEFAULT_SUITE_FLAG = '--routes';

/** The shared fixture's answer for one PicPony path, parsed, so an override can amend it. */
function base(apiPath) {
  const answer = stubFor(`http://fixture.invalid/api/v1${apiPath}`, 'GET');
  return answer && !answer.status ? JSON.parse(answer.body) : {};
}

/** The signed-in reviewer is an administrator; the shared fixture's `fixture` user is not. */
const reviewer = () => ({
  ...base('/me').user,
  username: 'Review Admin',
  role: 'super_admin',
  email: 'review@example.test',
  email_verified: true,
});

const notification = {
  id: 1,
  kind: 'system',
  title: 'Fixture notice',
  content: 'Fixture notification body',
  important: false,
  broadcast: false,
  created_at: STAMP,
  read: false,
};

const shopItem = {
  id: 1,
  name: 'Fixture item',
  description: 'Fixture description',
  image_url: null,
  price: 10,
  stock: 3,
  active: true,
  revision: 1,
  created_at: STAMP,
};

/**
 * Review-only answers, by canonical Rust route (`scripts/lib/rustRoutes.mjs`), in its
 * shapes; everything else falls through to `scripts/lib/fixtures.mjs`.
 */
const overrides = {
  'GET /me': () => ({ user: reviewer() }),
  'GET /forum/posts/:id': (url) => {
    const answer = base(new URL(url).pathname.replace(/^\/api\/v1/, ''));
    return { ...answer, post: { ...answer.post, title: 'Review fixture thread' } };
  },
  'GET /notifications': () => ({ notifications: [notification], next_cursor: null }),
  'GET /shop/items': () => ({ items: [shopItem], next_cursor: null }),
  'GET /admin/users': () => {
    const user = reviewer();
    return {
      users: [
        {
          id: user.id,
          username: user.username,
          email: user.email,
          email_verified: true,
          role: user.role,
          is_banned: false,
          bio: '',
          avatar: '',
          banner: '',
          experience: user.experience,
          coins: user.coins,
          created_at: STAMP,
          last_online: STAMP,
          ip_location: null,
        },
      ],
      total_pages: 1,
    };
  },
  'GET /admin/notifications': () => ({
    notifications: [
      {
        id: 1,
        recipient_id: 1,
        username: 'Review Admin',
        kind: 'system',
        title: notification.title,
        content: notification.content,
        important: false,
        created_at: STAMP,
      },
    ],
    next_cursor: null,
  }),
  'GET /admin/image-reports': () => ({
    reports: [
      {
        id: 1,
        image_id: 1000,
        reason: 'Fixture report',
        status: 'pending',
        revision: 1,
        created_at: STAMP,
        updated_at: STAMP,
        reporter: { id: 2, username: 'Fixture' },
      },
    ],
    total_pages: 1,
  }),
  'GET /admin/messages': () => ({
    messages: [
      {
        id: 1,
        sender_id: 2,
        sender_name: 'Fixture Contact',
        receiver_id: 1,
        receiver_name: 'Review Admin',
        content: 'Review fixture message',
        read_at: STAMP,
        created_at: STAMP,
      },
    ],
    next_cursor: null,
  }),
};

function fixture(raw, method = 'GET') {
  const url = new URL(raw);
  if (url.pathname.startsWith('/api/v1/json')) {
    // Reserved synthetic single-image reads for detail and dictionary tests; never injected into a feed.
    if (url.pathname === '/api/v1/json/images/2000000001')
      return json({ image: { ...image(2000000001), tags: ['explicit'] } });
    if (url.pathname === '/api/v1/json/images/2000000002')
      return json({ image: { ...image(2000000002), tags: ['suggestive'] } });
    if (url.pathname === '/api/v1/json/images/2000000003')
      return json({ image: { ...image(2000000003), tags: ['safe', 'pony', 'oc:pony', 'artist:pony'] } });
    url.hostname = 'trixiebooru.org';
  } else if (isPicponyApi(url)) {
    const op = opOf(method, url.href);
    if (op && Object.hasOwn(overrides, op)) return json(overrides[op](url.href));
  }
  return stubFor(url.href, method);
}

const VALID_ENGINES = new Set(['chromium', 'firefox', 'webkit']);

function printHelp() {
  console.log(
    'Usage: node tests/browser/run.mjs [--<suite>] [--engine=<chromium|firefox|webkit>] [--script=<path>] [suite-args...]',
  );
  console.log('');
  console.log('Options:');
  console.log('  --list            Print available suite flags and target scripts');
  console.log('  --help, -h        Show this help message');
  console.log('  --engine=<name>   Playwright engine: chromium (default), firefox, or webkit (sets PICPONY_ENGINE)');
  console.log('  --script=<path>   Run a specific Python script (also supports HERO_SCRIPT env var)');
  console.log('');
  console.log('Suites (default: --routes):');
  for (const [flag, target] of SUITES) {
    console.log(`  ${flag.padEnd(24)} ${target}`);
  }
}

function parseCli(argv) {
  let matchedFlag = null;
  let customScript = null;
  let engine = null;
  const forwarded = [];

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') return { mode: 'help' };
    if (arg === '--list') return { mode: 'list' };
    if (arg.startsWith('--engine=')) {
      engine = arg.slice('--engine='.length).trim().toLowerCase();
      continue;
    }
    if (arg === '--engine') {
      engine = (argv[i + 1] ?? '').trim().toLowerCase();
      i += 1;
      continue;
    }
    if (arg.startsWith('--script=')) {
      customScript = arg.slice('--script='.length);
      continue;
    }
    if (arg === '--script') {
      customScript = argv[i + 1] ?? '';
      i += 1;
      continue;
    }
    if (!matchedFlag && SUITES.has(arg)) {
      matchedFlag = arg;
      continue;
    }
    forwarded.push(arg);
  }

  if (engine !== null && !VALID_ENGINES.has(engine)) {
    throw new Error(`Unsupported --engine ${JSON.stringify(engine)}; expected chromium, firefox, or webkit`);
  }

  const envScript = process.env.HERO_SCRIPT;
  const relOrAbs = customScript || envScript || SUITES.get(matchedFlag ?? DEFAULT_SUITE_FLAG);
  const scriptPath = path.isAbsolute(relOrAbs) ? relOrAbs : path.resolve(REPO_ROOT, relOrAbs);
  if (!existsSync(scriptPath)) {
    throw new Error(`Browser suite script not found: ${relOrAbs}`);
  }
  return { mode: 'run', scriptPath, label: matchedFlag ?? relOrAbs, engine, forwarded };
}

const parsed = parseCli(process.argv.slice(2));
if (parsed.mode === 'help') {
  printHelp();
} else if (parsed.mode === 'list') {
  for (const [flag, target] of SUITES) {
    console.log(`${flag}\t${target}`);
  }
} else {
  await withNextFixtureServer(
    {
      label: `browser runner (${parsed.label})`,
      readyPath: '/manifest.webmanifest',
      upstream: {
        stub: (raw, method) => fixture(raw, method),
        onRequest(req, res, url) {
          if (url.pathname !== '/__review_fixture') return false;
          const target = url.searchParams.get('url');
          const method = url.searchParams.get('method') ?? 'GET';
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify(target ? fixture(target, method) : null));
          return true;
        },
      },
    },
    async ({ origin, fixtureOrigin }) => {
      const env = {
        ...(parsed.engine && { PICPONY_ENGINE: parsed.engine }),
        NEXT_PUBLIC_PICPONY_TAIWAN_MEDIA_ORIGIN: TAIWAN_MEDIA_ORIGIN,
      };
      const code = await runPythonScript(parsed.scriptPath, [origin, fixtureOrigin, ...parsed.forwarded], { env });
      if (code !== 0) process.exitCode = code;
    },
  );
}
