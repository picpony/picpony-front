/**
 * Typed tag text, as Derpibooru tag names — shared by every field that collects tags (a block
 * group, a tag group, an upload). Plain module: the tests import it.
 *
 * A Derpibooru tag is lower case, single-spaced, and never begins with a search operator; a comma
 * is never part of one (it is the list separator in every tag field Derpibooru has), so a comma
 * typed or pasted into the field separates tags here too — 「pony, cute, safe」 is three.
 */

/** One typed tag as a tag name, or `''` when nothing is left of it. */
export function normalizeTag(text: string): string {
  return text
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^["'“”‘’]+|["'“”‘’]+$/g, '')
    .replace(/^[-!~]+/, '')
    .trim()
    .toLowerCase();
}

const ARTIST_PREFIX = /^(?:artist\s*[:：]\s*)+/i;

/** An explicit namespace (such as oc:) always wins over a namesake in the glossary. */
export function isArtistTag(tag: string, category?: string): boolean {
  return ARTIST_PREFIX.test(tag.trimStart()) || (category === 'artist' && !/[:：]/.test(tag));
}

/** Accept either a bare credit or a pasted tag, but never create an empty artist. */
export function artistTag(value: string): string {
  const name = normalizeTag(value).replace(ARTIST_PREFIX, '');
  return name ? `artist:${name}` : '';
}

/** A pick replaces the last fragment, not the last unique name in a pasted run. */
export function splitTags(text: string, { beforeLast = false } = {}): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const parts = text.split(/[,，、\n]/);
  if (beforeLast) parts.pop();
  for (const part of parts) {
    const tag = normalizeTag(part);
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    out.push(tag);
  }
  return out;
}

/** The term the dictionary is asked about: two characters of Latin text, or one of Chinese. */
export function lookupTerm(text: string): string {
  const parts = text.split(/[,，、\n]/);
  const last = normalizeTag(parts[parts.length - 1] ?? '')
    .replace(/["()[\]{}*]/g, '')
    .trim();
  return last.length >= 2 || /[㐀-鿿]/.test(last) ? last : '';
}
