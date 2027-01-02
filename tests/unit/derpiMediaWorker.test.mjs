import assert from 'node:assert/strict';
import { test } from 'node:test';
import worker from '../../workers/derpi-media.mjs';

const EDGE = 'https://derpicdn.muyni.dpdns.org';
const SITE = 'https://picpony.top';
const STEM = '/img/2026/1/1/3940885';
const PNG = `${STEM}/medium.png`;
const VIDEO = `${STEM}/medium.webm`;
const MODIFIED = 'Wed, 01 Jan 2025 00:00:00 GMT';

function request(path, headers = { Origin: SITE }, method = 'GET', cf) {
  const incoming = new Request(EDGE + path, { method, headers });
  if (cf) incoming.cf = cf;
  return worker.fetch(incoming);
}

// Test the deployable module as-is. No live traffic or Cloudflare bindings.
function stub(t, reply) {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const outgoing = new Request(url, options);
    calls.push(outgoing);
    return reply?.(outgoing);
  });
  return calls;
}

function sandbox(response) {
  assert.equal(response.headers.get('X-Content-Type-Options'), 'nosniff');
  assert.equal(response.headers.get('Content-Security-Policy'), "sandbox; default-src 'none'; frame-ancestors 'none'");
  assert.equal(response.headers.get('Access-Control-Allow-Credentials'), null);
  assert.equal(response.headers.get('Set-Cookie'), null);
}

function connection(response, protocol = null, family = null, colo = null) {
  const exposed = response.headers.get('Access-Control-Expose-Headers')?.split(/,\s*/) ?? [];
  const expected = { 'X-Media-Protocol': protocol, 'X-Media-Family': family, 'X-Media-Colo': colo };
  for (const [name, value] of Object.entries(expected)) {
    assert.equal(response.headers.get(name), value, name);
    assert.equal(exposed.includes(name), value !== null, name);
  }
}

test('only public Philomena renditions, GIF posters, MP4 twins and view URLs reach the fixed CDN', async (t) => {
  const cases = [
    [`${STEM}/thumb_tiny.gif`, 'image/gif'],
    [`${STEM}/thumb_small.webm`, 'video/webm'],
    ['/img/2017/12/27/1617129/thumb.png', 'image/png'],
    [`${STEM}/small.jpg`, 'image/jpeg'],
    [`${STEM}/medium.jpeg`, 'image/jpeg'],
    [`${STEM}/large.webp`, 'image/webp'],
    [`${STEM}/tall.avif`, 'image/avif'],
    [`${STEM}/full.apng`, 'image/png'],
    ['/img/view/2019/3/1/1974132.png', 'image/apng'],
    ['/img/view/2013/2/3/232093__safe_artist-colon-x.gif', 'image/gif'],
    ['/img/view/2024/02/29/3940885__safe_solo+pony.mp4?retry=1700000000000', 'video/mp4'],
  ];
  const calls = stub(t, () => new Response(null, { headers: { 'Content-Type': cases[calls.length - 1][1] } }));
  for (const [path, type] of cases) {
    const response = await request(path);
    assert.equal(response.status, 200, path);
    assert.equal(response.headers.get('Content-Type'), type);
    const outgoing = calls.at(-1);
    assert.equal(outgoing.url, `https://derpicdn.net${path}`);
    assert.equal(outgoing.method, 'GET');
  }
  assert.equal(calls.length, cases.length);
});

test('rejects other hosts, non-public files, unsafe paths, open targets and non-retry parameters before fetch', async (t) => {
  const calls = stub(t);
  for (const path of [
    '/',
    '/sample.png',
    '/api/v1/json/images/1',
    '//other.example/path.png',
    '/img/2026/1/1/3940885-hidden-key/medium.png',
    '/img/download/2026/1/1/3940885.png',
    '/img/view/2026/1/1/3940885__safe%2Fother.png',
    '/img/view/2026/1/1/3940885__safe%5cother.png',
    '/img/view/2026/1/1/3940885__safe.html.png',
    '/img/view/2026/2/29/1.png',
    '/img/1/medium.png',
    '/img/2026/1/1/0/full.png',
    '/img/2026/1/1/3940885/other.png',
    `${STEM}/full.svg`,
    `${STEM}/full.html`,
    `${STEM}/full.js`,
    `${STEM}/full.png/other.jpg`,
    `${PNG}?url=https://example.org`,
    `${PNG}?key=x`,
    `${PNG}?retry=1&url=x`,
    `${PNG}?retry=1&retry=2`,
    `${PNG}?retry=`,
    `${PNG}?retry=-1`,
    `${PNG}?retry=%31`,
    `${PNG}?retry=12345678901234567`,
  ]) {
    assert.equal((await request(path)).status, 404, path);
  }
  for (const host of ['https://muyni.dpdns.org', `${EDGE}.example`, `${EDGE}:8443`, EDGE.replace('https:', 'http:')]) {
    const response = await worker.fetch(new Request(host + PNG, { headers: { Origin: SITE } }));
    assert.equal(response.status, 404);
  }
  const post = await request(PNG, {}, 'POST');
  assert.equal(post.status, 405);
  assert.equal(post.headers.get('Allow'), 'GET, HEAD, OPTIONS');
  sandbox(post);
  assert.equal(calls.length, 0);
});

test('CORS downloads allow only PicPony and loopback; no-cors embeds may suppress Referer', async (t) => {
  const calls = stub(t, () => new Response(null, { headers: { 'Content-Type': 'image/png' } }));
  for (const origin of [
    SITE,
    'https://a-b.dev.picpony.top',
    'http://localhost:3100',
    'http://127.0.0.1:3100',
    'https://[::1]:3100',
  ]) {
    const response = await request(PNG, { Origin: origin, 'Sec-Fetch-Dest': 'empty' });
    assert.equal(response.status, 200);
    assert.equal(response.headers.has('Timing-Allow-Origin'), false);
    assert.equal(response.headers.get('Access-Control-Allow-Origin'), '*');
    assert.match(response.headers.get('Access-Control-Expose-Headers'), /Content-Range/);
    sandbox(response);
  }
  for (const headers of [
    { Referer: `${SITE}/pic/1` },
    { 'Sec-Fetch-Dest': 'image', 'Sec-Fetch-Mode': 'no-cors' },
    { 'Sec-Fetch-Dest': 'video', 'Sec-Fetch-Mode': 'no-cors' },
  ]) {
    const response = await request(PNG, headers);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('Access-Control-Allow-Origin'), '*');
  }
  assert.equal(calls.length, 8);
});

test('normal images, video, HEAD and OPTIONS do not process or expose connection metadata', async (t) => {
  const calls = stub(
    t,
    () =>
      new Response(null, {
        headers: { 'Content-Type': 'image/png', 'Timing-Allow-Origin': '*', 'Server-Timing': 'upstream' },
      }),
  );
  const cf = { httpProtocol: 'HTTP/2', colo: 'HKG' };
  const image = { 'Sec-Fetch-Dest': 'image', 'Sec-Fetch-Mode': 'no-cors' };
  for (const [headers, method] of [
    [{ ...image, Referer: 'https://dev.picpony.top/pic/1?private=1' }, 'GET'],
    [image, 'GET'],
    [{ Origin: SITE, 'Sec-Fetch-Dest': 'image' }, 'GET'],
    [{ Origin: SITE, 'Sec-Fetch-Dest': 'video' }, 'GET'],
    [{ Origin: SITE }, 'HEAD'],
    [{ Origin: SITE, 'Access-Control-Request-Method': 'GET' }, 'OPTIONS'],
  ]) {
    const response = await request(PNG, { ...headers, 'CF-Connecting-IP': '2001:db8::42' }, method, cf);
    assert.ok(response.ok);
    assert.equal(response.headers.has('Timing-Allow-Origin'), false);
    assert.equal(response.headers.has('Server-Timing'), false);
    connection(response);
  }
  assert.equal(calls.length, 5);
});

test('CORS GET exposes only coarse edge metadata and sends none of it upstream', async (t) => {
  const calls = stub(t, () => new Response(null, { headers: { 'Content-Type': 'image/png' } }));
  for (const [httpProtocol, protocol, ip, family] of [
    ['HTTP/2', 'h2', '192.0.2.1', 'IPv4'],
    ['HTTP/3', 'h3', '2001:db8::1', 'IPv6'],
    ['HTTP/1.1', 'http/1.1', '::ffff:192.0.2.1', 'IPv6'],
  ]) {
    const headers = {
      Origin: SITE,
      Referer: 'https://dev.picpony.top/',
      'CF-Connecting-IP': ip,
      'CF-Ray': 'private-id',
    };
    const response = await request(PNG, headers, 'GET', { httpProtocol, colo: 'HKG' });
    assert.equal(response.status, 200);
    assert.equal(response.headers.has('Timing-Allow-Origin'), false);
    assert.equal(response.headers.get('Access-Control-Allow-Origin'), '*');
    assert.equal(response.headers.get('Vary'), 'Accept-Encoding');
    assert.match(response.headers.get('Access-Control-Expose-Headers'), /Content-Range/);
    connection(response, protocol, family, 'HKG');
    assert.ok([...response.headers.values()].every((value) => !value.includes(ip) && !value.includes('private-id')));
    assert.deepEqual(Object.fromEntries(calls.at(-1).headers), { 'accept-encoding': 'identity' });
  }
  assert.equal(calls.length, 3);
});

test('missing or malformed fields stay absent independently, ignoring caller and upstream hints', async (t) => {
  const hints = { 'X-Media-Protocol': 'h3', 'X-Media-Family': 'IPv6', 'X-Media-Colo': 'NRT' };
  stub(t, () => new Response(null, { headers: { ...hints, 'Content-Type': 'image/png' } }));
  const headers = { ...hints, Origin: SITE, 'X-Forwarded-For': '192.0.2.1' };
  connection(await request(PNG, headers));
  connection(await request(PNG, headers, 'GET', { httpProtocol: 'HTTP/2', colo: 'hkg' }), 'h2');
  connection(await request(PNG, headers, 'GET', { httpProtocol: 'toString', colo: 'LAX' }), null, null, 'LAX');
  connection(await request(PNG, { ...headers, 'CF-Connecting-IP': '::1' }), null, 'IPv6');
  for (const ip of [
    '127.1',
    '256.0.0.1',
    '192.0.02.1',
    '192.0.2.1:80',
    ':::',
    '::1::2',
    '[::1]',
    '::1, ::2',
    'fe80::1%eth0',
  ]) {
    const cf = { httpProtocol: 'HTTP/3, HTTP/2', colo: 'HKG-private-id' };
    connection(await request(PNG, { ...headers, 'CF-Connecting-IP': ip }, 'GET', cf));
  }
});

test('a download can reuse the browser cache entry of the same <img> without exposing it to shared caches', async (t) => {
  const policies = ['public, max-age=86400, immutable, s-maxage=300', 'no-store', null];
  let policy;
  stub(t, () => {
    const headers = new Headers({ 'Content-Type': 'image/png' });
    if (policy) headers.set('Cache-Control', policy);
    return new Response(null, { headers });
  });
  for (policy of policies) {
    const img = await request(PNG, { Referer: SITE, 'Sec-Fetch-Dest': 'image', 'Sec-Fetch-Mode': 'no-cors' });
    const download = await request(PNG, { Origin: SITE, 'Sec-Fetch-Dest': 'empty', 'Sec-Fetch-Mode': 'cors' });
    assert.deepEqual([...img.headers], [...download.headers]);
    assert.equal(img.headers.get('Access-Control-Allow-Origin'), '*');
    assert.equal(img.headers.get('Vary'), 'Accept-Encoding');
    const actual = img.headers.get('Cache-Control');
    assert.match(actual, /^private, /);
    assert.doesNotMatch(actual, /public|s-maxage/);
    if (!policy) assert.match(actual, /max-age=3600/);
    else if (policy === 'no-store') assert.match(actual, /no-store/);
    else assert.match(actual, /max-age=86400, immutable/);
  }
});

test('an invalid Origin or Referer cannot fall back to anonymous mode', async (t) => {
  const calls = stub(t);
  const invalid = [
    'null',
    'https://evilpicpony.top',
    'https://picpony.top.example',
    'https://evil@picpony.top',
    'http://picpony.top',
    'https://picpony.top:444',
    'https://-a.picpony.top',
    'https://dev..picpony.top',
    'https://localhost.example',
    'https://picpony.top/path',
    'https://picpony.top, https://evil.example',
  ];
  for (const headers of [
    ...invalid.map((Origin) => ({ Origin, Referer: SITE, 'Sec-Fetch-Dest': 'image' })),
    { Origin: SITE, Referer: 'https://picpony.top@evil.test/' },
    { Referer: 'https://evil.test/', 'Sec-Fetch-Dest': 'image' },
    { Referer: SITE, 'Sec-Fetch-Dest': 'script' },
    { Referer: SITE, 'Sec-Fetch-Dest': 'document' },
    { 'Sec-Fetch-Dest': 'image', 'Sec-Fetch-Mode': 'cors' },
    { 'Sec-Fetch-Dest': 'document' },
    {},
  ]) {
    const response = await request(PNG, headers);
    assert.equal(response.status, 403, JSON.stringify(headers));
    assert.equal(response.headers.has('Access-Control-Allow-Origin'), false);
    assert.equal(response.headers.has('Timing-Allow-Origin'), false);
    connection(response);
    sandbox(response);
  }
  assert.equal(calls.length, 0);
});

test('preflights are local and grant no writes or credentials', async (t) => {
  const calls = stub(t);
  const preflight = (method, names) =>
    request(
      VIDEO,
      { Origin: SITE, 'Access-Control-Request-Method': method, 'Access-Control-Request-Headers': names },
      'OPTIONS',
    );
  for (const method of ['GET', 'HEAD']) {
    const response = await preflight(method, 'Range, IF-RANGE, if-none-match, If-Modified-Since');
    assert.equal(response.status, 204);
    assert.equal(response.body, null);
    assert.equal(response.headers.get('Access-Control-Allow-Origin'), SITE);
    assert.match(response.headers.get('Access-Control-Allow-Headers'), /if-range/);
    assert.equal(response.headers.get('Access-Control-Allow-Methods'), 'GET, HEAD, OPTIONS');
    sandbox(response);
  }
  assert.equal((await preflight('POST', 'range')).status, 403);
  assert.equal((await preflight('GET', 'range, Authorization')).status, 403);
  assert.equal((await request(PNG, { Referer: SITE, 'Access-Control-Request-Method': 'GET' }, 'OPTIONS')).status, 403);
  assert.equal(calls.length, 0);
});

test('streams the untouched body without reading, cloning, forwarding credentials or importing upstream policy', async (t) => {
  let pulls = 0;
  const bytes = new Uint8Array([0, 1, 255, 128]);
  const stream = new globalThis.ReadableStream(
    {
      pull(controller) {
        pulls++;
        controller.enqueue(bytes);
        controller.close();
      },
    },
    { highWaterMark: 0 },
  );
  const calls = stub(
    t,
    () =>
      new Response(stream, {
        headers: {
          'Content-Type': 'IMAGE/PNG; charset=binary',
          'Content-Length': '4',
          'Cache-Control': 'private, no-cache',
          'Set-Cookie': 'x=1',
          Location: 'https://example.org',
          'X-Upstream': 'private',
          'Access-Control-Allow-Origin': 'https://evil.example',
          'Access-Control-Allow-Credentials': 'true',
        },
      }),
  );
  const response = await request(PNG, {
    Origin: SITE,
    Referer: `${SITE}/pic/1`,
    Cookie: 'secret',
    Authorization: 'Bearer secret',
    'X-CSRF-Token': 'secret',
    'X-Forwarded-Host': 'evil.test',
    Accept: 'text/html',
  });
  assert.equal(response.status, 200);
  assert.equal(pulls, 0);
  assert.equal(response.body, stream);
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), bytes);
  assert.deepEqual(Object.fromEntries(calls[0].headers), { 'accept-encoding': 'identity' });
  // Check the actual Worker options, not Node's browser-style Request defaults.
  assert.equal(Object.hasOwn(globalThis.fetch.mock.calls[0].arguments[1], 'credentials'), false);
  assert.equal(calls[0].redirect, 'manual');
  assert.equal(response.headers.get('Content-Type'), 'image/png');
  assert.equal(response.headers.get('Content-Length'), '4');
  assert.equal(response.headers.get('Cache-Control'), 'private, no-cache, no-transform');
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), '*');
  assert.equal(response.headers.has('X-Upstream'), false);
  assert.equal(response.headers.has('Location'), false);
  sandbox(response);
});

test('a validated original range retains browser freshness without making it public', async (t) => {
  let policy;
  stub(
    t,
    () =>
      new Response(new Uint8Array(2), {
        status: 206,
        headers: { 'Content-Type': 'image/png', 'Content-Range': 'bytes 0-1/4', 'Cache-Control': policy, Age: '11' },
      }),
  );
  for (policy of ['public, max-age=900', 'no-store', 'no-cache']) {
    const res = await request(`${STEM}/full.png`, { Origin: SITE, Range: 'bytes=0-1' });
    assert.equal(res.status, 206);
    assert.equal(res.headers.get('Cache-Control'), `private, ${policy.replace('public, ', '')}, no-transform`);
    assert.equal(res.headers.get('Age'), '11');
    assert.equal(res.headers.has('Vary'), false);
    assert.match(res.headers.get('Access-Control-Expose-Headers'), /Age/);
  }
});

test('uncompressed originals share the native image across Range encoding headers', async (t) => {
  stub(
    t,
    () => new Response(null, { headers: { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=600' } }),
  );
  const image = await request(`${STEM}/full.png`, { Referer: SITE, 'Sec-Fetch-Dest': 'image' });
  assert.equal(image.headers.has('Vary'), false);
  assert.equal(image.headers.get('Cache-Control'), 'private, max-age=600, no-transform');
});

test('partial responses must match the requested byte interval and its size', async (t) => {
  let upstream;
  const calls = stub(t, () => upstream);
  for (const [contentRange, length] of [
    ['bytes 4-5/8', '2'],
    ['bytes 6-7/8', '3'],
    ['bytes 6-7/7', '2'],
    ['bytes 6-7/*', '2'],
  ]) {
    upstream = new Response(new Uint8Array([1, 2]), {
      status: 206,
      headers: { 'Content-Range': contentRange, 'Content-Length': length, 'Content-Type': 'video/webm' },
    });
    const result = await request(VIDEO, { Origin: SITE, Range: 'bytes=6-7' });
    assert.equal(result.status, 502, contentRange);
    assert.equal(result.body, null);
  }
  assert.equal(calls.length, 4);
});

test('video seeking preserves single byte ranges, If-Range, metadata and 206/416 without caching partial data', async (t) => {
  const calls = stub(t, (req) =>
    req.headers.get('Range') === 'bytes=99-'
      ? new Response('error', { status: 416, headers: { 'Content-Range': 'bytes */8', 'Content-Length': '5' } })
      : new Response(new Uint8Array([6, 7]), {
          status: 206,
          headers: {
            'Content-Range': 'bytes 6-7/8',
            'Accept-Ranges': 'bytes',
            'Content-Length': '2',
            'Content-Type': 'video/webm',
            ETag: '"v1"',
            'Cache-Control': 'public, max-age=3600',
          },
        }),
  );
  for (const Range of ['bytes=6-7', 'bytes=6-', 'bytes=-2']) {
    const response = await request(VIDEO, { Origin: SITE, Range, 'If-Range': '"v1"' }, 'GET', {
      httpProtocol: 'HTTP/3',
      colo: 'AMS',
    });
    assert.equal(response.status, 206);
    connection(response);
    assert.equal(calls.at(-1).headers.get('Range'), Range);
    assert.equal(calls.at(-1).headers.get('If-Range'), '"v1"');
    assert.equal(response.headers.get('Content-Range'), 'bytes 6-7/8');
    assert.equal(response.headers.get('Accept-Ranges'), 'bytes');
    assert.equal(response.headers.get('Content-Length'), '2');
    assert.equal(response.headers.get('ETag'), '"v1"');
    assert.match(response.headers.get('Cache-Control'), /no-store/);
    assert.deepEqual([...new Uint8Array(await response.arrayBuffer())], [6, 7]);
  }
  const error = await request(VIDEO, { Origin: SITE, Range: 'bytes=99-' });
  assert.equal(error.status, 416);
  assert.equal(error.headers.get('Content-Range'), 'bytes */8');
  assert.equal(error.headers.has('Content-Length'), false);
  assert.equal(error.body, null);
  for (const Range of ['bytes=0-1,3-4', 'bytes=-', 'other=1-2', 'bytes=-0', 'bytes=9-4', 'bytes=9007199254740992-']) {
    assert.equal((await request(VIDEO, { Origin: SITE, Range })).status, 416);
  }
  assert.equal(calls.length, 4);
});

test('HEAD and conditional GET forward validators, preserve caching and never return a body', async (t) => {
  const metadata = { ETag: '"v1"', 'Last-Modified': MODIFIED, 'Cache-Control': 'public, max-age=7200', Age: '12' };
  const calls = stub(t, (req) =>
    req.method === 'HEAD'
      ? new Response(null, { headers: { ...metadata, 'Content-Type': 'image/png', 'Content-Length': '42' } })
      : new Response(null, { status: 304, headers: metadata }),
  );
  const head = await request(PNG, { Origin: SITE, 'If-Match': '"v1"', 'If-Unmodified-Since': MODIFIED }, 'HEAD');
  assert.equal(head.status, 200);
  assert.equal(head.body, null);
  assert.equal(head.headers.get('Content-Length'), '42');
  assert.equal(calls[0].headers.get('If-Match'), '"v1"');
  assert.equal(calls[0].headers.get('If-Unmodified-Since'), MODIFIED);
  const fresh = await request(PNG, { Origin: SITE, 'If-None-Match': '"v1"', 'If-Modified-Since': MODIFIED });
  assert.equal(fresh.status, 304);
  assert.equal(fresh.body, null);
  assert.equal(calls[1].headers.get('If-None-Match'), '"v1"');
  assert.equal(calls[1].headers.get('If-Modified-Since'), MODIFIED);
  assert.equal(fresh.headers.get('ETag'), '"v1"');
  assert.equal(fresh.headers.get('Last-Modified'), MODIFIED);
  assert.match(fresh.headers.get('Cache-Control'), /max-age=7200/);
  assert.equal(fresh.headers.get('Age'), '12');
  assert.equal(fresh.headers.get('Access-Control-Allow-Origin'), '*');
  assert.equal(fresh.headers.get('Vary'), 'Accept-Encoding');
});

test('rejects redirects, unexpected types and invalid partials; strips error bodies and never retries', async (t) => {
  const cases = [
    [302, 'image/png', 502],
    [200, 'text/html', 502],
    [200, 'image/svg+xml', 502],
    [200, 'application/octet-stream', 502],
    [200, 'video/webm', 502],
    [206, 'image/png', 502],
    [403, 'text/html', 403],
    [404, 'text/html', 404],
    [429, 'text/plain', 429],
    [503, 'text/html', 503],
  ];
  let cancelled = 0;
  const calls = stub(t, () => {
    const [status, type] = cases[calls.length - 1];
    const body = new globalThis.ReadableStream({
      cancel() {
        cancelled++;
      },
    });
    return new Response(body, {
      status,
      headers: { 'Content-Type': type, Location: SITE, 'Set-Cookie': 'x=1', 'Retry-After': '10' },
    });
  });
  for (const [status, , expected] of cases) {
    const response = await request(PNG);
    assert.equal(response.status, expected);
    assert.equal(response.body, null);
    assert.equal(response.headers.has('Location'), false);
    assert.match(response.headers.get('Cache-Control'), /no-store/);
    if (status === 429) assert.equal(response.headers.get('Retry-After'), '10');
    sandbox(response);
  }
  assert.equal(cancelled, cases.length);
  assert.equal(calls.length, cases.length);
});

test('a network failure ends after the one anonymous request', async (t) => {
  const calls = stub(t, () => {
    throw new Error('offline');
  });
  const response = await request(PNG);
  assert.equal(response.status, 502);
  assert.equal(response.body, null);
  assert.equal(calls.length, 1);
  sandbox(response);
});
