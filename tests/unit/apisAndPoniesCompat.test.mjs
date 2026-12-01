/**
 * Compatibility regression tests for Firefox >= 115 ESR & Safari >= 16.4:
 * - P0-2 / P2-5 / P2-14: Desktop Ponies explicit-origin HTTP CSP route, font longhands, `-webkit-user-select`
 * - P1-5: Firefox 115–132 `fetch keepalive` detection, `sendBeacon` fallback, `visibilitychange` flush
 * - P1-6 / P2-12: Safari `ImageCropper` WebP->PNG detection + white-flattened JPEG fallback, filename extension, macOS `gesture*` pinch
 * - P1-7: Safari favorite-folder clipboard gesture-expiry retry toast
 * - P2-4: Assistant receipt journal lazy `localStorage` SecurityError guard
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { after, beforeEach, test } from 'node:test';
import vm from 'node:vm';
import { requireTypeStripping } from '../../scripts/lib/tsResolve.mjs';
import { flush, installBrowserEnv, readRepoFile } from '../helpers/env.mjs';
import { installNextStubs } from '../helpers/nextStubs.mjs';
import { createReactHarness, loadTsModule } from '../helpers/vmLoader.mjs';

requireTypeStripping('apisAndPoniesCompat.test');
installNextStubs();
const require = createRequire(import.meta.url);

const env = installBrowserEnv({
  routePolicy: { api: 'direct', image: 'direct' },
});

const poniesRoute = await import('@/app/companions/ponies-frame/route.ts');
const http = await import('@/lib/api/http.ts');
const { trackVisitor } = await import('@/lib/api/tracking.ts');
const { copyFolderLink, shareFolderLink } = await import('@/lib/favoritesShare.ts');
const privacy = await import('@/lib/favoritesPrivacy.ts');
const journalMod = await import('@/lib/assistant/journal.ts');
const { createAssistantSession } = await import('@/lib/assistant/session.ts');
const { LS_KEYS } = await import('@/lib/constants.ts');

function nextRequest(url, init) {
  const req = new Request(url, init);
  Object.defineProperty(req, 'nextUrl', { value: new URL(url) });
  return req;
}

const quietConsole = { log() {}, warn() {}, error() {} };

beforeEach(() => {
  env.reset();
  globalThis.localStorage = env.localStorage;
});

after(() => {
  env.restore();
});

/* -------------------------------------------------------------------------- */
/*  P0-2 & P2-14: Desktop Ponies Route Handler CSP + user-select              */
/* -------------------------------------------------------------------------- */

test('P0-2 / P2-14: /companions/ponies-frame emits explicit-origin HTTP CSP, rejects spoofed hosts, and adds -webkit-user-select', async () => {
  assert.equal(poniesRoute.dynamic, 'force-dynamic');

  const direct = poniesRoute.GET(
    nextRequest('http://127.0.0.1:3100/companions/ponies-frame', {
      headers: { host: '127.0.0.1:3100' },
    }),
  );
  assert.equal(direct.status, 200);
  assert.equal(direct.headers.get('content-type'), 'text/html; charset=utf-8');
  assert.equal(direct.headers.get('cache-control'), 'private, no-store');
  assert.equal(direct.headers.get('x-frame-options'), 'SAMEORIGIN');
  assert.equal(direct.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(direct.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(direct.headers.get('x-robots-tag'), 'noindex, nofollow');
  const directCsp = direct.headers.get('content-security-policy');
  assert.match(directCsp, /default-src 'none'/);
  assert.match(directCsp, /script-src http:\/\/127\.0\.0\.1:3100\b/);
  assert.match(directCsp, /img-src http:\/\/127\.0\.0\.1:3100\b/);
  assert.match(directCsp, /frame-ancestors 'self'/);
  assert.doesNotMatch(directCsp, /script-src 'self'|img-src 'self'/);

  const html = await direct.text();
  assert.doesNotMatch(html, /http-equiv="Content-Security-Policy"/i, 'opaque-origin <meta CSP> must be removed');
  assert.match(html, /#browser-ponies\s*\{[^}]*-webkit-user-select:\s*none/s);
  assert.match(html, /#browser-ponies\s*\{[^}]*\buser-select:\s*none/s);
  assert.match(html, /src="\/companions\/browserponies\.js"/);
  assert.match(html, /src="\/companions\/ponies-frame\.js"/);

  const headRes = poniesRoute.HEAD(
    nextRequest('http://127.0.0.1:3100/companions/ponies-frame', {
      method: 'HEAD',
      headers: { 'x-forwarded-proto': 'https, http', 'x-forwarded-host': 'picpony.top, internal.local' },
    }),
  );
  assert.equal(headRes.status, 200);
  assert.equal(headRes.body, null);
  const proxiedCsp = headRes.headers.get('content-security-policy');
  assert.match(proxiedCsp, /script-src https:\/\/picpony\.top;/);
  assert.match(proxiedCsp, /img-src https:\/\/picpony\.top;/);

  /* Malicious forwarded host headers cannot inject CSP directives; falls back to safe host. */
  for (const injected of [
    "evil.invalid; script-src 'unsafe-inline'",
    'user:pass@evil.invalid',
    'evil.invalid/path',
    'evil.invalid?x=1',
    'evil..invalid',
  ]) {
    const res = poniesRoute.GET(
      nextRequest('http://127.0.0.1:3100/companions/ponies-frame', {
        headers: {
          'x-forwarded-proto': 'https',
          'x-forwarded-host': injected,
          host: 'picpony.top',
        },
      }),
    );
    const csp = res.headers.get('content-security-policy');
    assert.match(csp, /script-src https:\/\/picpony\.top;/, injected);
    assert.doesNotMatch(csp, /unsafe-inline.*script-src|evil\.invalid/i, injected);
  }

  /* IPv6 literal with port is accepted cleanly. */
  const ipv6 = poniesRoute.GET(
    nextRequest('http://[::1]:3100/companions/ponies-frame', {
      headers: { host: '[::1]:3100' },
    }),
  );
  assert.match(ipv6.headers.get('content-security-policy'), /script-src http:\/\/\[::1\]:3100;/);

  /* next.config.ts excludes /companions/ponies-frame so SECURITY_HEADERS does not replace its CSP,
     while keeping SECURITY_HEADERS on the static JS assets, and PoniesRuntime keeps sandbox="allow-scripts". */
  const config = readRepoFile('next.config.ts');
  const literal = /source: ('\/:path\(\(\?!.*?\)'),/.exec(config)?.[1];
  assert.ok(literal);
  const { pathToRegexp } = require('next/dist/compiled/path-to-regexp');
  const re = pathToRegexp(vm.runInNewContext(literal), [], { strict: true, sensitive: false, delimiter: '/' });
  assert.equal(re.test('/companions/ponies-frame'), false);
  assert.equal(re.test('/companions/ponies-frame/'), false);
  assert.equal(re.test('/companions/ponies-frame.js'), true);
  assert.equal(re.test('/companions/browserponies.js'), true);

  const runtimeSrc = readRepoFile('components/desktopPonies/PoniesRuntime.tsx');
  assert.match(runtimeSrc, /src="\/companions\/ponies-frame"/);
  assert.match(runtimeSrc, /sandbox="allow-scripts"/);
  assert.doesNotMatch(runtimeSrc, /allow-same-origin/);

  /* Service worker bypasses /companions/ponies-frame and iframe navigations so going offline never
     paints /offline.html across the fullscreen transparent Desktop Ponies iframe. */
  const swHandlers = new Map();
  vm.runInNewContext(readRepoFile('public/sw.js'), {
    URL,
    Response,
    self: {
      location: new URL('https://app.invalid/sw.js?v=test'),
      addEventListener: (name, handler) => swHandlers.set(name, handler),
    },
    caches: {
      match: async () => undefined,
      open: async () => ({ match: async () => undefined, put: async () => {}, keys: async () => [] }),
    },
    fetch: async () => new Response('ok'),
  });
  const onSwFetch = swHandlers.get('fetch');
  for (const [path, destination] of [
    ['/companions/ponies-frame', 'iframe'],
    ['/COMPANIONS/PONIES-FRAME', 'document'],
    ['/companions/ponies-frame/', 'iframe'],
  ]) {
    let intercepted = false;
    onSwFetch({
      request: {
        method: 'GET',
        mode: 'navigate',
        destination,
        url: `https://app.invalid${path}`,
        headers: new Headers(),
      },
      respondWith: () => {
        intercepted = true;
      },
      waitUntil: () => {},
    });
    assert.equal(intercepted, false, `SW must bypass ${path} (${destination})`);
  }
});

/* -------------------------------------------------------------------------- */
/*  P2-5: Desktop Ponies explicit font longhands                              */
/* -------------------------------------------------------------------------- */

test('P2-5: ponies-frame.js applies explicit font longhands when theme.font shorthand is empty (Firefox Bug 137688)', () => {
  const source = readRepoFile('public/companions/ponies-frame.js');
  const listeners = new Map();
  class FakeElement {
    constructor(tagName) {
      this.tagName = tagName;
      this.isConnected = true;
      this.offsetWidth = 120;
      this.offsetHeight = 36;
      this.dataset = {};
      this.attrs = new Map();
      this.styleProps = new Map();
      this.style = {
        font: '16px system-ui',
        setProperty: (k, v) => this.styleProps.set(k, v),
      };
    }
    setAttribute(k, v) {
      this.attrs.set(k, v);
    }
  }
  const bubble = new FakeElement('DIV');
  const overlay = { lastElementChild: null };
  function PonyProto() {}
  PonyProto.prototype.speak = function () {
    overlay.lastElementChild = bubble;
  };
  let ponyInstance;
  const context = {
    console,
    Date,
    Math,
    Number,
    String,
    Array,
    Object,
    Map,
    Set,
    JSON,
    Error,
    MouseEvent: class {},
    HTMLElement: FakeElement,
    Window: function Window() {},
    document: { documentElement: { style: { setProperty() {} } } },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame() {},
    addEventListener: (type, fn) => listeners.set(type, [...(listeners.get(type) ?? []), fn]),
  };
  context.window = context;
  context.parent = { postMessage() {} };
  Object.defineProperty(context, 'innerWidth', { configurable: true, enumerable: true, get: () => 1200 });
  Object.defineProperty(context, 'innerHeight', { configurable: true, enumerable: true, get: () => 800 });
  context.BrowserPonies = {
    loadConfig: (cfg) => {
      if (cfg.spawn) {
        ponyInstance = Object.create(PonyProto.prototype);
        ponyInstance.img = {
          isConnected: true,
          getBoundingClientRect: () => ({ left: 200, top: 200, bottom: 280, width: 100, height: 80, x: 200, y: 200 }),
        };
      }
    },
    ponies: () => (ponyInstance ? { pinkie: { instances: [ponyInstance] } } : {}),
    start() {},
    pause() {},
    resume() {},
    removePony() {},
    unspawnAll() {},
    stop() {},
    setFadeDuration() {},
    setSpeed() {},
    Util: { onload: (cb) => cb(), getOverlay: () => overlay },
  };

  vm.runInNewContext(source, context);
  const dispatch = (data) => {
    for (const fn of listeners.get('message') ?? []) {
      fn({ source: context.parent, data: { source: 'picpony-companions', channel: 'ch', ...data } });
    }
  };
  dispatch({
    type: 'init',
    configs: [{ name: 'Pinkie', ini: 'Name,x', baseurl: '/api/v1/ponies/assets/x/' }],
    speed: 3,
    paused: false,
    theme: {
      surface: 'rgb(240, 240, 240)',
      ink: 'rgb(20, 20, 20)',
      fontStyle: 'normal',
      fontWeight: '400',
      fontSize: '14px',
      lineHeight: '21px',
      fontFamily: '"Geist", "Noto Sans SC", sans-serif',
      tracking: '0.1px',
      motion: 1,
    },
  });
  ponyInstance.speak(Date.now(), { text: '你好' });

  assert.equal(bubble.style.font, '');
  assert.equal(bubble.style.fontStyle, 'normal');
  assert.equal(bubble.style.fontWeight, '400');
  assert.equal(bubble.style.fontSize, '14px');
  assert.equal(bubble.style.lineHeight, '21px');
  assert.equal(bubble.style.fontFamily, '"Geist", "Noto Sans SC", sans-serif');
  assert.equal(bubble.style.letterSpacing, '0.1px');

  /* PoniesRuntime must read explicit longhands rather than `text.font` shorthand. */
  const runtimeCode = readRepoFile('components/desktopPonies/PoniesRuntime.tsx').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(runtimeCode, /\btext\.font\b(?!Style|Weight|Size|Family)/);
  for (const prop of ['text.fontStyle', 'text.fontWeight', 'text.fontSize', 'text.lineHeight', 'text.fontFamily']) {
    assert.ok(runtimeCode.includes(prop), `PoniesRuntime missing ${prop}`);
  }
});

/* -------------------------------------------------------------------------- */
/*  P1-5: Firefox 115–132 fetch keepalive & unload fallbacks                  */
/* -------------------------------------------------------------------------- */

test('P1-5: trackVisitor falls back to navigator.sendBeacon with JSON Blob when Request.prototype.keepalive is absent', async () => {
  const realRequest = globalThis.Request;
  const navDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const beacons = [];
  let fetchCalls = 0;
  env.setFetch(async () => {
    fetchCalls += 1;
    return new Response(null, { status: 204 });
  });

  function FakeRequestNoKeepalive() {}
  try {
    globalThis.Request = FakeRequestNoKeepalive;
    assert.equal(http.supportsFetchKeepalive(), false);
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        sendBeacon(url, data) {
          beacons.push({ url, data });
          return true;
        },
      },
    });

    await trackVisitor('v1234567890abcdef', '/search');
    assert.equal(fetchCalls, 0, 'sendBeacon handles the visit without calling fetch');
    assert.equal(beacons.length, 1);
    assert.equal(beacons[0].url, '/api/v1/site-visits');
    assert.ok(beacons[0].data instanceof Blob);
    assert.equal(beacons[0].data.type, 'application/json');
    assert.deepEqual(JSON.parse(await beacons[0].data.text()), {
      visitor_id: 'v1234567890abcdef',
      path: '/search',
    });

    /* If sendBeacon returns false, fall back cleanly to fetch without rejecting. */
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { sendBeacon: () => false },
    });
    await trackVisitor('v1234567890abcdef', '/forum');
    assert.equal(fetchCalls, 1);

    /* Session revocation still sends authenticated DELETE /auth/session and omits unsupported keepalive. */
    const revoked = [];
    const { writeUserInfo, clearUserInfo } = await import('@/lib/hooks.ts');
    env.setFetch(async (url, init = {}) => {
      revoked.push({ url: String(url), init });
      return new Response(null, { status: 204 });
    });
    writeUserInfo({ token: 'ff115-tok', csrfToken: 'ff115-csrf', username: 'pony' });
    assert.equal(clearUserInfo('ff115-tok'), true);
    assert.equal(revoked.length, 1);
    assert.equal(revoked[0].url, '/api/v1/auth/session');
    assert.equal(revoked[0].init.method, 'DELETE');
    assert.equal(revoked[0].init.headers.Authorization, 'Bearer ff115-tok');
    assert.equal(revoked[0].init.headers['X-CSRF-Token'], 'ff115-csrf');
    assert.equal('keepalive' in revoked[0].init, false);
  } finally {
    globalThis.Request = realRequest;
    if (navDesc) Object.defineProperty(globalThis, 'navigator', navDesc);
    else delete globalThis.navigator;
  }
  assert.equal(http.supportsFetchKeepalive(), 'keepalive' in realRequest.prototype);
});

test('P1-5: useHistoryDeletes flushes on visibilitychange (hidden) idempotently before pagehide', async () => {
  const hooks = createReactHarness();
  const winListeners = new Map();
  const docListeners = new Map();
  const doc = {
    visibilityState: 'visible',
    activeElement: null,
    addEventListener: (type, fn) => docListeners.set(type, fn),
    removeEventListener: (type) => docListeners.delete(type),
  };
  const win = {
    addEventListener: (type, fn) => winListeners.set(type, fn),
    removeEventListener: (type) => winListeners.delete(type),
  };
  const deleted = [];
  const restored = [];
  const notices = [];
  let expired = 0;

  const { useHistoryDeletes } = loadTsModule('app/history/useHistoryDeletes.ts', {
    fallbackProxy: true,
    globals: { console: quietConsole, window: win, document: doc },
    overrides: {
      ...hooks.dependencies,
      '@/lib/hooks': { readToken: () => 'tok-a' },
      '@/lib/api/errors': { apiErrorMessage: () => 'err' },
      '@/lib/api/history': {
        deleteBrowsingHistoryItem: async (token, id, opts) => {
          deleted.push({ token, id, keepalive: opts?.keepalive });
        },
        restoreBrowsingHistoryItem: async (token, entry) => {
          restored.push([token, entry.id]);
        },
      },
      '@/lib/resources': {
        browsingHistory: {
          peek: () => ({ data: { entries: [{ id: 42 }], totalPages: 1 } }),
          invalidate() {},
          write() {},
          expire() {
            expired += 1;
          },
        },
      },
      '@/components/Toast': { showToast: (...args) => notices.push(args) },
    },
  });

  const api = hooks.render(() => useHistoryDeletes('tok-a', { page: 1, date: null }));
  await hooks.effects();
  api.remove({ id: 42, previewUrl: null, uploader: null, viewedAt: null });

  /* Tab switches to hidden (FF 115–132 window before unload): sends once with keepalive. */
  doc.visibilityState = 'hidden';
  docListeners.get('visibilitychange')();
  /* Subsequent pagehide must be a no-op (no double DELETE). */
  winListeners.get('pagehide')();
  await flush();
  await flush();

  assert.deepEqual(deleted, [{ token: 'tok-a', id: 42, keepalive: true }]);
  assert.equal(expired, 1, 'tab-hide flush still reconciles cache when user returns');

  /* Late undo after tab return restores cleanly because unload was false on visibilitychange. */
  await notices[0][2].action.onClick();
  assert.deepEqual(restored, [['tok-a', 42]]);
  hooks.dispose();
});

test('P1-5: favoritesPrivacy locks immediately on visibilitychange/pagehide when unlock deadline already passed', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1000 });
  const tok = 'privacy-tok-ff115';
  env.localStorage.setItem(LS_KEYS.userInfo, JSON.stringify({ token: tok, id: 1, username: 'pony' }));
  env.window.dispatchEvent(new Event('user_info_updated'));

  const sent = [];
  env.setFetch(async (url, init = {}) => {
    const pathname = new URL(String(url), 'https://app.invalid').pathname;
    sent.push({ method: init.method ?? 'GET', pathname });
    if (pathname === '/api/v1/me/privacy-space') {
      return Response.json({
        owner_id: 1,
        has_password: true,
        unlock_seconds: 15,
        active: true,
        unlocked: true,
        expires_at: null,
      });
    }
    if (pathname === '/api/v1/me/privacy-space/favorites') {
      return Response.json({ items: [], total: 0 });
    }
    return new Response(null, { status: 204 });
  });

  const leave = privacy.enterPrivacyScreen(tok);
  await privacy.checkPrivacy(tok);
  leave(); // Starts 15s expiry window (expiresAt = 16000)
  t.mock.timers.setTime(20_000); // Simulate throttled timer past expiry while on another route
  env.document.visibilityState = 'hidden';
  env.document.dispatchEvent(new Event('visibilitychange'));
  await flush();

  assert.equal(privacy.privacySnapshot().status, 'locked');
  assert.equal(sent.filter((r) => r.method === 'DELETE' && r.pathname === '/api/v1/me/privacy-space/unlock').length, 1);
  env.localStorage.removeItem(LS_KEYS.userInfo);
  env.window.dispatchEvent(new Event('user_info_updated'));
});

/* -------------------------------------------------------------------------- */
/*  P1-6 & P2-12: Safari ImageCropper WebP->PNG fallback + pinch              */
/* -------------------------------------------------------------------------- */

test('P1-6 / P2-12: encodeCroppedCanvas detects Safari PNG fallback, flattens transparent ground to white, and AccountPane maps extensions', async () => {
  const { encodeCroppedCanvas } = loadTsModule('components/ImageCropper.tsx', {
    fallbackProxy: true,
    globals: { console: quietConsole },
  });

  /* 1. Chrome/Firefox supporting WebP: returns image/webp directly with zero flattening. */
  const chromeOps = [];
  const chromeCtx = {
    globalCompositeOperation: 'source-over',
    fillStyle: '',
    fillRect(...args) {
      chromeOps.push(['fillRect', this.globalCompositeOperation, this.fillStyle, ...args]);
    },
  };
  const chromeCanvas = {
    width: 512,
    height: 512,
    toBlob(cb, type) {
      cb(new Blob(['webp-bytes'], { type }));
    },
  };
  const chromeBlob = await encodeCroppedCanvas(chromeCanvas, chromeCtx, 0.9);
  assert.equal(chromeBlob.type, 'image/webp');
  assert.deepEqual(chromeOps, [], 'WebP preserves alpha without flattening');

  /* 2. Safari 16.4–18+: toBlob('image/webp') resolves with a non-null image/png Blob! */
  const safariOps = [];
  const safariRequested = [];
  const safariCtx = {
    globalCompositeOperation: 'source-over',
    fillStyle: '',
    fillRect(...args) {
      safariOps.push([this.globalCompositeOperation, this.fillStyle, ...args]);
    },
  };
  const safariCanvas = {
    width: 512,
    height: 512,
    toBlob(cb, type) {
      safariRequested.push(type);
      if (type === 'image/webp') cb(new Blob(['huge-png'], { type: 'image/png' }));
      else cb(new Blob(['compact-jpg'], { type: 'image/jpeg' }));
    },
  };
  const safariBlob = await encodeCroppedCanvas(safariCanvas, safariCtx, 0.9);
  assert.deepEqual(safariRequested, ['image/webp', 'image/jpeg']);
  assert.equal(safariBlob.type, 'image/jpeg');
  assert.deepEqual(safariOps, [['destination-over', '#ffffff', 0, 0, 512, 512]]);
  assert.equal(safariCtx.globalCompositeOperation, 'source-over');

  /* 3. Source invariants: CTM restored before flatten, Safari gesture* bound non-passively, AccountPane maps .png. */
  const cropperSrc = readRepoFile('components/ImageCropper.tsx');
  assert.match(cropperSrc, /ctx\.save\(\)[\s\S]*?ctx\.drawImage\([\s\S]*?ctx\.restore\(\)/);
  assert.match(cropperSrc, /addEventListener\('gesturestart',\s*onGestureStart,\s*\{\s*passive:\s*false\s*\}\)/);
  assert.match(cropperSrc, /addEventListener\('gesturechange',\s*onGestureChange,\s*\{\s*passive:\s*false\s*\}\)/);
  assert.match(cropperSrc, /addEventListener\('gestureend',\s*onGestureEnd,\s*\{\s*passive:\s*false\s*\}\)/);
  assert.match(
    cropperSrc,
    /if\s*\(touchGesture \|\| pointers\.current\.size >= 2\)\s*\{\s*touchGesture = true;\s*lastScale = nextScale;\s*return;\s*\}/,
    'latches touch-pinch ownership and updates lastScale so finger lift does not jump zoom',
  );

  const accountPaneSrc = readRepoFile('app/settings/AccountPane.tsx');
  assert.match(accountPaneSrc, /blob\.type === 'image\/webp' \? 'webp' : blob\.type === 'image\/png' \? 'png' : 'jpg'/);
});

/* -------------------------------------------------------------------------- */
/*  P1-7: Safari Favorite folder clipboard retry toast                        */
/* -------------------------------------------------------------------------- */

test('P1-7: shareFolderLink retains generated URL on clipboard failure and useFolderCommands offers a fresh-tap retry toast', async () => {
  const tok = 'share-tok';
  env.localStorage.setItem(LS_KEYS.userInfo, JSON.stringify({ token: tok, id: 7, username: '小马' }));
  env.window.location = {
    origin: 'https://picpony.top',
    pathname: '/favorites',
    search: '',
    hash: '',
    href: 'https://picpony.top/favorites',
  };
  env.setFetch(async () =>
    Response.json({ share_id: 'SafariFolderShareId00001', preview_status: 'generic' }, { status: 201 }),
  );

  const navDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const htmlElDesc = Object.getOwnPropertyDescriptor(globalThis, 'HTMLElement');
  const prevExecCommand = env.document.execCommand;
  const prevCreateElement = env.document.createElement;
  const prevBody = env.document.body;
  try {
    /* Simulate Safari revoking clipboard activation across await. */
    globalThis.HTMLElement = class HTMLElement {};
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        clipboard: {
          writeText: async () => {
            throw new DOMException('NotAllowedError', 'NotAllowedError');
          },
        },
      },
    });
    env.document.execCommand = () => false;
    env.document.body = { appendChild() {} };
    env.document.createElement = () => ({
      value: '',
      style: {},
      setAttribute() {},
      focus() {},
      select() {},
      setSelectionRange() {},
      remove() {},
    });

    const result = await shareFolderLink(tok, '小马', 3, '壁纸');
    assert.deepEqual(result, {
      url: 'https://picpony.top/s/SafariFolderShareId00001',
      copied: false,
    });
    assert.equal(await copyFolderLink(tok, '小马', 3, '壁纸'), false);
  } finally {
    env.document.execCommand = prevExecCommand;
    env.document.createElement = prevCreateElement;
    env.document.body = prevBody;
    if (htmlElDesc) Object.defineProperty(globalThis, 'HTMLElement', htmlElDesc);
    else delete globalThis.HTMLElement;
    if (navDesc) Object.defineProperty(globalThis, 'navigator', navDesc);
    else delete globalThis.navigator;
  }

  /* Verify useFolderCommands surfaces '已生成分享链接' + fresh-tap 复制 action when !copied. */
  const toasts = [];
  let copyCalls = [];
  let allowFreshTapCopy = true;
  const hooks = createReactHarness();
  const { useFolderCommands } = loadTsModule('components/favorites/useFolderCommands.tsx', {
    fallbackProxy: true,
    globals: { console: quietConsole },
    overrides: {
      ...hooks.dependencies,
      'next/navigation': { useRouter: () => ({ push() {} }) },
      '@/components/Toast': { showToast: (...args) => toasts.push(args) },
      '@/components/ConfirmDialog': { useConfirm: () => ({ confirm: async () => true, confirmDialog: null }) },
      '@/components/ShareToContactDialog': { useShareToContact: () => ({ share() {}, shareDialog: null }) },
      '@/lib/hooks': {
        readToken: () => tok,
        readUserInfo: () => ({ id: 7, username: '小马' }),
      },
      '@/lib/settingsSync': {
        useSyncedSetting: (k) => (k === 'showFaves' ? true : null),
      },
      '@/lib/favorites': {
        favoritesHref: () => '/favorites',
        folderLabel: (f) => f.name,
        settled: (p) => p,
      },
      '@/lib/favoritesShare': {
        shareFolderLink: async () => ({ url: 'https://picpony.top/s/SafariFolderShareId00001', copied: false }),
      },
      '@/lib/utils': {
        copyText: async (text) => {
          copyCalls.push(text);
          return allowFreshTapCopy;
        },
      },
    },
  });

  const cmd = hooks.render(() =>
    useFolderCommands({
      token: tok,
      folders: [{ id: 3, name: '壁纸', isMain: false, itemCount: 1, latestImageId: null, createdAt: null }],
      defaultFolder: { id: 1, name: '默认收藏夹' },
    }),
  );
  await cmd.run({ id: 3, name: '壁纸', isMain: false, itemCount: 1, latestImageId: null, createdAt: null }, 'copy');

  assert.equal(toasts.length, 1);
  assert.equal(toasts[0][0], '已生成分享链接');
  assert.equal(toasts[0][1], 'info');
  assert.equal(toasts[0][2].action.label, '复制');

  /* Tapping the toast's 复制 action copies the preserved URL inside a fresh gesture. */
  toasts[0][2].action.onClick();
  await flush();
  assert.deepEqual(copyCalls, ['https://picpony.top/s/SafariFolderShareId00001']);
  assert.deepEqual(toasts[1], ['已复制链接', 'success']);

  allowFreshTapCopy = false;
  toasts[0][2].action.onClick();
  await flush();
  assert.deepEqual(toasts[2], ['复制失败，请检查剪贴板权限', 'error']);
});

/* -------------------------------------------------------------------------- */
/*  P2-4: Assistant localStorage SecurityError guard                          */
/* -------------------------------------------------------------------------- */

test('P2-4: Assistant session creation and receipt journal never throw synchronous SecurityError when localStorage is blocked', () => {
  const lsDesc = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const winLsDesc = Object.getOwnPropertyDescriptor(env.window, 'localStorage');
  const throwSecurityError = () => {
    throw new DOMException('The operation is insecure.', 'SecurityError');
  };

  try {
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, get: throwSecurityError });
    Object.defineProperty(env.window, 'localStorage', { configurable: true, get: throwSecurityError });

    /* Creating the session must not throw synchronously on blocked site storage. */
    let session;
    assert.doesNotThrow(() => {
      session = createAssistantSession('tok', '42', {
        active: () => true,
        navigate: async () => {},
      });
    });
    session.dispose();

    const store = journalMod.browserJournalStorage();
    assert.equal(store.getItem('any-key'), null);
    assert.throws(() => store.setItem('any-key', '1'), /浏览器未能保存操作记录，请允许本地存储后再试/);
    assert.throws(() => store.removeItem('any-key'), /浏览器未能保存操作记录，请允许本地存储后再试/);

    const journal = journalMod.createReceiptJournal(store, '42');
    assert.equal(journal.get('00000000-0000-4000-8000-000000000001', 'c1'), undefined);
    assert.throws(
      () => journal.start('00000000-0000-4000-8000-000000000001', 'c1'),
      /浏览器未能保存操作记录，请允许本地存储后再试/,
    );
  } finally {
    if (lsDesc) Object.defineProperty(globalThis, 'localStorage', lsDesc);
    else delete globalThis.localStorage;
    if (winLsDesc) Object.defineProperty(env.window, 'localStorage', winLsDesc);
    else delete env.window.localStorage;
  }

  /* A custom storage throwing SecurityError on getItem/setItem is also guarded cleanly. */
  const hostileStorage = {
    getItem() {
      throw new DOMException('blocked', 'SecurityError');
    },
    setItem() {
      throw new DOMException('blocked', 'SecurityError');
    },
    removeItem() {
      throw new DOMException('blocked', 'SecurityError');
    },
  };
  const guarded = journalMod.createReceiptJournal(hostileStorage, '42');
  assert.equal(guarded.get('00000000-0000-4000-8000-000000000001', 'c1'), undefined);
  assert.throws(
    () => guarded.start('00000000-0000-4000-8000-000000000001', 'c1'),
    /浏览器未能保存操作记录，请允许本地存储后再试/,
  );
});
