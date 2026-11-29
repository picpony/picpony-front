/**
 * Links inside rendered posts and comments: which stay in the app, and where they lead.
 *
 * A link into PicPony navigates in place, like every other link in the app; one elsewhere opens
 * beside it. Every link used to open a new tab, so a thread linking another thread left the
 * reader with two copies of the app.
 */

import { SITE_HOSTS, SITE_ORIGIN } from './constants';

/** Non-app routes (API/short-link handlers, Next internals, static PWA/companion assets). */
const NON_APP_PATH =
  /^\/(?:api(?:[/.?#]|$)|(?:s|_next|companions|sw\.js|offline\.html|manifest\.webmanifest)(?:[/?#]|$))/i;

/** A path the app renders, as opposed to route handlers and static assets. */
export function isAppPath(path: string): boolean {
  return path.startsWith('/') && !NON_APP_PATH.test(path);
}

/**
 * Whether a link belongs to the app — **deterministic**, so the server's HTML and the browser's
 * agree on it (the answer decides an attribute). Root-relative, or on the site's own host.
 */
export function isInternalHref(href: string): boolean {
  /* Resolved the way the browser will resolve it, never judged by its first characters: the URL
     parser reads `\` as `/` and drops tabs and newlines, so `/\evil.example` and `/\t/evil.example`
     are protocol-relative links to another host. A prefix test called them internal, and the
     renderer then left off `target` and `rel` — a same-tab navigation off the site, with
     `window.opener` and the referrer intact (review P2-F5). A relative href resolves against the
     site's own origin, so the answer stays deterministic between server and browser. */
  /* A document-relative href (`foo`, `../x`) depends on the page it sits on: never internal. */
  if (!href.startsWith('/') && !/^[a-z][a-z0-9+.-]*:/i.test(href)) return false;
  try {
    const url = new URL(href, SITE_ORIGIN);
    return /^https?:$/.test(url.protocol) && SITE_HOSTS.has(url.hostname) && isAppPath(url.pathname);
  } catch {
    return false;
  }
}

/**
 * The route a link leads to inside the app, or `null` to let the browser follow it.
 *
 * `origin` is the page's own, read at the event — a link to the origin the app happens to be
 * served from counts as internal there, which `isInternalHref` cannot know on the server.
 */
export function inAppHref(href: string, origin?: string): string | null {
  let url: URL;
  try {
    url = new URL(href, origin ?? SITE_ORIGIN);
  } catch {
    return null;
  }
  if (!/^https?:$/.test(url.protocol)) return null;
  const own = SITE_HOSTS.has(url.hostname) || (origin !== undefined && url.origin === origin);
  if (!own || !isAppPath(url.pathname)) return null;
  return `${url.pathname}${url.search}${url.hash}`;
}

/** A click the browser should keep: another button, a modifier, a new-tab gesture. */
export function isPlainActivation(event: {
  button: number;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}): boolean {
  return event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
}
