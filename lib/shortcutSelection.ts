import { tagTerm } from './api/tagGroups';
import { splitQueryTerms } from './searchQuery';
import { fillSearchTags } from './searchShortcuts';

export type ShortcutSelection = {
  text: string;
  has: (tags: readonly string[]) => boolean;
  /** Group undo can retract only group additions, never typed or individually picked tags. */
  inserted: ReadonlySet<string>;
  groups: ReadonlyMap<string, readonly string[]>;
};

/** Key bare and quoted spellings alike, without treating punctuation inside a tag as query syntax. */
function tagKey(tag: string) {
  const name = tag.trim().toLowerCase();
  const term = tagTerm(name);
  return term === name ? `"${name}"` : term;
}

const termKey = (term: string) => (term.startsWith('"') ? term.toLowerCase() : tagKey(term));

export function shortcutSelection(text: string, previous?: ShortcutSelection): ShortcutSelection {
  if (text === previous?.text) return previous;
  const present = new Set(splitQueryTerms(text).map(termKey));
  const has = (tags: readonly string[]) => tags.length > 0 && tags.every((tag) => present.has(tagKey(tag)));

  // Once the last group owning an insertion is broken, the surviving term belongs to the draft.
  const groups = new Map([...(previous?.groups ?? [])].filter(([, tags]) => has(tags)));
  const inserted = new Set<string>();
  for (const tags of groups.values()) {
    for (const tag of tags) {
      const term = tagKey(tag);
      if (previous?.inserted.has(term)) inserted.add(term);
    }
  }
  return { text, has, inserted, groups };
}

export function toggleShortcut(
  selection: ShortcutSelection,
  key: string,
  tags: readonly string[],
): { selection: ShortcutSelection; prefix: string; added: string[] } {
  const group = key.startsWith('group:');
  if (!selection.has(tags)) {
    const { text, prefix, added } = fillSearchTags(selection.text, tags);
    const next = shortcutSelection(text, selection);
    // An unfinished quote or group can swallow the separator. Never append inside it.
    if (!next.has(tags)) return { selection, prefix: '', added: [] };
    if (!group) return { selection: next, prefix, added };
    const groups = new Map(next.groups).set(key, tags);
    const inserted = new Set([...next.inserted, ...added.map(termKey)]);
    return { selection: { ...next, groups, inserted }, prefix, added };
  }

  const remove = new Set(tags.map(tagKey));
  const groups = new Map(selection.groups);
  if (group) {
    // A manually complete group toggles as a whole. An explicit pick undoes just its contribution.
    if (groups.delete(key)) {
      for (const term of remove) if (!selection.inserted.has(term)) remove.delete(term);
    }
    for (const other of groups.values()) {
      for (const tag of other) remove.delete(tagKey(tag));
    }
  }
  const text = splitQueryTerms(selection.text)
    .filter((term) => !remove.has(termKey(term)))
    .join(', ');
  return { selection: shortcutSelection(text, { ...selection, groups }), prefix: '', added: [] };
}
