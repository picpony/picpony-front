import { SITE_HOSTS } from '@/lib/constants';
import { PONY_EMOJI, type PonyEmoji } from '@/lib/generated/emoji';
import { parseShare, shareSummary } from '@/lib/api/messages';
import { inAppHref, isAppPath } from '@/lib/richTextLinks';
import { decodeSanitizedText, stripTruncatedSanitizedEntity } from '@/lib/sanitizedText';

/*
 * What a message's text *is*, as tokens — pure, so it can be tested without a DOM.
 *
 * **A direct message is plain text** (coordinator call C10): line breaks kept, links made
 * clickable, `$emoji_<name>$` markers drawn as the picture — no Markdown. It was parsed as
 * Markdown, so a line starting `1. ` became a list, a `#` a heading and three lines one line.
 */

export type MessageToken =
  | { type: 'text'; text: string }
  | { type: 'emoji'; emoji: PonyEmoji }
  | { type: 'link'; text: string; href: string; internal: boolean };

export const EMOJI_BY_NAME: ReadonlyMap<string, PonyEmoji> = new Map(PONY_EMOJI.map((emoji) => [emoji.name, emoji]));

/** A `$emoji_<name>$` marker. Capturing, so a split keeps the markers as their own pieces. */
const EMOJI_MARKER = /(\$emoji_[a-zA-Z0-9_]+\$)/;
const EMOJI_NAME = /^\$emoji_([a-zA-Z0-9_]+)\$$/;

/** The picture a marker stands for, or `null` for text that only looks like one. */
export function emojiOfMarker(marker: string): PonyEmoji | null {
  const match = EMOJI_NAME.exec(marker);
  return match ? (EMOJI_BY_NAME.get(match[1]) ?? null) : null;
}

export function emojiMarker(name: string): string {
  return `$emoji_${name}$`;
}

// ---------------------------------------------------------------------------
// Links
// ---------------------------------------------------------------------------

/**
 * A URL in running text ends at whitespace, a quote, an angle bracket or Chinese punctuation —
 * 「地址：https://dev.picpony.top/，测试前端…」 is the shape the notices are written in.
 */
const URL_SOURCE = String.raw`[Hh][Tt][Tt][Pp][Ss]?:\/\/[^\s<>"'\x60，。！？、；：（）【】《》「」『』]+`;
const URL_IN_TEXT = new RegExp(URL_SOURCE, 'g');

/**
 * Canonical bare in-app paths written by server-generated notifications:
 * `/forum/<id>(#reply-<id>)?`, `/pic/<id>(#comment-<id>)?`, `/subscriptions(/<tag>)?`,
 * `/user/<id>`, and `/favorites/(shared/<owner>/<folder>|privacy/<owner>)`.
 *
 * The lookbehind rejects ASCII word/path/host continuations (`1/2`, `a/b`, `foo/forum/1`,
 * `example.com/pic/1`, `//pic/1`, `/api/forum/1`) while allowing whitespace, start-of-string,
 * Chinese prose and delimiters (`前往/subscriptions查看`, `查看：/forum/42#reply-9`, `(/pic/12)`).
 */
const CANONICAL_APP_PATH_BODY = String.raw`\/(?:forum\/\d+(?:#reply-\d+)?|pic\/\d+(?:#comment-\d+)?|subscriptions(?:\/[A-Za-z0-9._~%!$&'()*+,;=:@-]+)?|user\/\d+|favorites\/(?:shared\/\d+\/\d+|privacy\/\d+))`;
const CANONICAL_APP_PATH = new RegExp(`^${CANONICAL_APP_PATH_BODY}$`);
const APP_PATH_IN_TEXT_SOURCE = String.raw`(?<![A-Za-z0-9_./\\:-])${CANONICAL_APP_PATH_BODY}(?![A-Za-z0-9_/#-])`;
const URL_OR_APP_PATH = new RegExp(`${URL_SOURCE}|${APP_PATH_IN_TEXT_SOURCE}`, 'g');

/** ASCII punctuation that ends a sentence rather than the URL. */
const TRAILING = /[.,!?;:'"\]}]$/;

/**
 * A URL without the punctuation the sentence put after it. A closing parenthesis is the URL's
 * own while it closes one the URL opened (a Wikipedia title), and the sentence's otherwise.
 */
function trimUrl(candidate: string): string {
  let url = candidate;
  while (url) {
    if (url.endsWith(')')) {
      const opened = url.split('(').length - 1;
      const closed = url.split(')').length - 1;
      if (closed <= opened) break;
    } else if (!TRAILING.test(url)) {
      break;
    }
    url = url.slice(0, -1);
  }
  return url;
}

const DERPI_IMAGE = /^(?:www\.)?(?:derpibooru|trixiebooru)\.org$/i;

/**
 * Where a typed URL should go. A PicPony app route opens in the app (sharing `SITE_HOSTS` and
 * `isAppPath` / `inAppHref` with rich text); so does a Derpibooru picture, which this site
 * mirrors. Non-app handlers (`/api/...`, `/s/...`) and anything else stay external.
 * `null` for anything that is not an http(s) URL.
 */
export function resolveLink(raw: string, origin?: string): { href: string; internal: boolean } | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  const sameSite = SITE_HOSTS.has(url.hostname) || (origin !== undefined && url.origin === origin);
  if (sameSite && isAppPath(url.pathname) && inAppHref(url.href, origin) !== null) {
    const pathname = url.pathname.replace(/\/+$/, '') || '/';
    return { href: `${pathname}${url.search}${url.hash}`, internal: true };
  }
  const derpi = DERPI_IMAGE.test(url.hostname) ? /^\/(?:images\/)?(\d+)\/?$/.exec(url.pathname) : null;
  if (derpi) return { href: `/pic/${derpi[1]}`, internal: true };
  return { href: url.href, internal: false };
}

/** Validates a matched bare notification path through both our canonical route list and `inAppHref`. */
function resolveAppPath(candidate: string): { href: string; internal: true } | null {
  if (!CANONICAL_APP_PATH.test(candidate)) return null;
  const href = inAppHref(candidate);
  if (!href) return null;
  return { href, internal: true };
}

/** Where a share card's picture may come from: Derpibooru's own image hosts. */
const SHARE_THUMB_HOSTS = /^(?:[a-z0-9-]+\.)*(?:derpicdn\.net|derpibooru\.org|trixiebooru\.org)$/i;

/**
 * The picture a share card may draw, or `''` for none (the card then shows its placeholder).
 *
 * The thumbnail rides in the message itself (`[image_share:<id>:<url>]`), so it is whatever the
 * sender wrote — a sender could otherwise make every reader's browser fetch an address of their
 * choosing the moment the conversation opened (review P4-F7). A real card's picture is a
 * Derpibooru rendition of the shared picture (`shareThumbUrl`), so only those hosts are drawn.
 */
export function shareThumbSrc(url: string): string {
  const raw = url.trim();
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' &&
      !parsed.username &&
      !parsed.password &&
      SHARE_THUMB_HOSTS.test(parsed.hostname)
      ? parsed.href
      : '';
  } catch {
    return '';
  }
}

/** Plain text into text and link tokens. Pass `{ allowAppPaths: true }` for server notifications. */
export function linkify(text: string, origin?: string, options?: { allowAppPaths?: boolean }): MessageToken[] {
  if (!text) return [];
  const pattern = options?.allowAppPaths ? URL_OR_APP_PATH : URL_IN_TEXT;
  const tokens: MessageToken[] = [];
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    const candidate = trimUrl(match[0]);
    const start = match.index ?? 0;
    const link = candidate.startsWith('/') ? resolveAppPath(candidate) : resolveLink(candidate, origin);
    if (!link) continue;
    if (start > last) tokens.push({ type: 'text', text: text.slice(last, start) });
    tokens.push({ type: 'link', text: candidate, href: link.href, internal: link.internal });
    last = start + candidate.length;
  }
  if (last < text.length) tokens.push({ type: 'text', text: text.slice(last) });
  return tokens;
}

/** A notification's body: full URLs and canonical bare in-app paths made clickable. */
export function notificationTokens(content: string, origin?: string): MessageToken[] {
  return linkify(content, origin, { allowAppPaths: true });
}

/** An mdast node, as far as the linkifier reads one. */
interface MarkdownNode {
  type: string;
  value?: string;
  children?: MarkdownNode[];
}

/**
 * A remark plugin for a notification's Markdown body: the URLs and canonical in-app paths of its
 * running text become links — what `notificationTokens` finds — so 「/forum/100#reply-55」 stays
 * clickable now that the body is Markdown. Text already inside a link is left alone.
 */
export function remarkNotificationLinks() {
  const walk = (node: MarkdownNode) => {
    if (node.type === 'link' || !node.children) return;
    node.children = node.children.flatMap((child) => {
      if (child.type !== 'text') {
        walk(child);
        return [child];
      }
      return notificationTokens(child.value ?? '').map((token) =>
        token.type === 'link'
          ? { type: 'link', url: token.href, children: [{ type: 'text', value: token.text }] }
          : { type: 'text', value: 'text' in token ? token.text : '' },
      );
    });
  };
  return (tree: MarkdownNode) => walk(tree);
}

/** Text into text, emoji and link tokens. */
function plainTokens(text: string, origin?: string): MessageToken[] {
  const tokens: MessageToken[] = [];
  for (const piece of text.split(EMOJI_MARKER)) {
    if (!piece) continue;
    const emoji = emojiOfMarker(piece);
    if (emoji) tokens.push({ type: 'emoji', emoji });
    else tokens.push(...linkify(piece, origin));
  }
  return mergeText(tokens);
}

/** Adjacent text tokens as one, so a renderer never splits a run of prose. */
function mergeText(tokens: MessageToken[]): MessageToken[] {
  const out: MessageToken[] = [];
  for (const token of tokens) {
    const previous = out[out.length - 1];
    if (token.type === 'text' && previous?.type === 'text') previous.text += token.text;
    else out.push(token.type === 'text' ? { ...token } : token);
  }
  return out;
}

// ---------------------------------------------------------------------------
// What callers use
// ---------------------------------------------------------------------------

/** A message's body, as the bubble draws it. (A share card is recognised before this.) */
export function messageTokens(content: string, origin?: string): MessageToken[] {
  if (!content) return [];
  /* The backend stores a message through its HTML sanitizer, `&`/`<`/`>` as entities: decoded once. */
  return plainTokens(decodeSanitizedText(content), origin);
}

/** A message as one line — a contact row's preview: cards as their summary. */
export function messagePreview(content: string): string {
  if (!content) return '';
  const share = parseShare(content);
  if (share) return shareSummary(share);
  return messageTokens(content)
    .map((token) => {
      switch (token.type) {
        case 'text':
          return token.text;
        case 'emoji':
          return `[${token.emoji.label}]`;
        case 'link':
          return token.text;
      }
    })
    .join('')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Share cards by their opening, for a preview cut before the card's closing bracket. */
const SHARE_OPENINGS: readonly [string, string][] = [
  ['[image_share:', '[图片]'],
  ['[fave_folder_share:', '[收藏夹]'],
  ['[privacy_space_share:', '[隐私空间]'],
];

/**
 * A contact row's line from the start of the newest message (`/me/contacts` sends at most 120
 * characters, `truncated` when it cut). A cut text can end inside what the full one spells out:
 * a share card (whose thumbnail address alone is longer than the cut), an emoji (`$emoji_…$`),
 * a `[…]` marker, or a sanitizer entity (`&am`). Those tails are named or dropped before the
 * usual preview, and a cut line ends in an ellipsis.
 */
export function contactPreview(preview: string, truncated = false): string {
  if (!truncated) return messagePreview(preview);
  const start = preview.trimStart();
  const card = SHARE_OPENINGS.find(([opening]) => start.startsWith(opening));
  if (card) return card[1];
  const text = stripTruncatedSanitizedEntity(preview)
    .replace(/\$emoji_[^$\s]*$/, '')
    .replace(/\[[^\]]*$/, '');
  const line = messagePreview(text);
  return line ? `${line}…` : '';
}
