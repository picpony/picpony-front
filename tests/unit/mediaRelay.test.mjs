import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deferred, flush } from '../helpers/env.mjs';
import { loadTsModule } from '../helpers/vmLoader.mjs';

const SITE = 'https://picpony.top';
const VIEW = '/img/view/2014/8/18/702641.png';
const STEM = '/img/2024/02/29/123';
const VIDEO = `${STEM}/full.webm`;
const MODIFIED = 'Wed, 01 Jan 2025 00:00:00 GMT';
const MEDIA = { 'Content-Type': 'image/png' };

// Load the real route and application guards. Substitute only remote I/O, the durable ledger and,
// where necessary, time. Requests, Responses and both kinds of readable stream are native Node.
function fixture(reply, reserve = () => true, globals = {}, monthEnd = () => Date.now() + 86_400_000) {
  const calls = [];
  const debits = [];
  const route = loadTsModule('app/api/media/[...path]/route.ts', {
    jsx: false,
    overrides: {
      '@/lib/mediaQuota.server': {
        mediaMonthEnd: monthEnd,
        async reserveMediaBytes(bytes) {
          debits.push(bytes);
          return reserve(bytes, debits.length);
        },
      },
    },
    globals: {
      ...globals,
      async fetch(url, init) {
        const outgoing = new Request(url, init);
        calls.push(outgoing);
        return reply(outgoing);
      },
    },
  });
  function request(path = VIEW, headers = { Origin: SITE }, method = 'GET', signal, host = SITE) {
    return route[method](new Request(`${host}/api/media${path}`, { method, headers, signal }));
  }
  return { request, calls, debits, route };
}

function sandbox(response) {
  assert.equal(response.headers.get('Cache-Control'), 'private, no-store, no-transform');
  assert.equal(response.headers.get('Content-Security-Policy'), "sandbox; default-src 'none'; frame-ancestors 'none'");
  assert.equal(response.headers.get('X-Content-Type-Options'), 'nosniff');
  assert.equal(response.headers.get('Cross-Origin-Resource-Policy'), 'same-origin');
  assert.equal(response.headers.get('X-Accel-Buffering'), 'no');
  for (const name of ['Location', 'Set-Cookie', 'Server', 'Access-Control-Allow-Origin', 'X-Media-Family'])
    assert.equal(response.headers.has(name), false, name);
}

test('same-origin reads use one fixed, uncached, anonymous hop and a strict response allowlist', async () => {
  const payload = new Uint8Array([137, 80, 78, 71]);
  const { request, calls } = fixture(
    () =>
      new Response(payload, {
        headers: {
          'Content-Type': 'IMAGE/PNG; charset=binary',
          'Content-Length': '4',
          'Cache-Control': 'public, max-age=86400',
          'Set-Cookie': 'opaque=1',
          'Access-Control-Allow-Origin': '*',
          'X-Media-Family': 'IPv4',
          Server: 'upstream',
          Location: SITE,
        },
      }),
  );
  for (const headers of [
    { 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Dest': 'empty' },
    { 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Dest': 'image' },
    {
      Referer: `${SITE}/pic/1`,
      Cookie: 'session=x',
      Authorization: 'Bearer x',
      'X-Real-IP': '192.0.2.1',
      'X-CSRF-Token': 'private',
      'X-Forwarded-Host': 'foreign.test',
      Accept: 'text/html',
    },
  ]) {
    const response = await request(VIEW, headers);
    assert.equal(response.status, 200);
    sandbox(response);
    assert.equal(response.headers.get('Content-Type'), 'image/png');
    assert.equal(response.headers.get('Content-Length'), '4');
    assert.deepEqual(new Uint8Array(await response.arrayBuffer()), payload);
    const hop = calls.at(-1);
    assert.equal(hop.url, `https://derpicdn.net${VIEW}`);
    assert.equal(hop.cache, 'no-store');
    assert.equal(hop.redirect, 'manual');
    assert.equal(hop.credentials, 'omit');
    assert.deepEqual(Object.fromEntries(hop.headers), { 'accept-encoding': 'identity' });
  }
  assert.equal(calls.length, 3);
});

test('only public original image responses can inherit explicit freshness for a private browser cache', async () => {
  let policy;
  const { request } = fixture((req) => {
    const range = req.headers.get('Range');
    const headers = { ...MEDIA, 'Cache-Control': policy, Age: '120' };
    if (range) headers['Content-Range'] = 'bytes 0-1/4';
    return new Response(new Uint8Array(2), { status: range ? 206 : 200, headers });
  });
  policy = 'public, max-age=3600, immutable';
  for (const headers of [{ Origin: SITE }, { Origin: SITE, Range: 'bytes=0-1' }]) {
    const response = await request(VIEW, headers);
    assert.equal(response.headers.get('Cache-Control'), 'private, max-age=3600, no-transform');
    assert.equal(response.headers.get('Age'), '120');
    await response.arrayBuffer();
  }
  for (policy of ['public, max-age=3600, no-store', 'no-cache, public, max-age=3600', 'private, max-age=30']) {
    const response = await request();
    sandbox(response);
    await response.arrayBuffer();
  }
});

test('dated large renditions and tagged originals accept matching media types even without a declared length', async () => {
  let type;
  const { request } = fixture(() => new Response(new Uint8Array([1, 2]), { headers: { 'Content-Type': type } }));
  for (const [path, mime] of [
    [`${STEM}/large.jpg`, 'image/jpeg'],
    [`${STEM}/large.jpeg`, 'image/jpeg'],
    [`${STEM}/tall.webp`, 'image/webp'],
    [`${STEM}/full.avif`, 'image/avif'],
    [`${STEM}/full.apng`, 'image/png'],
    [VIEW, 'image/apng'],
    ['/img/view/2024/2/29/123__safe_tag+tag.gif', 'image/gif'],
    ['/img/view/2024/2/29/123.mp4', 'video/mp4'],
  ]) {
    type = mime;
    const response = await request(path);
    assert.equal(response.status, 200, path);
    assert.equal(response.headers.get('Content-Type'), mime);
    assert.deepEqual([...new Uint8Array(await response.arrayBuffer())], [1, 2]);
  }
});

test('the public Host and protocol survive a reverse proxy; HEAD and 304 retain only metadata', async () => {
  const metadata = { ETag: '"v1"', 'Last-Modified': MODIFIED };
  const { request, calls } = fixture((r) =>
    r.method === 'HEAD'
      ? new Response(null, { headers: { ...MEDIA, ...metadata, 'Content-Length': '12345' } })
      : new Response(null, { status: 304, headers: metadata }),
  );
  const head = await request(
    VIEW,
    {
      Origin: SITE,
      Host: 'picpony.top',
      'X-Forwarded-Proto': 'https',
      'If-Match': '"v1"',
      'If-Unmodified-Since': MODIFIED,
    },
    'HEAD',
    undefined,
    'http://127.0.0.1:3100',
  );
  assert.equal(head.status, 200);
  assert.equal(head.body, null);
  assert.equal(head.headers.get('Content-Length'), '12345');
  assert.equal(calls[0].method, 'HEAD');
  assert.equal(calls[0].headers.get('If-Match'), '"v1"');
  const fresh = await request(VIEW, { Origin: SITE, 'If-None-Match': '"v1"', 'If-Modified-Since': MODIFIED });
  assert.equal(fresh.status, 304);
  assert.equal(fresh.body, null);
  assert.equal(fresh.headers.get('ETag'), '"v1"');
  assert.equal(fresh.headers.get('Last-Modified'), MODIFIED);
  assert.equal(calls[1].headers.get('If-Modified-Since'), MODIFIED);
  sandbox(head);
  sandbox(fresh);
});

test('TLS-terminated same-origin requests require an exact trusted public site and consistent provenance', async () => {
  const { request, calls } = fixture(() => new Response(null, { headers: MEDIA }));
  const edge = 'https://dev.picpony.top';
  const listener = 'http://127.0.0.1:3100';
  const proxy = {
    Host: '127.0.0.1:3100',
    'X-Forwarded-Proto': 'http',
    'Sec-Fetch-Site': 'same-origin',
    'Sec-Fetch-Dest': 'empty',
  };
  for (const extra of [
    { Referer: edge + '/settings' },
    { Origin: edge },
    { Origin: edge, Referer: edge + '/settings' },
    { 'Sec-Fetch-Dest': 'image', Referer: edge + '/pic/10' },
  ]) {
    assert.equal((await request(VIEW, { ...proxy, ...extra }, 'HEAD', undefined, listener)).status, 200);
  }
  for (const extra of [
    { Referer: 'https://dev.picpony.top.evil.test/' },
    { Referer: 'http://dev.picpony.top/' },
    { Referer: edge + ':4433/' },
    { Origin: 'https://picpony.top', Referer: edge + '/settings' },
    { Referer: 'https://user@dev.picpony.top/' },
    { Referer: edge + '/settings', 'Sec-Fetch-Site': 'same-site' },
    { Origin: edge, 'Sec-Fetch-Site': 'cross-site' },
    { Referer: 'https://example.org/', 'X-Forwarded-Host': 'example.org' },
    { Origin: edge + '/path' },
  ]) {
    assert.equal((await request(VIEW, { ...proxy, ...extra }, 'HEAD', undefined, listener)).status, 403);
  }
  assert.equal((await request(VIEW, { Origin: edge }, 'HEAD', undefined, listener)).status, 403);
  assert.equal(calls.length, 4);
});

test('unhandled methods, private, malformed, small, query, third-party and multi-range requests never spend quota', async () => {
  const { request, calls, debits, route } = fixture();
  for (const path of [
    '/api/v1/images/1',
    '//other.test/full.png',
    '/img/view/2023/2/29/1.png',
    '/img/download/2024/2/29/123.png',
    '/img/view/2024/2/29/123-key.png',
    '/img/view/2024/2/29/123__%2Fpath.png',
    `${STEM}-private/full.png`,
    `${STEM}/large.svg`,
    `${STEM}/full.html`,
    `${STEM}/thumb.png`,
    `${STEM}/small.gif`,
    `${STEM}/medium.webm`,
    `${VIEW}?`,
    `${VIEW}?key=x`,
    `${VIEW}?retry=1`,
    `${VIEW}?url=https://example.org`,
    `${VIEW}#t=1`,
  ])
    assert.equal((await request(path)).status, 404, path);
  for (const headers of [
    {},
    { Origin: 'null' },
    { Origin: `${SITE}.evil.test`, Referer: SITE },
    { Referer: 'not a URL' },
    { Origin: SITE, Referer: 'https://evil.test@picpony.top/' },
    { Referer: 'https://evil.test/' },
    { 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Dest': 'image' },
    { 'Sec-Fetch-Site': 'same-site', Origin: SITE },
    { 'Sec-Fetch-Dest': 'script', Origin: SITE },
    { 'Sec-Fetch-Dest': 'document', Referer: SITE },
  ])
    assert.equal((await request(VIEW, headers)).status, 403, JSON.stringify(headers));
  for (const Range of ['bytes=1-2,4-8', 'bytes=9-4', 'bytes=-', 'bytes=-0', 'items=1-2', 'bytes=9007199254740992-'])
    assert.equal((await request(VIDEO, { Origin: SITE, Range })).status, 416, Range);
  // Next supplies the method-not-allowed response. Do not invoke GET as a fake POST.
  assert.equal(route.POST, undefined);
  assert.equal(calls.length, 0);
  assert.equal(debits.length, 0);
});

test('video single ranges preserve seek, suffix, clamping, 416 size and validators', async () => {
  const { request, calls } = fixture(({ headers }) =>
    headers.get('Range') === 'bytes=99-'
      ? new Response('error', { status: 416, headers: { 'Content-Range': 'bytes */8', 'Accept-Ranges': 'bytes' } })
      : new Response(new Uint8Array([6, 7]), {
          status: 206,
          headers: {
            'Content-Range': 'bytes 6-7/8',
            'Accept-Ranges': 'bytes',
            'Content-Length': '2',
            'Content-Type': 'video/webm',
            ETag: '"v1"',
          },
        }),
  );
  for (const Range of ['bytes=6-7', 'bytes=6-', 'bytes=-2', 'bytes=6-999']) {
    const response = await request(VIDEO, {
      'Sec-Fetch-Dest': 'video',
      'Sec-Fetch-Site': 'same-origin',
      Range,
      'If-Range': '"v1"',
    });
    assert.equal(response.status, 206, Range);
    assert.equal(calls.at(-1).headers.get('Range'), Range);
    assert.equal(calls.at(-1).headers.get('If-Range'), '"v1"');
    assert.equal(response.headers.get('Content-Range'), 'bytes 6-7/8');
    assert.equal(response.headers.get('Content-Length'), '2');
    assert.equal(response.headers.get('Accept-Ranges'), 'bytes');
    assert.equal(response.headers.get('ETag'), '"v1"');
    sandbox(response);
    assert.deepEqual([...new Uint8Array(await response.arrayBuffer())], [6, 7]);
  }
  const error = await request(VIDEO, { Origin: SITE, Range: 'bytes=99-' });
  assert.equal(error.status, 416);
  assert.equal(error.body, null);
  assert.equal(error.headers.get('Content-Range'), 'bytes */8');
  assert.equal(error.headers.has('Content-Length'), false);
  sandbox(error);
});

test('redirects, upstream errors, active or mismatched content and inconsistent ranges are discarded, never replayed', async () => {
  let reply;
  let cancelled = 0;
  const { request, calls } = fixture(() => reply);
  const interval = { 'Content-Range': 'bytes 6-7/8' };
  const range = { Range: 'bytes=-2' };
  const cases = [
    [302],
    [204],
    [304],
    [200, { 'Content-Type': 'text/html' }],
    [200, { 'Content-Type': 'application/octet-stream' }],
    [200, { 'Content-Type': 'image/svg+xml' }],
    [200, { 'Content-Type': 'video/mp4' }],
    [200, { 'Content-Encoding': 'gzip' }],
    [200, { 'Content-Length': '0' }],
    [200, { 'Content-Length': '-1' }],
    [200, interval],
    [200, {}, range],
    [206, interval],
    [206, {}, range],
    [206, { ...interval, 'Content-Length': '3' }, range],
    [206, { 'Content-Range': 'bytes 5-7/8' }, range],
    [206, { 'Content-Range': 'bytes 6-7/*' }, range],
    [206, { 'Content-Range': 'bytes 6-8/8' }, range],
    [206, interval, { Range: 'bytes=1-3' }],
    [416, { 'Content-Range': 'bytes */8' }, range],
    [403, { 'Content-Type': 'text/html' }, {}, 403],
    [503, {}, {}, 503],
  ];
  for (const [status, extra, options, expected = 502] of cases) {
    const body =
      status === 204 || status === 304
        ? null
        : new ReadableStream({
            cancel() {
              cancelled++;
            },
          });
    reply = new Response(body, { status, headers: { ...MEDIA, ...extra, Location: SITE, 'Set-Cookie': 'secret' } });
    const response = await request(VIEW, { Origin: SITE, ...options });
    assert.equal(response.status, expected, JSON.stringify([status, extra, options]));
    assert.equal(response.body, null);
    sandbox(response);
  }
  assert.equal(cancelled, cases.length - 2);
  assert.equal(calls.length, cases.length);
});

test('a speed-test-sized native fetch is debited incrementally in both directions without a whole-file hold', async (t) => {
  const size = 5_375_507;
  const bytes = new Uint8Array(size).fill(42);
  // Exercise the actual Node fetch body implementation without opening a socket.
  const url = URL.createObjectURL(new Blob([bytes], { type: 'image/png' }));
  t.after(() => URL.revokeObjectURL(url));
  const { request, debits } = fixture(() => fetch(url));
  const response = await request();
  assert.equal(debits.length, 1);
  assert.ok(debits[0] < 256 * 1024);
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), bytes);
  assert.ok(debits.every((n) => n > 0 && n <= 512 * 1024));
  assert.equal(
    debits.reduce((a, b) => a + b),
    32 * 1024 + 2 * size,
  );
});

test('quota exhaustion, unavailable ledger, cancellation or a rollover before dispatch never contact the CDN', async () => {
  const denied = fixture(undefined, () => false);
  for (const method of ['GET', 'HEAD']) {
    const response = await denied.request(VIEW, undefined, method);
    assert.equal(response.status, 429);
    assert.equal(response.headers.get('X-Media-Quota'), 'exhausted');
    sandbox(response);
  }
  assert.equal(denied.calls.length, 0);
  const unavailable = fixture(undefined, () => {
    throw new Error('private ledger path');
  });
  const failure = await unavailable.request();
  assert.equal(failure.status, 503);
  assert.equal(failure.body, null);
  assert.equal(unavailable.calls.length, 0);
  const pause = deferred();
  const blocked = fixture(undefined, () => pause.promise);
  const abort = new AbortController();
  const pending = blocked.request(VIEW, undefined, 'GET', abort.signal);
  abort.abort();
  pause.resolve(true);
  assert.equal((await pending).status, 499);
  assert.equal(blocked.calls.length, 0);
  const rollover = fixture(undefined, undefined, {}, () => Date.now() - 1);
  assert.equal((await rollover.request()).status, 503);
  assert.equal(rollover.calls.length, 0);
});

test('an in-flight read cannot use an old grant after the Shanghai month changes', async () => {
  const boundary = Date.parse('2026-12-31T16:00:00.000Z');
  let now = boundary - 10_000;
  class Clock extends Date {
    static now() {
      return now;
    }
  }
  const body = new ReadableStream(
    {
      pull(controller) {
        now = boundary;
        controller.enqueue(new Uint8Array([1]));
      },
    },
    { highWaterMark: 0 },
  );
  const { request, calls, debits } = fixture(
    () => new Response(body, { headers: MEDIA }),
    undefined,
    { Date: Clock },
    () => boundary,
  );
  const reader = (await request()).body.getReader();
  await assert.rejects(reader.read(), /interrupted/);
  assert.equal(calls[0].signal.aborted, true);
  assert.equal(debits.length, 1);
});

// A default (non-BYOB) wrapper is demand-driven, like a framework wrapping fetch.
function endlessStream(reserve) {
  let pulls = 0;
  let cancelled = 0;
  const body = new ReadableStream(
    {
      pull(controller) {
        pulls++;
        controller.enqueue(new Uint8Array(64 * 1024));
      },
      cancel() {
        cancelled++;
      },
    },
    { highWaterMark: 0 },
  );
  const relay = fixture(() => new Response(body, { headers: { ...MEDIA, 'Content-Length': '100000000' } }), reserve);
  return { ...relay, pulls: () => pulls, cancelled: () => cancelled };
}

test('an already closed lengthless upstream consumes no extra grant just to detect EOF', async () => {
  for (const size of [1024, 64 * 1024]) {
    const { request, debits } = fixture(
      () =>
        new Response(
          new ReadableStream({
            start(c) {
              c.enqueue(new Uint8Array(size));
              c.close();
            },
          }),
          { headers: MEDIA },
        ),
      (_, i) => i === 1,
    );
    const response = await request();
    assert.equal((await response.arrayBuffer()).byteLength, size);
    assert.equal(debits.length, 1);
  }
});

test('a downstream close cancels a large wrapped stream without prefetching or debiting the entire file', async () => {
  const stream = endlessStream();
  const response = await stream.request();
  assert.equal(stream.pulls(), 0);
  const reader = response.body.getReader();
  assert.equal((await reader.read()).value.byteLength, 64 * 1024);
  await reader.cancel();
  assert.equal(stream.pulls(), 1);
  assert.equal(stream.cancelled(), 1);
  assert.equal(stream.calls[0].signal.aborted, true);
  assert.equal(stream.debits.length, 1);
});

test('an over-budget or failed grant stops before the next read and errors rather than completing a partial download', async () => {
  for (const result of [false, new Error('ledger error')]) {
    const stream = endlessStream((bytes, count) => {
      if (count === 1) return true;
      if (result instanceof Error) throw result;
      return result;
    });
    const reader = (await stream.request()).body.getReader();
    assert.equal((await reader.read()).done, false);
    await assert.rejects(reader.read(), /interrupted/);
    assert.equal(stream.pulls(), 1);
    assert.equal(stream.cancelled(), 1);
    assert.equal(stream.debits.length, 2);
  }
});

test('a client abort during reservation cancels upstream even before the grant returns', async () => {
  const pause = deferred();
  const stream = endlessStream((bytes, count) => count === 1 || pause.promise);
  const abort = new AbortController();
  const response = await stream.request(VIEW, undefined, 'GET', abort.signal);
  const reader = response.body.getReader();
  await reader.read();
  const pending = reader.read();
  await flush();
  assert.equal(stream.debits.length, 2);
  abort.abort();
  await assert.rejects(pending, /interrupted/);
  pause.resolve(true);
  await flush();
  assert.equal(stream.pulls(), 1);
  assert.equal(stream.cancelled(), 1);
});

test('incomplete and oversized bodies break the stream; network errors and timeouts do not leak details', async () => {
  const challenge = fixture(() => new Response('  <!doctype html><html>challenge', { headers: MEDIA }));
  await assert.rejects((await challenge.request()).arrayBuffer(), /interrupted/);
  for (const size of [1, 3]) {
    const relay = fixture(() => new Response(new Uint8Array(size), { headers: { ...MEDIA, 'Content-Length': '2' } }));
    await assert.rejects((await relay.request()).arrayBuffer(), /interrupted/);
  }
  const failed = fixture(() => {
    throw new Error('private address');
  });
  const error = await failed.request();
  assert.equal(error.status, 502);
  assert.equal(error.body, null);
  assert.equal(failed.calls.length, 1);
  let timeout;
  const stalled = fixture(
    ({ signal }) =>
      new Promise((_, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason));
      }),
    undefined,
    {
      setTimeout(fn) {
        timeout = fn;
      },
    },
  );
  const pending = stalled.request();
  await flush();
  timeout();
  const expired = await pending;
  assert.equal(expired.status, 504);
  sandbox(expired);
});

test('per-address throttling answers before the quota check and is distinct from monthly exhaustion', async () => {
  const { request, calls, debits } = fixture(() => new Response(null, { headers: MEDIA }));
  const ask = (ip) => request(VIEW, { Origin: SITE, 'X-Real-IP': ip }, 'HEAD');
  for (let i = 0; i < 300; i++) assert.equal((await ask('192.0.2.1')).status, 200);
  const limited = await ask('192.0.2.1');
  assert.equal(limited.status, 429);
  assert.ok(Number(limited.headers.get('Retry-After')) > 0);
  assert.equal(limited.headers.has('X-Media-Quota'), false);
  sandbox(limited);
  assert.equal(calls.length, 300);
  assert.equal(debits.length, 300);
  assert.equal((await ask('192.0.2.2')).status, 200);
});
