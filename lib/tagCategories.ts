/**
 * The one map from a tag category to the colour that represents it — this file is
 * the only thing allowed to pick an accent hue for a category (the accent scale is
 * categorical, not semantic), so a category means one colour on every screen. Two
 * vocabularies feed in, Derpibooru's tag API (`character`, `species`, `origin`,
 * `content-official`, …) and the autocomplete endpoint's own names (`artist`, `oc`,
 * `content_official`, …), both keyed here and normalised through `tagCategory()`.
 *
 * `general` is deliberately uncoloured: it is the default category and by far the
 * largest, so colouring it would tint most of every tag cloud and leave the genuinely
 * distinct categories with nothing to stand out against.
 */
export const ACCENT_HUES = [
  'red',
  'orange',
  'yellow',
  'green',
  'teal',
  'blue',
  'indigo',
  'purple',
  'iris',
  'slate',
  'lime',
  'jade',
  'glacier',
  'honey',
  'copper',
] as const;
export type AccentHue = (typeof ACCENT_HUES)[number];

export interface TagCategory {
  label: string;
  /** `null` renders as the neutral surface chip. */
  hue: AccentHue | null;
  /** Stable position in the detail list. Individual ratings occupy the first seven buckets. */
  order: number;
}

const CATEGORIES: Record<string, TagCategory> = {
  rating: { label: '分级', hue: 'red', order: 7 },
  artist: { label: '艺术家', hue: 'blue', order: 8 },
  oc: { label: 'OC', hue: 'iris', order: 9 },
  character: { label: '角色', hue: 'slate', order: 10 },
  species: { label: '种族', hue: 'lime', order: 11 },
  origin: { label: '来源', hue: 'jade', order: 12 },
  'content-official': { label: '官方内容', hue: 'glacier', order: 13 },
  'content-fanmade': { label: '同人内容', hue: 'honey', order: 14 },
  error: { label: '错误', hue: 'copper', order: 15 },
  general: { label: '常规', hue: null, order: 16 },
};

const NEUTRAL: TagCategory = { ...CATEGORIES.general, label: '其他' };

/** Ratings have their own progression within the category. */
const RATINGS: Record<string, { rank: number; hue: AccentHue }> = {
  safe: { rank: 0, hue: 'green' },
  suggestive: { rank: 1, hue: 'yellow' },
  questionable: { rank: 2, hue: 'orange' },
  explicit: { rank: 3, hue: 'red' },
  'semi-grimdark': { rank: 4, hue: 'indigo' },
  grimdark: { rank: 5, hue: 'purple' },
  grotesque: { rank: 6, hue: 'red' },
};

export function isRatingTag(tag: string): boolean {
  return Object.hasOwn(RATINGS, tag.trim().toLowerCase());
}

function categoryOf(name: string | undefined | null): TagCategory | undefined {
  if (typeof name !== 'string') return undefined;
  const key = name.trim().toLowerCase().replace(/_/g, '-');
  return Object.hasOwn(CATEGORIES, key) ? CATEGORIES[key] : undefined;
}

/** The glossary looks up bare names, so an explicit namespace wins over a namesake’s category. */
export function tagCategory(name: string | undefined | null, tag = ''): TagCategory {
  const key = tag.toLowerCase();
  if (Object.hasOwn(RATINGS, key)) {
    const { hue, rank } = RATINGS[key];
    return { label: CATEGORIES.rating.label, hue, order: rank };
  }
  const colon = tag.indexOf(':');
  const namespace = colon > 0 ? categoryOf(tag.slice(0, colon)) : undefined;
  return namespace ?? categoryOf(name) ?? NEUTRAL;
}

/** Leave neutral tags to the host chip or badge, including its selection and ripple treatments. */
export function tagChipColors(tag: string, category?: string | null): string | undefined {
  const { hue } = tagCategory(category, tag);
  return hue ? `bg-accent-${hue} text-on-accent-${hue}` : undefined;
}

/** A category mark, independent of any specific tag. */
export function tagCategoryChip(name: string | undefined | null): string {
  return tagChipColors('', name) ?? 'bg-surface-container-high text-on-surface-variant';
}

/**
 * Background for a small solid indicator (the dots in the search
 * autocomplete). Uses the ink tone rather than the container: at 8px a
 * container-weight fill is invisible against the surface it sits on.
 */
export function tagCategoryDot(name: string | undefined | null, tag?: string): string {
  const { hue } = tagCategory(name, tag);
  return hue ? `bg-on-accent-${hue}` : 'bg-outline';
}

/*
 * The two helpers above build their class names by interpolating a hue, which
 * Tailwind's source scanner cannot follow; `@source inline(...)` at the top of
 * app/globals.css keeps the generated utilities alive.
 */
