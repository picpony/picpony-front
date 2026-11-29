import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createStorage, plain } from '../helpers/env.mjs';
import { loadTsModule } from '../helpers/vmLoader.mjs';

function fixture(initial = {}) {
  const { storage, values } = createStorage(initial);
  const keys = {
    entranceMotion: 'picpony_entrance_motion',
    mascotVisible: 'picpony_show_mascot',
    mascotId: 'picpony_mascot_id',
    mascotSizeDesktop: 'picpony_mascot_size_desktop',
    mascotSizeMobile: 'picpony_mascot_size_mobile',
    mascotCollapsed: 'picpony_mascot_collapsed',
  };
  const { mascotSettings } = loadTsModule('lib/mascot/settings.ts', {
    overrides: {
      '@/lib/constants': { LS_KEYS: keys, COOKIE_KEYS: { entranceMotion: 'entranceMotion' } },
      '@/lib/appearance': { commitEntranceMode: (mode) => values.set(keys.entranceMotion, mode) },
    },
    globals: { window: {}, localStorage: storage },
    jsx: false,
  });
  return { values, entry: (id) => mascotSettings.find((item) => item.id === id) };
}

test('entrance mode reads canonical 3-mode values and defaults absent or invalid values to non-blocking', () => {
  for (const mode of ['off', 'non-blocking', 'blocking']) {
    const f = fixture({ picpony_entrance_motion: mode });
    const entry = f.entry('introAnimation');
    assert.equal(entry.read(), mode);
    entry.write(mode);
    assert.equal(f.values.get('picpony_entrance_motion'), mode);
    assert.equal(entry.read(), mode);
  }
  for (const invalid of [undefined, 'corrupt', 'on', 'true', 'false']) {
    const f = fixture(invalid === undefined ? {} : { picpony_entrance_motion: invalid });
    assert.equal(f.entry('introAnimation').read(), 'non-blocking');
  }
});

test('entrance mode syncs through introAnimationEnabled and introAnimationBlocking', () => {
  /* Copied into this realm: the module runs in its own context, whose prototypes a strict deep
     comparison would refuse. */
  const entry = fixture().entry('introAnimation');
  assert.deepEqual(plain(entry.cloudKeys), ['introAnimationEnabled', 'introAnimationBlocking']);
  assert.deepEqual(plain(entry.toCloud('blocking')), { introAnimationEnabled: true, introAnimationBlocking: true });
  assert.deepEqual(plain(entry.toCloud('non-blocking')), {
    introAnimationEnabled: true,
    introAnimationBlocking: false,
  });
  assert.deepEqual(plain(entry.toCloud('off')), { introAnimationEnabled: false, introAnimationBlocking: false });
  assert.equal(entry.fromCloud({ introAnimationEnabled: false, introAnimationBlocking: true }), 'off');
  assert.equal(entry.fromCloud({ introAnimationEnabled: true, introAnimationBlocking: true }), 'blocking');
  assert.equal(entry.fromCloud({ introAnimationEnabled: true, introAnimationBlocking: false }), 'non-blocking');
  assert.equal(entry.fromCloud({}), undefined);
  /* The server's first byte depends on the mode, so the engine re-mirrors its cookie from storage
     on every start; only 阻塞 and 关闭 need one, the default is the cookie's absence. */
  assert.equal(entry.cookie, 'entranceMotion');
});

test('mascot id and desktop/mobile sizes read and sync canonical keys', () => {
  const f = fixture({
    picpony_mascot_id: '2',
    picpony_mascot_size_desktop: 'large',
    picpony_mascot_size_mobile: 'small',
  });
  assert.equal(f.entry('mascotId').read(), '2');
  assert.equal(f.entry('mascotSizeDesktop').read(), 'large');
  assert.equal(f.entry('mascotSizeMobile').read(), 'small');
  assert.equal(f.entry('mascotSizeMobile').fromCloud({ mascotSizeMobile: 'medium' }), 'medium');
  assert.equal(f.entry('mascotSizeMobile').fromCloud({ mascotSize: 'xlarge' }), undefined);
});
