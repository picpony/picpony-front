import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { requireTypeStripping } from '../../scripts/lib/tsResolve.mjs';
import { installBrowserEnv } from '../helpers/env.mjs';
import { loadTsModule } from '../helpers/vmLoader.mjs';
import worker from '../../workers/derpi-media.mjs';

requireTypeStripping('mediaRoute.test');
const REMOTE_RELAY = 'https://media-relay.invalid:8443';
process.env.NEXT_PUBLIC_PICPONY_MEDIA_RELAY_ORIGIN = REMOTE_RELAY;
const env = installBrowserEnv({
  routePolicy: { api: 'auto', forceMediaAcceleration: true, forcedMediaMethod: 'relay' },
});
after(() => env.restore());
const {
  acceleratedMediaUrl,
  directMediaUrl,
  isRelayMediaPath,
  isRelayMediaUrl,
  mediaOrigin,
  mediaUrlFor,
  relayMediaUrl,
} = await import('@/lib/mediaRoute');
const remoteRelayMediaUrl = mediaUrlFor(true, 'taiwan');
const {
  changeMediaAcceleration,
  changeMediaMethod,
  changeParallelMedia,
  currentMediaUrl,
  effectiveMediaMethod,
  readMediaMethod,
  readParallelMedia,
  subscribeMediaRoute,
  subscribeMediaSize,
} = await import('@/lib/mediaSizeStore');
const route = await import('@/lib/route');
const { LS_KEYS, COOKIE_KEYS } = await import('@/lib/constants');
const { resolveNextAttempt, createInitialAttempt } = await import('@/lib/imageLoader');
const { buildVideoSources, derpiVideoPosterUrl } = await import('@/lib/videoFormat');

const CDN = 'https://derpicdn.net';
const EDGE = 'https://derpicdn.muyni.dpdns.org';
const RELAY = '/api/media';
const absoluteRelay = env.window.location.origin + RELAY;
const path = '/img/2024/2/29/123';
const raw = `${CDN}${path}/large.png`;
const accelerated = `${EDGE}${path}/large.png`;
const relayed = `${RELAY}${path}/large.png`;
const remoteUrl = `${REMOTE_RELAY}${path}/large.png`;

test('normal and unconfigured CI builds use the verified direct HTTPS port', () => {
  for (const value of [undefined, '']) {
    const api = loadTsModule('lib/mediaRoute.ts', {
      globals: { process: { env: { NEXT_PUBLIC_PICPONY_MEDIA_RELAY_ORIGIN: value } } },
    });
    assert.equal(api.mediaOrigin(true, 'taiwan'), 'https://api.picponycdn.top:14705');
    assert.equal(api.mediaUrlFor(true, 'taiwan')(raw), `https://api.picponycdn.top:14705${path}/large.png`);
    assert.equal(api.mediaOrigin(true), EDGE);
  }
});

test('a temporary remote relay shutdown preserves the device cookie without routing to the disabled host', () => {
  const doc = { cookie: '' };
  const store = loadTsModule('lib/mediaSizeStore.ts', {
    overrides: { react: {}, '@/lib/mediaSizeContext': {}, '@/lib/route': {} },
    globals: {
      window: {},
      document: doc,
      localStorage: { getItem: () => 'taiwan' },
      process: { env: { NEXT_PUBLIC_PICPONY_MEDIA_RELAY_ORIGIN: 'off' } },
    },
  });
  assert.equal(store.readMediaMethod(), 'worker');
  assert.ok(doc.cookie.startsWith(`${COOKIE_KEYS.mediaMethod}=taiwan;`));
});

test('a disabled or invalid HTTPS origin does not enable the remote relay or turn it into a relative URL', () => {
  for (const value of [
    'off',
    'http://test.invalid',
    REMOTE_RELAY + '/x',
    REMOTE_RELAY + '?q',
    REMOTE_RELAY + '#',
    'https://token@test.invalid',
    CDN,
    EDGE,
  ]) {
    const api = loadTsModule('lib/mediaRoute.ts', {
      globals: { process: { env: { NEXT_PUBLIC_PICPONY_MEDIA_RELAY_ORIGIN: value } } },
    });
    assert.equal(api.REMOTE_RELAY_ORIGIN, '');
    assert.equal(api.isMediaMethod('taiwan'), false);
    assert.equal(api.parseMediaMethod('taiwan'), 'worker');
    assert.equal(api.mediaUrlFor(true, 'taiwan')(raw), accelerated);
    assert.equal(api.directMediaUrl(remoteUrl), remoteUrl);
  }
});

test('default-off device preference survives the forced policy, even before hydration and across tabs', async () => {
  env.values.set(LS_KEYS.mediaAcceleration, 'false');
  assert.equal(route.forcedMediaMethod(), 'relay');
  assert.equal(currentMediaUrl(raw), relayed);
  await route.ensureRoutePolicy();
  const updates = [];
  const unsubscribe = subscribeMediaRoute(() => updates.push(currentMediaUrl(raw)));
  try {
    route.applySavedRoutePolicy({ global_api_route_policy: 'direct' });
    assert.equal(currentMediaUrl(raw), relayed);
    changeMediaAcceleration(true);
    changeMediaMethod('relay');
    assert.equal(env.values.get(LS_KEYS.mediaAcceleration), 'false');
    assert.equal(env.values.has(LS_KEYS.mediaMethod), false);
    assert.equal(env.cookies.has(COOKIE_KEYS.mediaMethod), false);
    route.applySavedRoutePolicy({ global_force_media_acceleration: false, global_forced_media_method: 'relay' });
    assert.equal(route.forcedMediaMethod(), null);
    assert.equal(route.apiPolicy(), 'direct');
    assert.equal(currentMediaUrl(raw), raw);
    assert.equal(env.cookies.has(COOKIE_KEYS.mediaAcceleration), false);
    changeMediaAcceleration(true);
    assert.equal(currentMediaUrl(raw), accelerated);
    assert.equal(env.cookies.get(COOKIE_KEYS.mediaAcceleration), 'true');
    env.values.set(LS_KEYS.mediaAcceleration, 'false');
    env.window.dispatchEvent({ type: 'storage', key: LS_KEYS.mediaAcceleration });
    assert.equal(updates.at(-1), raw);
    env.values.delete(LS_KEYS.mediaAcceleration);
    env.window.dispatchEvent({ type: 'storage', key: LS_KEYS.mediaAcceleration });
    assert.equal(updates.at(-1), raw);
    assert.equal(
      route.routePolicyFromWire({ policy: { api_policy: 'direct', force_media_acceleration: true } })
        .global_force_media_acceleration,
      true,
    );
  } finally {
    unsubscribe();
  }
});

test('a site pin switches rendered and imperative routes together without replacing the device method', () => {
  route.applySavedRoutePolicy({ global_force_media_acceleration: false });
  changeMediaAcceleration(true);
  changeMediaMethod('relay');
  const updates = [];
  const unsubscribe = subscribeMediaRoute(() => updates.push([effectiveMediaMethod(), currentMediaUrl(raw)]));
  try {
    route.applySavedRoutePolicy({ global_force_media_acceleration: true, global_forced_media_method: 'worker' });
    changeMediaMethod('worker');
    changeMediaAcceleration(false);
    assert.equal(env.values.get(LS_KEYS.mediaMethod), 'relay');
    assert.equal(env.cookies.get(COOKIE_KEYS.mediaMethod), 'relay');
    assert.equal(env.values.get(LS_KEYS.mediaAcceleration), 'true');
    route.applySavedRoutePolicy({ global_forced_media_method: 'relay' });
    route.applySavedRoutePolicy({ global_forced_media_method: 'taiwan' });
    route.applySavedRoutePolicy({ global_forced_media_method: 'worker' });
    route.applySavedRoutePolicy({ global_force_media_acceleration: false });
    assert.deepEqual(updates, [
      ['worker', accelerated],
      ['relay', relayed],
      ['taiwan', remoteUrl],
      ['worker', accelerated],
      ['relay', relayed],
    ]);
  } finally {
    unsubscribe();
    changeMediaMethod('worker');
  }
});

test('the device keeps its method when disabled and can still choose one under a legacy forced policy', () => {
  route.applySavedRoutePolicy({ global_force_media_acceleration: false });
  assert.equal(readMediaMethod(), 'worker');
  changeMediaAcceleration(false);
  route.applySavedRoutePolicy({ global_force_media_acceleration: true, global_forced_media_method: 'worker' });
  route.applySavedRoutePolicy({ global_force_media_acceleration: true });
  assert.equal(route.forcedMediaMethod(), null);
  changeMediaMethod('relay');
  assert.equal(currentMediaUrl(raw), relayed);
  assert.equal(env.values.has(LS_KEYS.mediaAcceleration), false);
  assert.equal(env.values.get(LS_KEYS.mediaMethod), 'relay');
  assert.equal(env.cookies.get(COOKIE_KEYS.mediaMethod), 'relay');
  route.applySavedRoutePolicy({ global_force_media_acceleration: false });
  assert.equal(currentMediaUrl(relayed), raw);
  assert.equal(readMediaMethod(), 'relay');
  changeMediaAcceleration(true);
  assert.equal(currentMediaUrl(raw), relayed);
  changeMediaMethod('worker');
  assert.equal(currentMediaUrl(relayed), accelerated);
  assert.equal(env.values.has(LS_KEYS.mediaMethod), false);
  assert.equal(env.cookies.has(COOKIE_KEYS.mediaMethod), false);
});

test('method changes from another tab reach subscribers and update the SSR cookie', () => {
  changeMediaAcceleration(true);
  const updates = [];
  const unsubscribe = subscribeMediaRoute(() => updates.push(currentMediaUrl(raw)));
  try {
    env.values.set(LS_KEYS.mediaMethod, 'relay');
    env.window.dispatchEvent({ type: 'storage', key: LS_KEYS.mediaMethod });
    assert.deepEqual(updates, [relayed]);
    assert.equal(env.cookies.get(COOKIE_KEYS.mediaMethod), 'relay');
    env.values.set(LS_KEYS.mediaMethod, 'invalid');
    env.window.dispatchEvent({ type: 'storage', key: LS_KEYS.mediaMethod });
    assert.deepEqual(updates, [relayed, accelerated]);
    assert.equal(env.cookies.has(COOKIE_KEYS.mediaMethod), false);
    changeMediaMethod('relay');
    env.values.clear();
    env.window.dispatchEvent({ type: 'storage', key: null });
    assert.deepEqual(updates, [relayed, accelerated, relayed, raw]);
    assert.equal(env.cookies.has(COOKIE_KEYS.mediaMethod), false);
  } finally {
    unsubscribe();
  }
});

test('parallel loading defaults on and can change while acceleration is off or forced', () => {
  route.applySavedRoutePolicy({ global_force_media_acceleration: false });
  changeMediaAcceleration(false);
  assert.equal(readParallelMedia(), true);
  changeParallelMedia(false);
  assert.equal(readParallelMedia(), false);
  changeParallelMedia(true);
  assert.equal(env.values.has(LS_KEYS.parallelMedia), false);
  assert.equal(readParallelMedia(), true);
  assert.equal(currentMediaUrl(raw), raw);
  route.applySavedRoutePolicy({ global_force_media_acceleration: true });
  assert.equal(readParallelMedia(), true);
  changeParallelMedia(false);
  assert.equal(env.values.get(LS_KEYS.parallelMedia), 'false');
  assert.equal(readParallelMedia(), false);
  assert.equal(currentMediaUrl(raw), accelerated);
  assert.equal(env.values.has(LS_KEYS.mediaAcceleration), false);
  route.applySavedRoutePolicy({ global_force_media_acceleration: false });
  changeMediaAcceleration(true);
});

test('parallel loading reacts to same-tab writes, other tabs and storage clear', () => {
  const updates = [];
  const unsubscribe = subscribeMediaSize(() => updates.push(readParallelMedia()));
  try {
    changeParallelMedia(false);
    env.values.set(LS_KEYS.parallelMedia, 'invalid');
    env.window.dispatchEvent({ type: 'storage', key: LS_KEYS.parallelMedia });
    env.values.set(LS_KEYS.parallelMedia, 'false');
    env.window.dispatchEvent({ type: 'storage', key: LS_KEYS.parallelMedia });
    env.values.clear();
    env.window.dispatchEvent({ type: 'storage', key: null });
    assert.deepEqual(updates, [false, true, false, true]);
  } finally {
    unsubscribe();
  }
});

test('the current selection still works if the device cannot write localStorage', (t) => {
  t.mock.method(env.localStorage, 'setItem', () => {
    throw new Error('QuotaExceededError');
  });
  changeMediaAcceleration(true);
  changeParallelMedia(true);
  changeMediaMethod('relay');
  assert.equal(readParallelMedia(), true);
  assert.equal(env.values.has(LS_KEYS.mediaMethod), false);
  assert.equal(currentMediaUrl(raw), relayed);
  assert.equal(env.cookies.get(COOKIE_KEYS.mediaMethod), 'relay');
  changeMediaMethod('worker');
  changeParallelMedia(false);
  assert.equal(readParallelMedia(), false);
  assert.equal(currentMediaUrl(raw), accelerated);
});

test('the remote relay is a device preference and a metered relay, not a speculative warmup', () => {
  changeMediaAcceleration(true);
  changeMediaMethod('taiwan');
  assert.equal(env.cookies.get(COOKIE_KEYS.mediaMethod), 'taiwan');
  assert.equal(env.values.get(LS_KEYS.mediaMethod), 'taiwan');
  assert.equal(currentMediaUrl(raw), remoteUrl);
  assert.ok(isRelayMediaUrl(remoteUrl));
  assert.equal(isRelayMediaUrl(accelerated), false);
  changeMediaMethod('worker');
});

test('only approved, public objects are mapped; private keys, API paths and nested URLs never cross the boundary', () => {
  assert.equal(mediaOrigin(true), EDGE);
  assert.equal(mediaOrigin(false), CDN);
  assert.equal(mediaOrigin(true, 'worker'), EDGE);
  assert.equal(mediaOrigin(true, 'relay'), RELAY);
  assert.equal(mediaOrigin(true, 'taiwan'), REMOTE_RELAY);
  assert.equal(mediaOrigin(false, 'taiwan'), CDN);
  assert.equal(mediaOrigin(false, 'relay'), CDN);
  assert.equal(mediaUrlFor(true), acceleratedMediaUrl);
  assert.equal(mediaUrlFor(true, 'relay'), relayMediaUrl);
  assert.equal(mediaUrlFor(false, 'relay'), directMediaUrl);
  for (const value of [
    '',
    '/api/v1/media/asset',
    'blob:local',
    'data:image/png;base64,test',
    `/_next/image?url=${encodeURIComponent(raw)}`,
    'https://derpicdn.net.example/img/2024/2/29/123/large.png',
    'https://derpicdn.net@other.test/img/2024/2/29/123/large.png',
    'https://user@derpicdn.net/img/2024/2/29/123/large.png',
    `https://other.test${RELAY}${path}/large.png`,
    `https://app.invalid.example${RELAY}${path}/large.png`,
    `https://user@app.invalid${RELAY}${path}/large.png`,
    `${RELAY}${path}-key/full.png`,
    `${absoluteRelay}${path}/large.png?private=1`,
    'https://derpicdn.net/img/view/2025/2/29/123.png',
    `${CDN}/img/view/2024/2/29/123-key.png`,
    `${CDN}${path}-key/medium.png`,
    `${raw}?key=secret`,
    `${raw}?retry=10&private=1`,
    `${raw}?retry=1&retry=2`,
    `${CDN}/img/view/2024/2/29/123.svg`,
    `${CDN}/img/download/2024/2/29/123.png`,
    `${CDN}${path}/%2e%2e/full.png`,
    `${CDN}${path}/other.png`,
    `${CDN}/api/v1/json/images/123`,
  ]) {
    assert.equal(acceleratedMediaUrl(value), value);
    assert.equal(relayMediaUrl(value), value);
    assert.equal(remoteRelayMediaUrl(value), value);
    assert.equal(directMediaUrl(value), value);
  }
});

test('public originals and large renditions switch routes, retaining video time fragments', () => {
  for (const file of [
    '/img/view/2014/8/18/702641.png',
    '/img/view/2024/02/29/123__safe_tag+tag.gif',
    `${path}/large.jpg`,
    `${path}/tall.apng`,
    `${path}/full.webm`,
  ]) {
    assert.equal(isRelayMediaPath(file), true);
    for (const suffix of ['', '#t=0.1,1.5']) {
      for (const base of [CDN, EDGE, RELAY, absoluteRelay, REMOTE_RELAY]) {
        const src = base + file + suffix;
        assert.equal(remoteRelayMediaUrl(src), REMOTE_RELAY + file + suffix);
        assert.equal(directMediaUrl(src), CDN + file + suffix);
        assert.equal(acceleratedMediaUrl(src), EDGE + file + suffix);
        assert.equal(relayMediaUrl(src), RELAY + file + suffix);
      }
    }
  }
});

test('the server path check rejects noncanonical, private, query and fragment-bearing paths', () => {
  for (const file of [
    raw,
    `${path}/large.png?retry=12`,
    `${path}/large.png#t=1`,
    `${path}/large.png?`,
    `${path}/large.svg`,
    `${path}/%2e%2e/full.png`,
    `${path}-key/full.png`,
    '/img/view/2025/2/29/123.png',
    '/img/view/2024/2/29/123-key.png',
    '/img/download/2024/2/29/123.png',
  ]) {
    assert.equal(isRelayMediaPath(file), false, file);
  }
});

test('previews and cache-busted requests stay direct on all accelerated routes', () => {
  for (const slot of ['thumb_tiny', 'thumb_small', 'thumb', 'small', 'medium']) {
    for (const ext of ['png', 'gif', 'mp4', 'webm']) {
      const file = `${path}/${slot}.${ext}#t=0.1`;
      assert.equal(isRelayMediaPath(`${path}/${slot}.${ext}`), false);
      assert.equal(acceleratedMediaUrl(CDN + file), CDN + file);
      assert.equal(acceleratedMediaUrl(EDGE + file), CDN + file);
      assert.equal(relayMediaUrl(CDN + file), CDN + file);
      assert.equal(relayMediaUrl(RELAY + file), CDN + file);
      assert.equal(remoteRelayMediaUrl(CDN + file), CDN + file);
      assert.equal(remoteRelayMediaUrl(REMOTE_RELAY + file), CDN + file);
    }
  }
  for (const base of [CDN, EDGE, RELAY, absoluteRelay, REMOTE_RELAY]) {
    const file = `${path}/full.mp4?retry=12#t=0.1`;
    assert.equal(remoteRelayMediaUrl(base + file), CDN + file);
    assert.equal(acceleratedMediaUrl(base + file), CDN + file);
    assert.equal(relayMediaUrl(base + file), CDN + file);
  }
});

test('a failed accelerated request immediately switches to direct and never goes back', () => {
  for (const base of [EDGE, RELAY, absoluteRelay, REMOTE_RELAY]) {
    const url = `${base}${path}/large.png#t=0.1`;
    const initial = createInitialAttempt(url, { optimize: false });
    assert.equal(initial.directAttempts, 0);
    const direct = resolveNextAttempt(url, initial);
    assert.equal(direct.url, raw + '#t=0.1');
    assert.equal(direct.delayMs, 0);
    assert.equal(direct.directAttempts, 1);
    const retry = resolveNextAttempt(url, direct);
    assert.equal(retry.directAttempts, 2);
    assert.ok(retry.url.startsWith(raw));
    assert.match(retry.url, /\?retry=\d+#t=0\.1$/);
    assert.ok(retry.delayMs > 0);
    assert.equal(resolveNextAttempt(url, retry).giveUp, true);
  }
  const optimized = createInitialAttempt(raw);
  assert.equal(resolveNextAttempt(accelerated, optimized).url, raw, 'optimizer failures go directly to the CDN');
});

test('the Worker accepts accelerated originals and high-resolution video source pairs', async (t) => {
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    requests.push(url);
    return new Response(null, { status: 304 });
  });
  const video = `${CDN}${path}/full.webm`;
  const poster = derpiVideoPosterUrl({ representations: { thumb: `${CDN}${path}/thumb.webm` } });
  assert.equal(acceleratedMediaUrl(poster), `${CDN}${path}/thumb.gif`);
  const sources = buildVideoSources(video, 'webm', { preferWebm: false });
  for (const url of [raw, `${CDN}/img/view/2024/2/29/123__safe_tag+tag.gif`, ...sources.map((s) => s.src)]) {
    const edge = acceleratedMediaUrl(url);
    assert.equal(edge, url.replace(CDN, EDGE));
    assert.equal(acceleratedMediaUrl(edge), edge);
    assert.equal(directMediaUrl(edge), url);
    const response = await worker.fetch(new Request(edge, { headers: { Origin: 'https://dev.picpony.top' } }));
    assert.equal(response.status, 304);
    assert.equal(requests.at(-1), url);
  }
  assert.equal(acceleratedMediaUrl(video + '#t=0.1'), `${EDGE}${path}/full.webm#t=0.1`);
});
