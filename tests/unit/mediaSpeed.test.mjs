import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { requireTypeStripping } from '../../scripts/lib/tsResolve.mjs';
import { flush, installBrowserEnv } from '../helpers/env.mjs';
import { loadTsModule } from '../helpers/vmLoader.mjs';

requireTypeStripping('mediaSpeed.test');
process.env.NEXT_PUBLIC_PICPONY_TAIWAN_MEDIA_ORIGIN = 'off';
const env = installBrowserEnv();
after(() => env.restore());
const { compareMediaSpeed, testMediaSpeed, MEDIA_TEST_MB, MEDIA_TEST_ROUNDS } = await import('@/lib/mediaSpeed');
const { FAILURE_MESSAGES } = await import('@/lib/api/errors');
const direct = 'https://derpicdn.net/img/view/2014/8/18/702641.png';
const edge = direct.replace('derpicdn.net', 'derpicdn.muyni.dpdns.org');
const relay = '/api/media/img/view/2014/8/18/702641.png';
const order = [direct, edge, relay, edge, relay, direct, relay, direct, edge];
const bytes = 5_375_507;
const png = (body = new Uint8Array(bytes)) => new Response(body, { headers: { 'Content-Type': 'image/png' } });

// Keep the three-line timing and fault fixtures reproducible. The four-line VM below
// supplies two different shuffles across starts in the same module.
beforeEach((t) => {
  t.mock.method(Math, 'random', () => 0.999);
});

function sample(protocol, family, colo) {
  const response = png();
  if (protocol) response.headers.set('X-Media-Protocol', protocol);
  if (family) response.headers.set('X-Media-Family', family);
  if (colo) response.headers.set('X-Media-Colo', colo);
  return response;
}

test('three lines rotate positions, time the full body and never use credentials or the HTTP cache', async (t) => {
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  const calls = [];
  const progress = [];
  const times = [400, 200, 150, 600, 250, 1200, 350, 1400, 700];
  let reading = false;
  env.setFetch((url, init) => {
    assert.equal(reading, false, 'do not start another request before the current body completes');
    reading = true;
    const duration = times[calls.length];
    calls.push({ url, init });
    now += 100;
    return png(
      new ReadableStream({
        pull(controller) {
          now += duration - 100;
          controller.enqueue(new Uint8Array(bytes));
          controller.close();
          reading = false;
        },
      }),
    );
  });
  const result = await testMediaSpeed(new AbortController().signal, (p) => progress.push(p));
  assert.equal(MEDIA_TEST_MB, '48.4');
  assert.equal(MEDIA_TEST_ROUNDS, 3);
  assert.deepEqual(
    calls.map((call) => call.url),
    order,
  );
  for (const { init } of calls) {
    assert.equal(init.method ?? 'GET', 'GET');
    assert.equal(init.headers, undefined);
    assert.equal(init.cache, 'no-store');
    assert.equal(init.credentials, 'omit');
    assert.equal(init.redirect, 'error');
  }
  assert.deepEqual(result, {
    direct: { ms: 1000, bytesPerSecond: bytes },
    worker: { ms: 500, bytesPerSecond: bytes * 2 },
    relay: { ms: 250, bytesPerSecond: bytes * 4 },
  });
  assert.deepEqual(compareMediaSpeed(result), { best: 'relay', saved: 50, close: ['relay'] });
  assert.deepEqual(
    progress.filter((p, i) => i === 0 || p.line !== progress[i - 1].line).map((p) => [p.line, p.round]),
    order.map((url, i) => [url === direct ? 'direct' : url === edge ? 'worker' : 'relay', Math.floor(i / 3) + 1]),
  );
  assert.deepEqual([...new Set(progress.map((p) => p.round))], [1, 2, 3]);
  assert.equal(progress.at(-1).percent, 100);
  assert.ok(progress.every((p, i) => p.percent >= (progress[i - 1]?.percent ?? 0) && p.percent <= 100));
});

test('four lines still take three rounds, with a fresh shuffle per start and stable result rows', async () => {
  const origin = 'https://taiwan-media.invalid';
  const taiwan = direct.replace('https://derpicdn.net', origin);
  const calls = [];
  const progress = [];
  let draw = 0.999;
  let exhausted = false;
  const speed = loadTsModule('lib/mediaSpeed.ts', {
    overrides: {
      '@/lib/api/http': await import('@/lib/api/http'),
      '@/lib/api/errors': await import('@/lib/api/errors'),
    },
    globals: {
      Math: Object.assign(Object.create(Math), { random: () => draw }),
      process: { env: { NEXT_PUBLIC_PICPONY_TAIWAN_MEDIA_ORIGIN: origin } },
      fetch(url) {
        calls.push(url);
        return exhausted && url === taiwan
          ? new Response(null, { status: 429, headers: { 'X-Media-Quota': 'exhausted' } })
          : png();
      },
    },
  });
  assert.equal(speed.MEDIA_TEST_ROUNDS, 3);
  assert.equal(speed.MEDIA_TEST_MB, '64.5');
  const run = () => speed.testMediaSpeed(new AbortController().signal, (value) => progress.push(value));
  const result = await run();
  assert.deepEqual(calls, [direct, edge, relay, taiwan, edge, relay, taiwan, direct, relay, taiwan, direct, edge]);
  assert.deepEqual([...new Set(progress.map((p) => p.round))], [1, 2, 3]);
  assert.equal(progress.at(-1).percent, 100);
  assert.ok(result.taiwan.bytesPerSecond > 0);
  calls.length = 0;
  draw = 0;
  const retest = await run();
  assert.deepEqual(calls.slice(0, 4), [edge, relay, taiwan, direct]);
  assert.equal(calls.length, 12);
  for (let i = 0; i < 4; i++) assert.equal(new Set([calls[i], calls[i + 4], calls[i + 8]]).size, 3);
  assert.deepEqual(Object.keys(retest), ['direct', 'worker', 'relay', 'taiwan']);
  calls.length = 0;
  exhausted = true;
  const failed = await run();
  assert.equal(failed.taiwan.error, '本月中转流量已用完');
  assert.equal(calls.filter((url) => url === taiwan).length, 1);
  assert.equal(calls.length, 10);
  assert.ok(failed.relay.bytesPerSecond > 0);
});

test('only Cloudflare reports its observed connections, never direct or same-origin responses', async () => {
  const calls = [];
  env.setFetch((url) => {
    calls.push(url);
    if (url === edge && calls.indexOf(edge) === calls.length - 1) return sample('http/1.1', 'IPv6', 'NRT');
    return sample('h2', 'IPv4', 'SJC');
  });
  const result = await testMediaSpeed(new AbortController().signal, () => {});
  assert.deepEqual(calls, order);
  assert.equal(result.direct.connections, undefined);
  assert.equal(result.relay.connections, undefined);
  assert.deepEqual(result.worker.connections, ['HTTP/1.1 · IPv6 · NRT ×1', 'HTTP/2 · IPv4 · SJC ×2']);
});

test('missing and invalid headers never imply a stable connection or invalidate a good transfer', async () => {
  const rounds = [
    ['h3', 'IPv6', 'HKG'],
    ['h3', null, 'HKG'],
    ['h2, h3', 'IPv6', 'hkg'],
  ];
  env.setFetch((url) => {
    if (url === edge) return sample(...rounds.shift());
    return png();
  });
  const result = await testMediaSpeed(new AbortController().signal, () => {});
  assert.deepEqual(result.worker.connections, ['HTTP/3 · IPv6 · HKG ×1', 'HTTP/3 · HKG ×1', 'IPv6 ×1']);
  env.setFetch(() => sample('constructor', '192.0.2.1', 'L4X'));
  const invalid = await testMediaSpeed(new AbortController().signal, () => {});
  assert.equal(invalid.worker.connections, undefined);
  assert.ok(invalid.worker.bytesPerSecond > 0);
});

test('an outage or invalid sample cannot become a fast result, switch lines or discard the healthy measurement', async () => {
  for (const fail of [
    () => {
      throw new TypeError('offline');
    },
    () => new Response(null, { status: 503 }),
    () => new Response('error page'),
    () => png(new Uint8Array(bytes - 1)),
    () => png(new Uint8Array(bytes + 1)),
  ]) {
    const calls = [];
    env.setFetch((url) => {
      calls.push(url);
      return url === edge ? fail() : png();
    });
    const result = await testMediaSpeed(new AbortController().signal, () => {});
    assert.deepEqual(calls, [direct, edge, relay, relay, direct, relay, direct]);
    assert.ok(result.direct.bytesPerSecond > 0);
    assert.ok(result.relay.bytesPerSecond > 0);
    assert.ok(result.worker.error);
  }
});

test('mid-run quota exhaustion drops earlier relay samples without retries or fallback', async () => {
  const calls = [];
  env.setFetch((url) => {
    calls.push(url);
    return calls.length === 5 ? new Response(null, { status: 429, headers: { 'X-Media-Quota': 'exhausted' } }) : png();
  });
  const result = await testMediaSpeed(new AbortController().signal, () => {});
  assert.deepEqual(
    calls,
    order.filter((_, i) => i !== 6),
  );
  assert.equal(result.relay.error, '本月中转流量已用完');
  assert.equal(result.relay.ms, undefined);
  assert.ok(result.direct.ms > 0 && result.worker.ms > 0);
});

test('ordinary throttling and non-relay headers cannot imply quota exhaustion', async () => {
  env.setFetch((url) => {
    const headers = url === relay ? {} : { 'X-Media-Quota': 'exhausted' };
    return new Response(null, { status: 429, headers });
  });
  const result = await testMediaSpeed(new AbortController().signal, () => {});
  for (const reading of Object.values(result)) assert.equal(reading.error, FAILURE_MESSAGES.rateLimited);
});

test('only complete lines compete; close results use the fastest as reference and exclude a distant third', () => {
  const speed = (ms) => ({ ms, bytesPerSecond: (bytes * 1000) / ms });
  const failed = { error: 'timeout' };
  const compare = (direct, worker, relay) => compareMediaSpeed({ direct, worker, relay });
  assert.deepEqual(compare(speed(1000), speed(970), speed(960)).close, ['relay', 'worker', 'direct']);
  assert.deepEqual(compare(speed(1000), speed(970), speed(1800)).close, ['worker', 'direct']);
  assert.deepEqual(compare(speed(950), failed, speed(1000)), { best: 'direct', saved: 5, close: ['direct'] });
  assert.deepEqual(compare(failed, speed(400), speed(400)).close, ['worker', 'relay']);
  assert.equal(compare(failed, speed(400), failed), null);
  assert.equal(compare(failed, failed, failed), null);
});

test('cancelling a stalled body stops the whole run; a deadline stops only that line', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const cancel of [true, false]) {
    const controller = new AbortController();
    const calls = [];
    env.setFetch((url, { signal }) => {
      calls.push(url);
      if (url !== relay) return png();
      return png(
        new ReadableStream({
          start(stream) {
            signal.addEventListener('abort', () => stream.error(signal.reason));
          },
        }),
      );
    });
    const pending = testMediaSpeed(controller.signal, () => {});
    await flush();
    assert.deepEqual(calls, [direct, edge, relay]);
    if (cancel) controller.abort();
    else t.mock.timers.tick(60_000);
    const result = await pending;
    if (cancel) {
      assert.equal(result, null);
      assert.deepEqual(calls, [direct, edge, relay]);
    } else {
      assert.deepEqual(calls, [direct, edge, relay, edge, direct, direct, edge]);
      assert.equal(result.relay.error, FAILURE_MESSAGES.timeout);
      assert.ok(result.worker.ms > 0);
      assert.ok(result.direct.ms > 0);
    }
  }
});
