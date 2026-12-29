import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createReactHarness, findElement, loadTsModule } from '../helpers/vmLoader.mjs';

test('Tag group reactions belong to a press, not a restored or synced selection', async () => {
  const hooks = createReactHarness();
  const events = [];
  let enabled = true;
  let frame;
  const { PinGlyph } = loadTsModule('components/icons/PinGlyph.tsx', {
    overrides: {
      ...hooks.dependencies,
      '@/lib/appearance': { glyphMotion: () => enabled, motionScale: () => 1 },
    },
    globals: {
      requestAnimationFrame(run) {
        frame = run;
        return 1;
      },
      cancelAnimationFrame() {
        frame = undefined;
      },
    },
  });
  const { default: Row } = loadTsModule('app/tag-groups/TagGroupRow.tsx', {
    fallbackProxy: true,
    overrides: {
      ...hooks.dependencies,
      '@/components/icons/PinGlyph': { PinGlyph },
      '@/components/icons/SearchGlyph': { SearchGlyph: 'SearchGlyph' },
      '@/lib/api/tagGroups': { tagGroupQuery: (tags) => tags.join(', ') },
      '@/lib/useIconToss': { useIconToss: (id) => ({ toss: () => events.push(`toss:${id}`) }) },
    },
  });
  const attrs = new Map();
  const cap = { setAttribute: (key, value) => attrs.set(key, value), removeAttribute: (key) => attrs.delete(key) };
  async function render(pinned, tags = ['night'], deleting = false) {
    const result = hooks.render(() => {
      const group = { id: 7, name: '月色', tags };
      const row = Row({ group, ids: [7], pinned, deleting, onPin: (id) => events.push(`pin:${id}`) });
      const [pin, search] = row.props.control.props.children;
      const head = findElement(pin.props.icon.type(pin.props.icon.props), (el) => el.type === 'g');
      head.props.ref.current = { children: [cap] };
      return { pin: pin.props, search: search.props, head: head.props };
    });
    await hooks.effects();
    return result;
  }
  const click = (pin, inert = false) => pin.onClick({ currentTarget: { closest: () => inert } });
  await render(true);
  const { pin, search } = await render(false);
  assert.equal(pin.selectedTone, 'tertiary');
  assert.equal(pin.selected, false);
  assert.equal(search.icon.type, 'SearchGlyph');
  assert.equal(search.href, '/search?q=night');
  click(pin, true);
  assert.equal(frame, undefined);
  assert.deepEqual(events, []);
  click(pin);
  const active = await render(true);
  assert.equal(active.pin.selectedTone, 'tertiary');
  assert.equal(active.pin.selected, true);
  assert.equal(active.head.display, undefined);
  frame(1000);
  frame(1032);
  const travel = Number(/^translate\(0 ([0-9.]+)\)$/.exec(attrs.get('transform'))?.[1]);
  assert.ok(travel > 3 && travel <= 4, 'the cap sinks about halfway down the shaft');
  click(active.pin);
  assert.equal((await render(false)).head.display, 'none', 'the moving cap goes with the toss');
  assert.deepEqual(events, ['pin:7', 'toss:7', 'pin:7']);
  frame(1900);
  assert.equal(attrs.size, 0);
  frame = undefined;
  enabled = false;
  click(pin);
  assert.equal(frame, undefined, 'reduced and off do not move the cap');
  const empty = await render(false, []);
  assert.ok(empty.pin.disabled && empty.search.disabled);
  assert.equal((await render(true, [])).pin.disabled, false, 'a group emptied since pinning can still be removed');
  const leaving = await render(true, ['night'], true);
  assert.ok(leaving.pin.disabled && leaving.search.disabled);
  hooks.dispose();
});
