/**
 * Review part 1 regressions for the server hops (P1-F1, P1-F2):
 *
 * - `app/api/v1/[...path]/route.ts` bounds a request **body** by its pace, not by the 30s answer budget —
 *   a 50MB upload on a slow line used to be cut off and reported as an outage;
 * - `next.config.ts` keeps its security headers off exactly the handlers that set a stricter policy
 *   of their own, matched as whole path segments.
 *
 * The route is run in a VM with its timers and `AbortSignal.timeout` recorded, so nothing here
 * waits for a real timeout.
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import vm from 'node:vm';
import { flush, readRepoFile } from '../helpers/env.mjs';
import { loadTsModule } from '../helpers/vmLoader.mjs';

const require = createRequire(import.meta.url);

/* The shared header/response helpers the routes import (review P1-F12) — pure, so real modules load directly. */
const proxyHeaders = loadTsModule('lib/proxyHeaders.ts', { jsx: false });
const routeResponse = loadTsModule('lib/routeResponse.server.ts', { jsx: false });
const uploadLimits = loadTsModule('lib/uploadLimits.ts', { jsx: false });
const constants = loadTsModule('lib/constants.ts', { jsx: false });
const rateLimit = loadTsModule('lib/rateLimit.server.ts', {
  jsx: false,
  overrides: {
    '@/lib/proxyHeaders': proxyHeaders,
    '@/lib/routeResponse.server': routeResponse,
  },
});

function assertSandboxHeaders(response, label) {
  for (const [key, expected] of Object.entries(routeResponse.SANDBOX_HEADERS)) {
    assert.equal(response.headers.get(key), expected, `${label}: ${key}`);
  }
}

function makeTimerHarness() {
  const timers = [];
  const budgets = [];
  const FakeAbortSignal = {
    any: (signals) => AbortSignal.any(signals),
    timeout: (ms) => {
      budgets.push(ms);
      return new AbortController().signal;
    },
  };
  const globals = {
    AbortSignal: FakeAbortSignal,
    setTimeout: (fn, ms) => {
      const timer = {
        fn,
        ms,
        cleared: false,
        refreshes: 0,
        refresh() {
          this.refreshes++;
        },
        unref() {
          return this;
        },
      };
      timers.push(timer);
      return timer;
    },
    clearTimeout: (timer) => {
      if (timer) timer.cleared = true;
    },
  };
  const live = () => timers.filter((timer) => !timer.cleared);
  return { timers, budgets, globals, live };
}

function loadProxy(fetchImpl) {
  const harness = makeTimerHarness();
  const exports = loadTsModule('app/api/v1/[...path]/route.ts', {
    jsx: false,
    overrides: {
      'next/cache': { revalidateTag: () => {} },
      '@/lib/blockFilters.server': {
        BLOCK_FILTERS_CACHE_TAG: 'a',
        PUBLIC_BLACKLIST_CACHE_TAG: 'b',
        clearBlockFiltersMemo: () => {},
        clearPublicBlacklistMemo: () => {},
      },
      '@/lib/constants': { COOKIE_KEYS: {}, SITE_STATUS_CACHE_TAG: 'c' },
      '@/lib/upstream.server': { upstreamOrigin: () => 'https://picpony.top' },
      '@/lib/proxyHeaders': proxyHeaders,
      '@/lib/routeResponse.server': routeResponse,
    },
    globals: {
      ...harness.globals,
      fetch: fetchImpl,
    },
  });
  return { exports, timers: harness.timers, live: harness.live, budgets: harness.budgets };
}

function loadUploadSubmit(fetchImpl) {
  const harness = makeTimerHarness();
  const exports = loadTsModule('app/api/upload/submit/route.ts', {
    jsx: false,
    overrides: {
      '@/lib/constants': constants,
      '@/lib/proxyHeaders': proxyHeaders,
      '@/lib/rateLimit.server': rateLimit,
      '@/lib/routeResponse.server': routeResponse,
      '@/lib/uploadLimits': uploadLimits,
    },
    globals: {
      ...harness.globals,
      fetch: fetchImpl,
    },
  });
  return { exports, timers: harness.timers, live: harness.live, budgets: harness.budgets };
}

function loadSearchProxy(fetchImpl) {
  const harness = makeTimerHarness();
  const exports = loadTsModule('app/api/search/[...path]/route.ts', {
    jsx: false,
    overrides: {
      '@/lib/proxyHeaders': proxyHeaders,
      '@/lib/rateLimit.server': rateLimit,
      '@/lib/routeResponse.server': routeResponse,
      '@/lib/upstream.server': { upstreamOrigin: () => 'https://api.picpony.top' },
    },
    globals: {
      ...harness.globals,
      fetch: fetchImpl,
    },
  });
  return { exports, timers: harness.timers, live: harness.live, budgets: harness.budgets };
}

function request(url, init) {
  const value = new Request(url, init);
  Object.defineProperty(value, 'nextUrl', { value: new URL(url) });
  return value;
}
const context = (...path) => ({ params: Promise.resolve({ path }) });

test('P1-F1: a bodyless request keeps the 30s budget', async () => {
  const proxy = loadProxy(async () => Response.json({ user: { id: 1 } }));
  await proxy.exports.GET(request('https://app.invalid/api/v1/me'), context('me'));
  assert.deepEqual(proxy.budgets, [30_000]);
  assert.equal(proxy.timers.length, 0);
});

test('the private publish JSON has time for the origin to fetch the staged work', async () => {
  const proxy = loadProxy(async () => Response.json({ image: { id: 2 } }));
  const response = await proxy.exports.POST(
    request('https://app.invalid/api/v1/me/derpi/images', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ expected_credential_revision: 2 }),
    }),
    context('me', 'derpi', 'images'),
  );
  assert.equal(response.status, 200);
  assert.deepEqual(proxy.budgets, [105_000]);
});

test('only the saved translation test POST gets the longer Lens budget', async () => {
  const proxy = loadProxy(async () => Response.json({ ok: true }));
  for (const path of ['test', 'health']) {
    const url = 'https://app.invalid/api/v1/admin/translation/' + path;
    await proxy.exports.POST(
      request(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }),
      context('admin', 'translation', path),
    );
  }
  assert.deepEqual(proxy.budgets, [75_000, 30_000]);
});

test('only POST /translations gets the 40s text translation budget', async () => {
  const proxy = loadProxy(async () => Response.json({}));
  for (const [method, path] of [
    ['POST', 'translations'],
    ['GET', 'translations'],
    ['POST', 'translation/requests'],
  ]) {
    const body = method === 'POST' ? '{}' : undefined;
    await proxy.exports[method](
      request('https://app.invalid/api/v1/' + path, { method, body, headers: { 'content-type': 'application/json' } }),
      context(...path.split('/')),
    );
  }
  assert.deepEqual(proxy.budgets, [40_000, 30_000, 30_000]);
});

function getExport(proxy, path = 'translated', signal) {
  return proxy.exports.GET(
    request('https://app.invalid/api/v1/editor/dictionary/exports/' + path, { signal }),
    context('editor', 'dictionary', 'exports', ...path.split('/')),
  );
}

test('only export downloads replace the 30s handshake with an idle timer refreshed by bytes', async () => {
  for (const path of ['translated', 'job-1/download']) {
    let source;
    const body = new ReadableStream({
      start(controller) {
        source = controller;
      },
    });
    const proxy = loadProxy(async () => {
      assert.deepEqual(
        proxy.live().map((timer) => timer.ms),
        [30_000],
      );
      return new Response(body, { headers: { 'content-type': 'application/x-ndjson' } });
    });
    const response = await getExport(proxy, path);
    assert.deepEqual(proxy.budgets, [], 'no total deadline for the file');
    assert.deepEqual(
      proxy.live().map((timer) => timer.ms),
      [60_000],
    );
    const [idle] = proxy.live();
    const reading = response.text();
    for (const chunk of ['one\n', 'two\n']) {
      source.enqueue(new TextEncoder().encode(chunk));
      await flush();
    }
    assert.equal(idle.refreshes, 2);
    source.close();
    assert.equal(await reading, 'one\ntwo\n');
    assert.equal(proxy.live().length, 0);
    assert.equal(body.locked, false);
  }
  const ordinary = loadProxy(async () => Response.json({}));
  await getExport(ordinary, 'job-1');
  await getExport(ordinary, 'job-1/download/extra');
  assert.deepEqual(ordinary.budgets, [30_000, 30_000]);
});

test('a stalled export handshake returns 502 and releases the timer; SSE keeps no body timer', async () => {
  const proxy = loadProxy(
    (_url, { signal }) =>
      new Promise((_, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      }),
  );
  const pending = getExport(proxy);
  await flush();
  proxy.live()[0].fn();
  assert.equal((await pending).status, 502);
  assert.equal(proxy.live().length, 0);

  const sse = loadProxy(async () => {
    assert.deepEqual(
      sse.live().map((timer) => timer.ms),
      [30_000],
    );
    return new Response('data: done\n\n', { headers: { 'content-type': 'text/event-stream' } });
  });
  const response = await sse.exports.GET(
    request('https://app.invalid/api/v1/events', { headers: { accept: 'text/event-stream' } }),
    context('events'),
  );
  assert.deepEqual(sse.budgets, []);
  assert.equal(sse.live().length, 0);
  assert.equal(await response.text(), 'data: done\n\n');
});

test('export stalls, disconnects and read errors never complete a partial file or leak timers', async () => {
  for (const reason of ['stall', 'disconnect', 'cancel', 'error']) {
    let source, cancelled, signal;
    const body = new ReadableStream({
      start(controller) {
        source = controller;
        source.enqueue(Uint8Array.of(1));
      },
      cancel(error) {
        cancelled = error;
      },
    });
    const proxy = loadProxy(async (_url, init) => {
      signal = init.signal;
      return new Response(body);
    });
    const client = new AbortController();
    const response = await getExport(proxy, 'translated', client.signal);
    const reader = response.body.getReader();
    assert.deepEqual((await reader.read()).value, Uint8Array.of(1));
    if (reason === 'error') {
      source.error(new Error('upstream read failed'));
      await flush();
      assert.equal(proxy.live().length, 0, 'an upstream error releases the timer before the next pull');
      await assert.rejects(reader.read(), /upstream read failed/);
    } else if (reason === 'cancel') {
      const pending = reader.read();
      await reader.cancel();
      assert.equal((await pending).done, true);
    } else {
      const pending = reader.read();
      if (reason === 'stall') proxy.live()[0].fn();
      else client.abort();
      await assert.rejects(pending, { name: reason === 'stall' ? 'TimeoutError' : 'AbortError' });
    }
    assert.equal(signal.aborted, true);
    if (reason !== 'error') assert.equal(cancelled, signal.reason);
    assert.equal(proxy.live().length, 0);
    assert.equal(body.locked, false);
  }
});

test('P1-F1: a body is bounded by its pace, then the answer by 30s, never by one 30s total', async () => {
  let push;
  const body = new ReadableStream({
    start(controller) {
      push = controller;
    },
  });
  let sent = 0;
  let signal;
  let answer;
  const proxy = loadProxy(async (_url, init) => {
    signal = init.signal;
    const reader = init.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      sent += value.byteLength;
    }
    return new Promise((resolve) => {
      answer = resolve;
    });
  });
  const pending = proxy.exports.POST(
    request('https://app.invalid/api/v1/me/uploads/works', {
      method: 'POST',
      body,
      duplex: 'half',
    }),
    context('me', 'uploads', 'works'),
  );
  await flush();
  assert.deepEqual(proxy.budgets, [15 * 60_000], 'only the overall cap is a fixed budget');
  assert.deepEqual(
    proxy.live().map((timer) => timer.ms),
    [30_000],
    'an idle timer, armed before the first byte',
  );
  for (let i = 0; i < 5; i += 1) {
    push.enqueue(new Uint8Array(1024));
    await flush();
  }
  assert.equal(sent, 5 * 1024, 'the body streams through unchanged');
  assert.equal(proxy.live().length, 1, 'each chunk re-arms the one idle timer');
  push.close();
  await flush();
  await flush();
  assert.deepEqual(
    proxy.live().map((timer) => timer.ms),
    [30_000],
    'the answer gets its own 30s once the body is sent',
  );
  answer(Response.json({ url: 'https://picpony.top/tmp/x.png' }));
  const response = await pending;
  assert.equal(response.status, 200);
  assert.equal(proxy.live().length, 0, 'no timer outlives the answer');
  assert.equal(signal.aborted, false);
});

test('auto-tagging grants time for vision inference only after the image finishes streaming', async () => {
  const proxy = loadProxy(async (_url, init) => {
    await new Response(init.body).arrayBuffer();
    assert.deepEqual(
      proxy.live().map((timer) => timer.ms),
      [80_000],
    );
    return Response.json({ tags: [] });
  });
  const body = new FormData();
  body.set('file', new Blob(['image']), 'work.png');
  const result = await proxy.exports.POST(
    request('https://app.invalid/api/v1/me/auto-tags', { method: 'POST', body }),
    context('me', 'auto-tags'),
  );
  assert.equal(result.status, 200);
  assert.equal(proxy.timers[0].ms, 30_000);
  assert.equal(proxy.live().length, 0);
});

test('P1-F1 / P4-O2: a stalled body aborts the upstream call and answers 408, not an outage', async () => {
  const body = new ReadableStream({ start() {} });
  const proxy = loadProxy(
    (_url, init) =>
      new Promise((_, reject) => {
        init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true });
      }),
  );
  const pending = proxy.exports.POST(
    request('https://app.invalid/api/v1/me/uploads/works', {
      method: 'POST',
      body,
      duplex: 'half',
    }),
    context('me', 'uploads', 'works'),
  );
  await flush();
  const [idle] = proxy.live();
  assert.equal(idle.ms, 30_000);
  idle.fn();
  const response = await pending;
  assert.equal(response.status, 408);
  const failure = await response.json();
  assert.equal(failure.error.code, 'BODY_STALLED');
  assert.match(failure.error.message, /上传中断/);
});

test('a small declared body goes upstream whole, with its length, never chunked (WAF 拦截分块请求)', async () => {
  let init;
  const proxy = loadProxy(async (_url, value) => {
    init = value;
    return Response.json({ revision: 2 });
  });
  const payload = JSON.stringify({ visited_at: 1 });
  const response = await proxy.exports.POST(
    request('https://app.invalid/api/v1/me/browsing-history/1', {
      method: 'PUT',
      body: payload,
      headers: { 'content-type': 'application/json', 'content-length': String(payload.length) },
    }),
    context('me', 'browsing-history', '1'),
  );
  assert.equal(response.status, 200);
  assert.equal(
    Object.prototype.toString.call(init.body),
    '[object ArrayBuffer]',
    'a buffer, so fetch sends a Content-Length',
  );
  assert.equal(new TextDecoder().decode(init.body), payload);
  assert.equal(init.headers.has('content-length'), false, 'fetch computes the length itself');
  assert.deepEqual(proxy.budgets, [30_000], 'a buffered body gets the plain answer budget');
  assert.equal(proxy.live().length, 0, 'no timer outlives the answer');
});

test('a small body with no declared length still goes upstream whole, never chunked (WAF 拦截分块请求)', async () => {
  /* A hop in front of the server (a LAN reverse proxy, a tunnel) can strip the browser's
     Content-Length and deliver the JSON chunked; forwarded as is, the WAF blocked
     `POST /images/comment-counts` and banned the visitor's address. */
  let init;
  const proxy = loadProxy(async (_url, value) => {
    init = value;
    return Response.json({ counts: {} });
  });
  const payload = JSON.stringify({ image_ids: [1, 2, 3] });
  const body = new ReadableStream({
    start(controller) {
      const bytes = new TextEncoder().encode(payload);
      controller.enqueue(bytes.slice(0, 5));
      controller.enqueue(bytes.slice(5));
      controller.close();
    },
  });
  const response = await proxy.exports.POST(
    request('https://app.invalid/api/v1/images/comment-counts', {
      method: 'POST',
      body,
      duplex: 'half',
      headers: { 'content-type': 'application/json' },
    }),
    context('images', 'comment-counts'),
  );
  assert.equal(response.status, 200);
  assert.equal(
    Object.prototype.toString.call(init.body),
    '[object ArrayBuffer]',
    'a buffer, so fetch sends a Content-Length',
  );
  assert.equal(new TextDecoder().decode(init.body), payload);
  assert.deepEqual(proxy.budgets, [30_000], 'a buffered body gets the plain answer budget');
});

test('an undeclared body past the cap streams on intact from where the probe stopped', async () => {
  let received;
  const proxy = loadProxy(async (_url, value) => {
    const reader = value.body.getReader();
    const parts = [];
    for (;;) {
      const { done, value: chunk } = await reader.read();
      if (done) break;
      parts.push(chunk);
    }
    received = parts.reduce((sum, part) => sum + part.byteLength, 0);
    return Response.json({});
  });
  const chunk = new Uint8Array(400 * 1024);
  const body = new ReadableStream({
    start(controller) {
      for (let i = 0; i < 4; i += 1) controller.enqueue(chunk);
      controller.close();
    },
  });
  const response = await proxy.exports.POST(
    request('https://app.invalid/api/v1/me/preferences', {
      method: 'PUT',
      body,
      duplex: 'half',
      headers: { 'content-type': 'application/json' },
    }),
    context('me', 'preferences'),
  );
  assert.equal(response.status, 200);
  assert.equal(received, 4 * 400 * 1024, 'no byte lost across the probe');
});

test('a body larger than declared is cut off at the cap with a 413', async () => {
  let calls = 0;
  const proxy = loadProxy(async () => {
    calls += 1;
    return Response.json({});
  });
  const big = new Uint8Array(1024 * 1024 + 1);
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(big);
      controller.close();
    },
  });
  const response = await proxy.exports.POST(
    request('https://app.invalid/api/v1/me/preferences', {
      method: 'PUT',
      body,
      duplex: 'half',
      headers: { 'content-type': 'application/json', 'content-length': '10' },
    }),
    context('me', 'preferences'),
  );
  assert.equal(response.status, 413);
  assert.equal(calls, 0);
});

test('a streamed upload keeps its declared Content-Length upstream', async () => {
  let init;
  const proxy = loadProxy(async (_url, value) => {
    init = value;
    const reader = value.body.getReader();
    while (!(await reader.read()).done) {
      /* drain */
    }
    return Response.json({ url: 'x' });
  });
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(4));
      controller.close();
    },
  });
  await proxy.exports.POST(
    request('https://app.invalid/api/v1/me/avatar', {
      method: 'POST',
      body,
      duplex: 'half',
      headers: { 'content-type': 'multipart/form-data; boundary=x', 'content-length': '4' },
    }),
    context('me', 'avatar'),
  );
  assert.ok(init.body instanceof ReadableStream, 'multipart still streams');
  assert.equal(init.headers.get('content-length'), '4');
});

test('P4-O2: an upstream that fails on its own is still a 502', async () => {
  const proxy = loadProxy(async () => {
    throw new TypeError('fetch failed');
  });
  const response = await proxy.exports.POST(
    request('https://app.invalid/api/v1/me/uploads/works', {
      method: 'POST',
      body: 'x',
      duplex: 'half',
    }),
    context('me', 'uploads', 'works'),
  );
  assert.equal(response.status, 502);
});

test('upload/submit bounds client body pacing (BODY_IDLE_MS -> 408), aborts (499), and size (413 BODY_TOO_LARGE)', async () => {
  /* Stalled client JSON body trips BODY_IDLE_MS (30s) and answers 408 BODY_STALLED without touching upstream. */
  let upstreamCalls = 0;
  const stalledBody = new ReadableStream({ start() {} });
  const submit = loadUploadSubmit(async () => {
    upstreamCalls += 1;
    return Response.json({});
  });
  const pending = submit.exports.POST(
    request('https://app.invalid/api/upload/submit', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-real-ip': '198.51.100.10' },
      body: stalledBody,
      duplex: 'half',
    }),
  );
  await flush();
  const [idle] = submit.live();
  assert.equal(idle.ms, 30_000);
  idle.fn();
  const stalledRes = await pending;
  assert.equal(stalledRes.status, 408);
  assertSandboxHeaders(stalledRes, 'upload/submit 408');
  assert.equal((await stalledRes.json()).error.code, 'BODY_STALLED');
  assert.equal(submit.live().length, 0);
  assert.equal(upstreamCalls, 0);

  /* Client abort while reading body cancels the stream and answers 499 with SANDBOX_HEADERS. */
  const controller = new AbortController();
  let cancelled = false;
  const abortableBody = new ReadableStream({
    start() {},
    cancel() {
      cancelled = true;
    },
  });
  const pendingAbort = submit.exports.POST(
    request('https://app.invalid/api/upload/submit', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-real-ip': '198.51.100.11' },
      body: abortableBody,
      duplex: 'half',
      signal: controller.signal,
    }),
  );
  await flush();
  controller.abort();
  const abortedRes = await pendingAbort;
  assert.equal(abortedRes.status, 499);
  assertSandboxHeaders(abortedRes, 'upload/submit 499');
  assert.equal(cancelled, true);
  assert.equal(submit.live().length, 0);

  /* Declared oversize answers 413 BODY_TOO_LARGE with SANDBOX_HEADERS. */
  const oversizeRes = await submit.exports.POST(
    request('https://app.invalid/api/upload/submit', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'content-length': String(512 * 1024 + 1),
        'x-real-ip': '198.51.100.12',
      },
      body: '{}',
    }),
  );
  assert.equal(oversizeRes.status, 413);
  assertSandboxHeaders(oversizeRes, 'upload/submit 413');
  assert.equal((await oversizeRes.json()).error.code, 'BODY_TOO_LARGE');
  assert.equal(upstreamCalls, 0);
});

test('search proxy paces JSON and multipart bodies (408 BODY_STALLED, 499 abort) and buffers reverse-search JSON', async () => {
  /* Stalled JSON reverse-search body answers 408 BODY_STALLED without reaching upstream. */
  let received;
  const search = loadSearchProxy(async (url, init) => {
    received = { url: String(url), init };
    return Response.json({ images: [], total: 0 });
  });
  const stalledJson = search.exports.POST(
    request('https://app.invalid/api/search/api/reverse-search', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-real-ip': '198.51.100.20' },
      body: new ReadableStream({ start() {} }),
      duplex: 'half',
    }),
    context('api', 'reverse-search'),
  );
  await flush();
  const [jsonIdle] = search.live();
  assert.equal(jsonIdle.ms, 30_000);
  jsonIdle.fn();
  const jsonStalledRes = await stalledJson;
  assert.equal(jsonStalledRes.status, 408);
  assertSandboxHeaders(jsonStalledRes, 'search JSON 408');
  assert.equal((await jsonStalledRes.json()).error.code, 'BODY_STALLED');
  assert.equal(received, undefined);

  /* Client abort mid-JSON answers 499 with SANDBOX_HEADERS. */
  const abortController = new AbortController();
  const abortedJson = search.exports.POST(
    request('https://app.invalid/api/search/api/reverse-search', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-real-ip': '198.51.100.21' },
      body: new ReadableStream({ start() {} }),
      duplex: 'half',
      signal: abortController.signal,
    }),
    context('api', 'reverse-search'),
  );
  await flush();
  abortController.abort();
  const abortedJsonRes = await abortedJson;
  assert.equal(abortedJsonRes.status, 499);
  assertSandboxHeaders(abortedJsonRes, 'search JSON 499');

  /* Normal JSON reverse-search is buffered whole as ArrayBuffer (never chunked for upstream WAF). */
  const payload = JSON.stringify({ targetImageUrl: 'https://derpicdn.net/img/1/small.png', distance: 10 });
  const okJson = await search.exports.POST(
    request('https://app.invalid/api/search/api/reverse-search', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-real-ip': '198.51.100.22' },
      body: payload,
    }),
    context('api', 'reverse-search'),
  );
  assert.equal(okJson.status, 200);
  assertSandboxHeaders(okJson, 'search JSON 200');
  assert.equal(received.url, 'https://api.picpony.top/search-api/api/reverse-search');
  assert.equal(Object.prototype.toString.call(received.init.body), '[object ArrayBuffer]');
  assert.equal(new TextDecoder().decode(received.init.body), payload);

  /* Stalled multipart upload-search aborts upstream and answers 408 BODY_STALLED. */
  const multipartSearch = loadSearchProxy(
    (_url, init) =>
      new Promise((_, reject) => {
        init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true });
      }),
  );
  const stalledUpload = multipartSearch.exports.POST(
    request('https://app.invalid/api/search/api/upload-search', {
      method: 'POST',
      headers: { 'content-type': 'multipart/form-data; boundary=x', 'x-real-ip': '198.51.100.23' },
      body: new ReadableStream({ start() {} }),
      duplex: 'half',
    }),
    context('api', 'upload-search'),
  );
  await flush();
  const [uploadIdle] = multipartSearch.live();
  assert.equal(uploadIdle.ms, 30_000);
  uploadIdle.fn();
  const stalledUploadRes = await stalledUpload;
  assert.equal(stalledUploadRes.status, 408);
  assertSandboxHeaders(stalledUploadRes, 'search multipart 408');
  assert.equal((await stalledUploadRes.json()).error.code, 'BODY_STALLED');
});

test('P1-F2: security headers skip exactly the handlers with their own sandbox policy', () => {
  const config = readRepoFile('next.config.ts');
  const literal = /source: ('\/:path\(\(\?!.*?\)'),/.exec(config)?.[1];
  assert.ok(literal, 'the headers() source is where the test expects it');
  const source = vm.runInNewContext(literal);
  const { pathToRegexp } = require('next/dist/compiled/path-to-regexp');
  const re = pathToRegexp(source, [], { strict: true, sensitive: false, delimiter: '/' });
  for (const own of [
    '/api/v1/',
    '/api/v1/me',
    '/API/V1/me',
    '/api/relay',
    '/api/relay/',
    '/api/upload/submit',
    '/api/upload/submit/',
    '/api/search/',
    '/api/search/api/upload-search',
    '/api/search/api/reverse-search',
    '/api/media/img/view/2014/8/18/702641.png',
    '/API/MEDIA/img/2024/1/1/1/large.png',
    '/s/',
    '/s/abc123',
    '/s/AbCdEfGhIjKlMnOpQrStUvWx',
    '/S/abc123',
  ]) {
    assert.equal(re.test(own), false, `${own} keeps its own policy`);
  }
  for (const app of [
    '/',
    '/forum/1',
    '/api',
    '/api/v1',
    '/api/v1x',
    '/api/relayx',
    '/api/upload/submitx',
    '/api/search',
    '/api/searchx',
    '/api/media',
    '/api/mediax/',
    '/api.php',
    '/relay',
    '/relayX',
    '/s',
    '/s.bak',
    '/sx',
    '/search',
    '/settings',
    '/shop',
    '/stats',
    '/subscriptions',
    '/subscriptions/pony',
    '/upload',
    '/upload/submit',
    '/upload/submitx',
  ]) {
    assert.equal(re.test(app), true, `${app} gets the app's headers`);
  }
});
