import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { requireTypeStripping } from '../../scripts/lib/tsResolve.mjs';
import { installBrowserEnv } from '../helpers/env.mjs';

requireTypeStripping('originalTransport.test');
const env = installBrowserEnv({ sessionStorage: true });
after(() => env.restore());
beforeEach(() => sessionStorage.clear());
const { claimAnonymousOriginal: claim } = await import('@/lib/originalTransport');
const { mediaOrigin } = await import('@/lib/mediaRoute');
const { SESSION_KEYS } = await import('@/lib/constants');

const dir = mediaOrigin(true) + '/img/2014/8/18/702641/';
const preview = dir + 'large.png';
const full = dir + 'full.png';
const h2 = {
  initiatorType: 'img',
  nextHopProtocol: 'h2',
  transferSize: 1030,
  responseEnd: 1500,
  serverTiming: [{ name: 'ppaf', description: 'IPv6' }],
};

test('only the latest real H2 detail transfer grants a single anonymous open across navigations', (t) => {
  let timings = [];
  t.mock.method(performance, 'now', () => 2000);
  t.mock.method(performance, 'getEntriesByName', (url, type) => {
    assert.equal(type, 'resource');
    return url === preview ? timings : [];
  });
  for (timings of [
    [],
    [h2, { ...h2, nextHopProtocol: 'h3' }],
    [{ ...h2, nextHopProtocol: '' }],
    [{ ...h2, initiatorType: 'fetch' }],
    [{ ...h2, serverTiming: undefined }],
    [{ ...h2, serverTiming: [{ name: 'ppaf', description: 'IPv4' }] }],
    [{ ...h2, serverTiming: [{ name: 'unknown', description: 'IPv6' }] }],
    [{ ...h2, transferSize: 0 }],
    [{ ...h2, responseEnd: -70000 }],
  ]) {
    assert.equal(claim(preview, full), false);
  }
  assert.equal(sessionStorage.getItem(SESSION_KEYS.originalAttempted), null);
  timings = [{ ...h2, initiatorType: 'link' }];
  assert.equal(claim(preview, full), true);
  assert.equal(sessionStorage.getItem(SESSION_KEYS.originalAttempted), '1');
  assert.equal(claim(preview, full), false);
  assert.equal(claim(preview, dir + 'full.jpg'), false);
  assert.equal(env.values.size, 0);
});

test('no attempt for direct, private, already-requested or identical resources', (t) => {
  t.mock.method(performance, 'now', () => 2000);
  t.mock.method(performance, 'getEntriesByName', (url) => (url === preview ? [h2] : []));
  const direct = full.replace(mediaOrigin(true), mediaOrigin(false));
  for (const src of ['', direct, full + '?private=1', 'https://example.org/full.jpg', 'blob:x']) {
    assert.equal(claim(preview, src), false);
    assert.equal(claim(src, full), false);
  }
  assert.equal(claim(preview, preview), false);
  performance.getEntriesByName.mock.mockImplementation(() => [h2]);
  assert.equal(claim(preview, full), false);
  assert.equal(sessionStorage.getItem(SESSION_KEYS.originalAttempted), null);
});

test('blocked timing and storage leave the normal image mode intact', (t) => {
  t.mock.method(performance, 'now', () => 2000);
  t.mock.method(performance, 'getEntriesByName', () => {
    throw new Error('blocked');
  });
  assert.equal(claim(preview, full), false);
  performance.getEntriesByName.mock.mockImplementation((url) => (url === preview ? [h2] : []));
  t.mock.method(sessionStorage, 'setItem', () => {
    throw new Error('quota');
  });
  assert.equal(claim(preview, full), false);
});
