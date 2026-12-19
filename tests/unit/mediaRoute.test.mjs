import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { requireTypeStripping } from '../../scripts/lib/tsResolve.mjs';
import { installBrowserEnv } from '../helpers/env.mjs';
import worker from '../../workers/derpi-media.mjs';

requireTypeStripping('mediaRoute.test');
const env = installBrowserEnv({ routePolicy: { api: 'auto', forceMediaAcceleration: true } });
after(() => env.restore());
const { acceleratedMediaUrl, directMediaUrl, mediaOrigin } = await import('@/lib/mediaRoute');
const { changeMediaAcceleration, currentMediaUrl, subscribeMediaRoute } = await import('@/lib/mediaSizeStore');
const route = await import('@/lib/route');
const { LS_KEYS, COOKIE_KEYS } = await import('@/lib/constants');
const { resolveNextAttempt, createInitialAttempt } = await import('@/lib/imageLoader');
const { buildVideoSources, derpiVideoPosterUrl } = await import('@/lib/videoFormat');

const CDN = 'https://derpicdn.net';
const EDGE = 'https://derpicdn.muyni.dpdns.org';
const path = '/img/2024/2/29/123';
const raw = `${CDN}${path}/large.png`;
const accelerated = `${EDGE}${path}/large.png`;

test('default-on device preference survives the forced policy, even before hydration and across tabs', async () => {
  env.values.set(LS_KEYS.mediaAcceleration, 'false');
  assert.equal(currentMediaUrl(raw), accelerated);
  await route.ensureRoutePolicy();
  const updates = [];
  const unsubscribe = subscribeMediaRoute(() => updates.push(currentMediaUrl(raw)));
  try {
    route.applySavedRoutePolicy({ global_api_route_policy: 'direct' });
    assert.equal(currentMediaUrl(raw), accelerated);
    changeMediaAcceleration(true);
    assert.equal(env.values.get(LS_KEYS.mediaAcceleration), 'false');
    route.applySavedRoutePolicy({ global_force_media_acceleration: false });
    assert.equal(route.apiPolicy(), 'direct');
    assert.equal(currentMediaUrl(raw), raw);
    assert.equal(env.cookies.get(COOKIE_KEYS.mediaAcceleration), 'false');
    changeMediaAcceleration(true);
    assert.equal(currentMediaUrl(raw), accelerated);
    assert.equal(env.cookies.has(COOKIE_KEYS.mediaAcceleration), false);
    env.values.set(LS_KEYS.mediaAcceleration, 'false');
    env.window.dispatchEvent({ type: 'storage', key: LS_KEYS.mediaAcceleration });
    assert.equal(updates.at(-1), raw);
    env.values.delete(LS_KEYS.mediaAcceleration);
    env.window.dispatchEvent({ type: 'storage', key: LS_KEYS.mediaAcceleration });
    assert.equal(updates.at(-1), accelerated);
    assert.equal(
      route.routePolicyFromWire({ policy: { api_policy: 'direct', force_media_acceleration: true } })
        .global_force_media_acceleration,
      true,
    );
  } finally {
    unsubscribe();
  }
});

test('only approved, public objects are mapped; private keys, API paths and nested URLs never cross the boundary', () => {
  assert.equal(mediaOrigin(true), EDGE);
  assert.equal(mediaOrigin(false), CDN);
  for (const value of [
    '',
    '/api/v1/media/asset',
    'blob:local',
    'data:image/png;base64,test',
    `/_next/image?url=${encodeURIComponent(raw)}`,
    'https://derpicdn.net.example/img/2024/2/29/123/large.png',
    'https://derpicdn.net@other.test/img/2024/2/29/123/large.png',
    'https://user@derpicdn.net/img/2024/2/29/123/large.png',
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
  ])
    assert.equal(acceleratedMediaUrl(value), value);
});

test('browser and deployable Worker agree on originals, video source pairs, posters and same-host retries', async (t) => {
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    requests.push(url);
    return new Response(null, { status: 304 });
  });
  const video = `${CDN}${path}/thumb.webm`;
  const poster = derpiVideoPosterUrl({ representations: { thumb: video } });
  const sources = buildVideoSources(video, 'webm', { preferWebm: false });
  const optimized = createInitialAttempt(raw);
  assert.equal(optimized.url, raw);
  const first = resolveNextAttempt(accelerated, optimized);
  assert.equal(first.url, accelerated);
  const retry = resolveNextAttempt(accelerated, first);
  assert.ok(retry.url.startsWith(accelerated + '?retry='));
  for (const url of [
    raw,
    `${CDN}/img/view/2024/2/29/123__safe_tag+tag.gif`,
    poster,
    ...sources.map((s) => s.src),
    directMediaUrl(retry.url),
  ]) {
    const edge = acceleratedMediaUrl(url);
    assert.equal(edge, url.replace(CDN, EDGE));
    assert.equal(acceleratedMediaUrl(edge), edge);
    assert.equal(directMediaUrl(edge), url);
    const response = await worker.fetch(new Request(edge, { headers: { Origin: 'https://dev.picpony.top' } }));
    assert.equal(response.status, 304);
    assert.equal(requests.at(-1), url);
  }
  assert.equal(acceleratedMediaUrl(video + '#t=0.1'), `${EDGE}${path}/thumb.webm#t=0.1`);
});
