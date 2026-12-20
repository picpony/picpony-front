import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { requireTypeStripping } from '../../scripts/lib/tsResolve.mjs';
import { flush, installBrowserEnv } from '../helpers/env.mjs';

requireTypeStripping('mediaSpeed.test');
const env = installBrowserEnv();
after(() => env.restore());
const { compareMediaSpeed, testMediaSpeed, MEDIA_TEST_MB, MEDIA_TEST_ROUNDS } = await import('@/lib/mediaSpeed');
const { FAILURE_MESSAGES } = await import('@/lib/api/errors');
const direct = 'https://derpicdn.net/img/view/2014/8/18/702641.png';
const edge = direct.replace('derpicdn.net', 'derpicdn.muyni.dpdns.org');
const alternate = direct.replace('derpicdn.net', 'derpicdn.lumiuwu.dpdns.org');
const order = [direct, edge, alternate, edge, alternate, direct, alternate, direct, edge];
const bytes = 5_375_507;
const png = (body = new Uint8Array(bytes)) => new Response(body, { headers: { 'Content-Type': 'image/png' } });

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
    assert.equal(init.cache, 'no-store');
    assert.equal(init.credentials, 'omit');
    assert.equal(init.redirect, 'error');
  }
  assert.deepEqual(result, {
    direct: { ms: 1000, bytesPerSecond: bytes },
    accelerated: { ms: 500, bytesPerSecond: bytes * 2 },
    alternate: { ms: 250, bytesPerSecond: bytes * 4 },
  });
  assert.deepEqual(compareMediaSpeed(result), { best: 'alternate', saved: 50, close: ['alternate'] });
  assert.deepEqual(
    progress.filter((p, i) => i === 0 || p.line !== progress[i - 1].line).map((p) => [p.line, p.round]),
    order.map((url, i) => [
      url === direct ? 'direct' : url === edge ? 'accelerated' : 'alternate',
      Math.floor(i / 3) + 1,
    ]),
  );
  assert.deepEqual([...new Set(progress.map((p) => p.round))], [1, 2, 3]);
  assert.equal(progress.at(-1).percent, 100);
  assert.ok(progress.every((p, i) => p.percent >= (progress[i - 1]?.percent ?? 0) && p.percent <= 100));
});

test('only existing Worker transfers report stable or mixed connection details per line', async () => {
  const calls = [];
  let firstB = true;
  env.setFetch((url) => {
    calls.push(url);
    if (url === alternate && firstB) {
      firstB = false;
      return sample('http/1.1', 'IPv6', 'NRT');
    }
    if (url === alternate) return sample('h3', 'IPv4', 'HKG');
    return sample('h2', 'IPv4', 'SJC');
  });
  const result = await testMediaSpeed(new AbortController().signal, () => {});
  assert.deepEqual(calls, order);
  assert.equal(result.direct.connections, undefined);
  assert.deepEqual(result.accelerated.connections, ['HTTP/2 · IPv4 · SJC ×3']);
  assert.deepEqual(result.alternate.connections, ['HTTP/1.1 · IPv6 · NRT ×1', 'HTTP/3 · IPv4 · HKG ×2']);
});

test('missing and invalid headers never imply a stable connection or invalidate a good transfer', async () => {
  const rounds = [
    ['h3', 'IPv6', 'HKG'],
    ['h3', null, 'HKG'],
    ['h2, h3', 'IPv6', 'hkg'],
  ];
  env.setFetch((url) => {
    if (url === edge) return sample(...rounds.shift());
    if (url === alternate) return sample('constructor', '192.0.2.1', 'L4X');
    return png();
  });
  const result = await testMediaSpeed(new AbortController().signal, () => {});
  assert.deepEqual(result.accelerated.connections, ['HTTP/3 · IPv6 · HKG ×1', 'HTTP/3 · HKG ×1', 'IPv6 ×1']);
  assert.equal(result.alternate.connections, undefined);
  assert.ok(result.alternate.bytesPerSecond > 0);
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
    assert.deepEqual(calls, [direct, edge, alternate, alternate, direct, alternate, direct]);
    assert.ok(result.direct.bytesPerSecond > 0);
    assert.ok(result.alternate.bytesPerSecond > 0);
    assert.ok(result.accelerated.error);
  }
});

test('a failed B sample invalidates earlier B timings without retrying or dropping the other lines', async () => {
  const calls = [];
  env.setFetch((url) => {
    calls.push(url);
    if (calls.length === 3) return sample('h2', 'IPv4', 'NRT');
    return calls.length === 5 ? new Response(null, { status: 503 }) : png();
  });
  const result = await testMediaSpeed(new AbortController().signal, () => {});
  assert.deepEqual(
    calls,
    order.filter((_, i) => i !== 6),
  );
  assert.ok(result.alternate.error);
  assert.equal(result.alternate.connections, undefined);
  assert.ok(result.direct.ms > 0 && result.accelerated.ms > 0);
});

test('only complete lines compete; close results use the fastest as reference and exclude a distant third', () => {
  const speed = (ms) => ({ ms, bytesPerSecond: (bytes * 1000) / ms });
  const failed = { error: 'timeout' };
  const compare = (direct, accelerated, alternate) => compareMediaSpeed({ direct, accelerated, alternate });
  assert.deepEqual(compare(speed(1000), speed(970), speed(960)).close, ['alternate', 'accelerated', 'direct']);
  assert.deepEqual(compare(speed(1000), speed(970), speed(1800)).close, ['accelerated', 'direct']);
  assert.deepEqual(compare(speed(950), failed, speed(1000)), { best: 'direct', saved: 5, close: ['direct'] });
  assert.deepEqual(compare(failed, speed(400), speed(400)).close, ['accelerated', 'alternate']);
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
      if (url !== direct) return png();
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
    assert.deepEqual(calls, [direct]);
    if (cancel) controller.abort();
    else t.mock.timers.tick(60_000);
    const result = await pending;
    if (cancel) {
      assert.equal(result, null);
      assert.deepEqual(calls, [direct]);
    } else {
      assert.deepEqual(calls, [direct, edge, alternate, edge, alternate, alternate, edge]);
      assert.equal(result.direct.error, FAILURE_MESSAGES.timeout);
      assert.ok(result.accelerated.ms > 0);
      assert.ok(result.alternate.ms > 0);
    }
  }
});
