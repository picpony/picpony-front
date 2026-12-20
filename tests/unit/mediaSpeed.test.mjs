import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { requireTypeStripping } from '../../scripts/lib/tsResolve.mjs';
import { flush, installBrowserEnv } from '../helpers/env.mjs';

requireTypeStripping('mediaSpeed.test');
const env = installBrowserEnv();
after(() => env.restore());
const { testMediaSpeed, MEDIA_TEST_MB } = await import('@/lib/mediaSpeed');
const { FAILURE_MESSAGES } = await import('@/lib/api/errors');
const direct = 'https://derpicdn.net/img/view/2014/8/18/702641.png';
const edge = direct.replace('derpicdn.net', 'derpicdn.muyni.dpdns.org');
const bytes = 5_375_507;
const png = (body = new Uint8Array(bytes)) => new Response(body, { headers: { 'Content-Type': 'image/png' } });

test('paired transfers time the full body, reverse order and never use delivery credentials or the HTTP cache', async (t) => {
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  const calls = [];
  const progress = [];
  const times = [400, 200, 600, 1200, 1400, 700];
  env.setFetch((url, init) => {
    const duration = times[calls.length];
    calls.push({ url, init });
    now += 100;
    return png(
      new ReadableStream({
        pull(controller) {
          now += duration - 100;
          controller.enqueue(new Uint8Array(bytes));
          controller.close();
        },
      }),
    );
  });
  const result = await testMediaSpeed(new AbortController().signal, (p) => progress.push(p));
  assert.equal(MEDIA_TEST_MB, '32.3');
  assert.deepEqual(
    calls.map((call) => call.url),
    [direct, edge, edge, direct, direct, edge],
  );
  for (const { init } of calls) {
    assert.equal(init.cache, 'no-store');
    assert.equal(init.credentials, 'omit');
    assert.equal(init.redirect, 'error');
  }
  assert.deepEqual(result, {
    direct: { ms: 1000, bytesPerSecond: bytes },
    accelerated: { ms: 500, bytesPerSecond: bytes * 2 },
  });
  assert.deepEqual([...new Set(progress.map((p) => p.round))], [1, 2, 3]);
  assert.equal(progress.at(-1).percent, 100);
  assert.ok(progress.every((p, i) => p.percent >= (progress[i - 1]?.percent ?? 0) && p.percent <= 100));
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
    assert.deepEqual(calls, [direct, edge, direct, direct]);
    assert.ok(result.direct.bytesPerSecond > 0);
    assert.ok(result.accelerated.error);
  }
});

test('cancelling a stalled body stops the whole run; a deadline stops only that line', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const cancel of [true, false]) {
    const controller = new AbortController();
    const calls = [];
    env.setFetch((url, { signal }) => {
      calls.push(url);
      if (url === edge) return png();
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
      assert.deepEqual(calls, [direct, edge, edge, edge]);
      assert.equal(result.direct.error, FAILURE_MESSAGES.timeout);
      assert.ok(result.accelerated.ms > 0);
    }
  }
});
