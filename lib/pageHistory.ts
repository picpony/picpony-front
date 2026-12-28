'use client';

import { randomId } from '@/lib/utils';

const PAGE_KEY = '__picponyPage';

type NavigationLike = { currentEntry?: { key?: string } | null };

function navigationKey() {
  return (window as unknown as { navigation?: NavigationLike }).navigation?.currentEntry?.key;
}

/** Same-URL screen pages need distinct slots even in engines without the Navigation API.
 * Only an opaque identifier goes into history, never a screen key, token or filter. */
export function pageEntryKey(): string | undefined {
  if (typeof window === 'undefined') return;
  const key = navigationKey() ?? window.history.state?.[PAGE_KEY];
  return typeof key === 'string' ? key : undefined;
}

/** A run of manual turns. Tab and overlay entries are not part of it. */
const runs = new Map<string, { root: string; depth: number }>();
export function samePageRun(from: string, to: string): boolean {
  return from !== to && runs.has(from) && runs.get(from)?.root === runs.get(to)?.root;
}

/** The shell saves the outgoing offset before Pagination starts its scroll. */
type TurnListener = (before: string, after: string) => void;
let onTurn: TurnListener | null = null;
export function observePageTurns(listener: TurnListener) {
  onTurn = listener;
  return () => {
    if (onTurn === listener) onTurn = null;
  };
}

/** A new list (e.g. the forum tab) or another page of the current list. */
export function pushListEntry(href?: string) {
  // Let Next copy its router tree; passing __NA with a new URL bypasses useSearchParams.
  const state = navigationKey() ? null : { [PAGE_KEY]: randomId() };
  if (href) window.history.pushState(state, '', href);
  else window.history.pushState(state, '');
  return pageEntryKey();
}

/** An explicit turn only. Omitting the URL keeps a session-only list out of the address. */
export function pushPageEntry(href?: string) {
  const { history } = window;
  let before = pageEntryKey();
  if (!before) {
    before = randomId();
    history.replaceState({ ...history.state, [PAGE_KEY]: before }, '');
  }
  const after = pushListEntry(href);
  if (!after || after === before) return;
  const run = runs.get(before) ?? { root: before, depth: 0 };
  runs.set(before, run);
  runs.set(after, { root: run.root, depth: run.depth + 1 });
  onTurn?.(before, after);
  return { before, after };
}

/** The first entry of the visit and the number of manual turns above it. */
export function currentPageRun() {
  const key = pageEntryKey();
  return (key && runs.get(key)) || { root: key, depth: 0 };
}

/** Preserve custom state on an in-place correction without suppressing Next's URL update. */
export function replaceListUrl(href: string) {
  const own: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(window.history.state ?? {})) {
    if (key !== '__NA' && key !== '_N' && key !== '__PRIVATE_NEXTJS_INTERNALS_TREE') own[key] = value;
  }
  window.history.replaceState(own, '', href);
}

/** Addressable lists keep their other parameters. A pager leaves a targeted reply behind;
 * resolving the target itself keeps its fragment and only corrects the current entry. */
export function writePageUrl(
  route: string,
  page: number,
  mode: 'push' | 'replace',
  { view, keepHash = false }: { view?: string | null; keepHash?: boolean } = {},
) {
  const { pathname, search, hash } = window.location;
  if (pathname !== route || !Number.isSafeInteger(page) || page < 1) return;
  const params = new URLSearchParams(search);
  if (view === null) params.delete('view');
  else if (view !== undefined) params.set('view', view);
  if (page > 1) params.set('page', String(page));
  else params.delete('page');
  const query = params.toString();
  const href = `${route}${query ? `?${query}` : ''}${keepHash ? hash : ''}`;
  if (href === `${pathname}${search}${hash}`) return;
  if (mode === 'push') pushPageEntry(href);
  else replaceListUrl(href);
  if (hash && !keepHash) window.dispatchEvent(new Event('hashchange'));
}
