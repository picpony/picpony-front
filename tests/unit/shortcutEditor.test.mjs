import assert from 'node:assert/strict';
import { test } from 'node:test';
import { requireTypeStripping } from '../../scripts/lib/tsResolve.mjs';
import { plain } from '../helpers/env.mjs';
import { createReactHarness, findElement, loadTsModule } from '../helpers/vmLoader.mjs';

requireTypeStripping('shortcutEditor.test');
const folders = await import('@/lib/quickTagFolders');

// Another tab edits the collection while the prompt or confirmation is open.
async function edit(action, synced, input = 'new') {
  const hooks = createReactHarness();
  const dialog = Promise.withResolvers();
  const changes = [];
  const messages = [];
  const { ShortcutOptions, FolderActions } = loadTsModule('app/search/ShortcutEditor.tsx', {
    fallbackProxy: true,
    overrides: {
      ...hooks.dependencies,
      '@/lib/quickTagFolders': folders,
      '@/components/Toast': { showToast: (message, tone) => messages.push({ message, tone }) },
      '@/components/ConfirmDialog': {
        usePrompt: () => ({ prompt: () => dialog.promise }),
        useConfirm: () => ({ confirm: () => dialog.promise }),
      },
    },
  });
  const active = { name: 'old', tags: ['moon'] };
  let current = [active];
  const quick = {
    folders: current,
    save(patch) {
      const live = { folders: current, order: ['tag:moon', 'tag:sun', 'tag:sky', 'group:1'] };
      const update = typeof patch === 'function' ? patch(live) : patch;
      current = update.folders ?? current;
      return true;
    },
  };
  const onChange = (name) => changes.push(name);
  const tree = hooks.render(() =>
    action === 'create' || action === 'move'
      ? FolderActions({ quick, marked: ['tag:moon'], onChange })
      : ShortcutOptions({ quick, active, editing: true, onChange }),
  );
  const menu = findElement(tree, (el) => el.props?.onSelect).props;
  if (action === 'move') {
    current = synced;
    menu.onSelect(input);
  } else {
    menu.onSelect(action === 'create' ? '' : action);
    current = synced;
  }
  dialog.resolve(action === 'delete' ? true : input);
  await hooks.effects();
  return { saved: plain(current), changes, messages };
}

const updated = { name: 'old', tags: ['sun'], groupIds: [1] };
const other = { name: 'other', tags: ['moon'] };

test('rename and delete apply to the live folder without reverting concurrent changes', async () => {
  const renamed = await edit('rename', [other, updated]);
  assert.deepEqual(renamed.saved, [other, { ...updated, name: 'new' }]);
  assert.deepEqual(renamed.changes, ['new']);
  const deleted = await edit('delete', [other, updated]);
  assert.deepEqual(deleted.saved, [other]);
  assert.deepEqual(deleted.changes, [folders.ALL]);
});

test('creating a folder files the selection without losing a concurrent folder or its contents', async () => {
  const result = await edit('create', [updated, { name: 'other', tags: ['moon', 'sky'] }]);
  assert.deepEqual(result.saved, [updated, { name: 'other', tags: ['sky'] }, { name: 'new', tags: ['moon'] }]);
  assert.deepEqual(result.changes, ['new']);
});

test('a batch move uses the latest membership and reports success only for a live destination', async () => {
  const result = await edit('move', [updated, other], 'old');
  assert.deepEqual(result.saved, [
    { ...updated, tags: ['sun', 'moon'] },
    { ...other, tags: [] },
  ]);
  assert.deepEqual(result.changes, ['old']);
  assert.equal(result.messages[0].tone, 'success');
});

test('a missing source, a new name collision or a full collection does not change the view', async () => {
  const full = Array.from({ length: folders.MAX_QUICK_FOLDERS }, (_, i) => ({ name: String(i), tags: [] }));
  for (const [action, latest, input] of [
    ['move', [other], 'old'],
    ['rename', [other]],
    ['delete', [other]],
    ['rename', [updated, other], 'OTHER'],
    ['create', [updated, other], 'OTHER'],
    ['create', full],
  ]) {
    const result = await edit(action, latest, input);
    assert.deepEqual(result.saved, latest);
    assert.deepEqual(result.changes, []);
    assert.deepEqual(
      result.messages.map(({ tone }) => tone),
      ['info'],
    );
  }
});
