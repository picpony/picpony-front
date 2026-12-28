/**
 * README showcase cards: captures live desktop and mobile views from the built Next.js app
 * (`.next`) and composes `assets/readme/showcase.webp` (2400×1320), `detail.webp` (2400×1520)
 * and `themes.webp` (2400×1660).
 *
 * Prerequisites:
 *   Run `bun run build` first so `.next/BUILD_ID` exists.
 *
 * Usage:
 *   bun run readme:screenshots [--featured=<id>] [--no-cache]
 *
 * Options:
 *   --featured=<id>  Override the `近日推荐` featured Derpibooru image ID (default: 3862014).
 *   --no-cache       Re-fetch Derpibooru metadata, media and tag translations instead of
 *                    reusing cached files in `<os.tmpdir()>/picpony-readme-cache`.
 *   -h, --help       Show this usage summary.
 *
 * Theme primary/onPrimary colours and surface tones are read directly from
 * `lib/generated/themeColors.ts`, `app/globals.css` and `app/theme-palettes.css`, so palette
 * updates stay automatically in sync without hand-copied hex literals.
 */
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import sharp from 'sharp';
import { launchCdpBrowser } from '../lib/cdpHarness.mjs';
import { stubFor } from '../lib/fixtures.mjs';
import { assertNextBuild, startFixtureUpstream, startNextServer } from '../lib/nextServer.mjs';
import { REPO_ROOT, requireTypeStripping, resolveRepoPath } from '../lib/tsResolve.mjs';

requireTypeStripping('readme:screenshots');

const { PALETTES, SKY_PHASES } = await import('@/lib/generated/themeColors.ts');

const DEFAULT_FEATURED_ID = 3862014;
const USER_AGENT = 'PicPony/1.0';
const DERPI_API_ORIGINS = ['https://derpibooru.org', 'https://trixiebooru.org'];
const DICTIONARY_TRANSLATIONS_URL = 'https://api.picpony.top/api/v1/dictionary/translations';
const CACHE_DIR = path.join(tmpdir(), 'picpony-readme-cache');
const OUTPUT_DIR = resolveRepoPath('assets', 'readme');
const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'];
const FETCH_CONCURRENCY = 4;
const FULL_FEATURED_MAX_BYTES = 3_500_000;

/** Curated gallery feed IDs: first row forms a balanced masonry silhouette; rest populate detail & themes. */
const CURATED_FEED_IDS = [
  3890762, 3865489, 3412182, 3264043, 2973611, 3849178, 1798029, 702641, 2513219, 3041286, 993609, 2576189, 2081624,
  2134998, 3824473, 2465238,
];

const DETAIL_SHOT_IDS = {
  desktop: 3890762,
  mobileLeft: 2576189,
  mobileRight: 2513219,
};

const THEME_PHONES = [
  {
    name: 'theme-twilight',
    imageId: 2973611,
    palette: 'twilight',
    dark: false,
    left: 38,
    top: 300,
    width: 202,
    height: 444,
    captureHeight: 854,
    bezel: 7,
    radius: 34,
    zIndex: 10,
  },
  {
    name: 'theme-fluttershy',
    imageId: 3264043,
    palette: 'fluttershy',
    dark: false,
    left: 260,
    top: 276,
    width: 202,
    height: 444,
    captureHeight: 854,
    bezel: 7,
    radius: 34,
    zIndex: 15,
  },
  {
    name: 'theme-rarity-dark',
    imageId: 3041286,
    palette: 'rarity',
    dark: true,
    left: 482,
    top: 248,
    width: 236,
    height: 530,
    captureHeight: 874,
    bezel: 8,
    radius: 40,
    zIndex: 25,
    shadow: '0 28px 64px rgba(42, 21, 25, 0.28), 0 8px 20px rgba(42, 21, 25, 0.16)',
  },
  {
    name: 'theme-lyra',
    imageId: 3412182,
    palette: 'lyra',
    dark: false,
    left: 738,
    top: 276,
    width: 202,
    height: 444,
    captureHeight: 854,
    bezel: 7,
    radius: 34,
    zIndex: 15,
  },
  {
    name: 'theme-rainbow',
    imageId: 3865489,
    palette: 'rainbow',
    dark: false,
    left: 960,
    top: 300,
    width: 202,
    height: 444,
    captureHeight: 854,
    bezel: 7,
    radius: 34,
    zIndex: 10,
  },
];

const SHOWCASE_CARD = { width: 1200, height: 660 };
const SHOWCASE_PHONE = {
  left: 882,
  top: 124,
  width: 260,
  height: 590,
  cardHeight: SHOWCASE_CARD.height,
  bezel: 7,
  radius: 40,
  zIndex: 20,
};

const DETAIL_CARD = { width: 1200, height: 760 };
const THEMES_CARD = { width: 1200, height: 830 };

const SWATCH_PALETTE_ORDER = [
  'default',
  'pinkie',
  'twilight',
  'rarity',
  'luna',
  'rainbow',
  'lyra',
  'chrysalis',
  'fluttershy',
  'applejack',
];

const OFFLINE_DICTIONARY_FALLBACK = {
  translations: { safe: '安全' },
  categories: {
    safe: 'rating',
    pony: 'species',
    alicorn: 'species',
    unicorn: 'species',
    pegasus: 'species',
    'earth pony': 'species',
    applejack: 'character',
    fluttershy: 'character',
    'pinkie pie': 'character',
    'rainbow dash': 'character',
    rarity: 'character',
    'twilight sparkle': 'character',
    'princess luna': 'character',
    g4: 'content-official',
    solo: 'general',
    cute: 'general',
    female: 'general',
    mare: 'general',
    smiling: 'general',
  },
};

const FONT_STACK =
  "'SF Pro Display', 'Segoe UI Variable Text', 'Segoe UI', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', 'Noto Sans SC', sans-serif";
const STATUS_TIME_FONT =
  "'SF Pro Text', 'SF Pro Display', 'Segoe UI Variable Text', 'Segoe UI', -apple-system, sans-serif";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const snapHalf = (value) => Math.round(value * 2) / 2;

/* ---------------------------------------------------------------------------
 * CLI parsing
 * ------------------------------------------------------------------------ */

function printUsage() {
  console.log(
    [
      'Usage: bun run readme:screenshots [--featured=<id>] [--no-cache]',
      '',
      'Options:',
      `  --featured=<id>  Derpibooru image ID for the 近日推荐 banner (default: ${DEFAULT_FEATURED_ID})`,
      '  --no-cache       Bypass and refresh cached Derpibooru & translation data in OS temp dir',
      '  -h, --help       Show this help message',
    ].join('\n'),
  );
}

function parseFeaturedId(raw) {
  if (!/^\d+$/.test(raw) || Number(raw) <= 0) {
    console.error(`readme:screenshots: invalid --featured ID ${JSON.stringify(raw)} (expected a positive integer)`);
    process.exit(1);
  }
  return Number(raw);
}

function parseCliArgs(argv) {
  let featuredId = DEFAULT_FEATURED_ID;
  let noCache = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      printUsage();
      process.exit(0);
    } else if (arg === '--no-cache') {
      noCache = true;
    } else if (arg === '--featured') {
      const nextValue = argv[i + 1]?.trim();
      if (!nextValue || nextValue.startsWith('--')) {
        console.error('readme:screenshots: --featured requires a positive integer image ID');
        process.exit(1);
      }
      featuredId = parseFeaturedId(nextValue);
      i += 1;
    } else if (arg.startsWith('--featured=')) {
      featuredId = parseFeaturedId(arg.slice('--featured='.length).trim());
    } else {
      console.error(
        `readme:screenshots: unknown option ${JSON.stringify(arg)} (expected --featured=<id>, --no-cache, or --help)`,
      );
      process.exit(1);
    }
  }
  return { featuredId, noCache };
}

/* ---------------------------------------------------------------------------
 * Theme & surface tokens (read live from generated theme authority)
 * ------------------------------------------------------------------------ */

const paletteMap = new Map(PALETTES.map((entry) => [entry.id, entry]));
const skyPhaseMap = new Map(SKY_PHASES.map((entry) => [entry.id, entry]));

function paletteColors(id, scheme = 'light') {
  const entry = paletteMap.get(id);
  if (!entry) throw new Error(`readme:screenshots: unknown palette ${JSON.stringify(id)} in themeColors.ts`);
  return entry[scheme];
}

function skyPrimary(id) {
  const entry = skyPhaseMap.get(id);
  if (!entry) throw new Error(`readme:screenshots: unknown sky phase ${JSON.stringify(id)} in themeColors.ts`);
  return entry.primary;
}

function hexToRgba(hex, alpha) {
  const clean = hex.replace('#', '');
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function readSurfaceTokens() {
  const globalsCss = readFileSync(resolveRepoPath('app', 'globals.css'), 'utf8');
  const palettesCss = readFileSync(resolveRepoPath('app', 'theme-palettes.css'), 'utf8');

  const darkIdx = globalsCss.indexOf('.dark {');
  const lightBlock = darkIdx >= 0 ? globalsCss.slice(0, darkIdx) : globalsCss;
  const darkBlock = darkIdx >= 0 ? globalsCss.slice(darkIdx) : '';

  const surfaces = new Map();
  const extractToken = (block, token) =>
    block.match(new RegExp(`--md-sys-color-${token}:\\s*(#[0-9a-fA-F]{6})\\s*;`))?.[1] ?? null;

  surfaces.set('default:light', extractToken(lightBlock, 'surface') ?? '#fff8f7');
  surfaces.set('default:dark', extractToken(darkBlock, 'surface') ?? '#141218');
  const brandInk = extractToken(lightBlock, 'primary-ink') ?? '#a93d5c';

  const blockRe = /html(\.dark)?\[data-palette='([a-z]+)'\]\s*\{([^}]*)\}/g;
  for (const match of palettesCss.matchAll(blockRe)) {
    const scheme = match[1] ? 'dark' : 'light';
    const id = match[2];
    const surface = extractToken(match[3], 'surface');
    if (surface) surfaces.set(`${id}:${scheme}`, surface);
  }

  return {
    brandInk,
    surfaceOf(paletteId, dark = false) {
      const scheme = dark ? 'dark' : 'light';
      return surfaces.get(`${paletteId}:${scheme}`) ?? surfaces.get(`default:${scheme}`);
    },
  };
}

/* ---------------------------------------------------------------------------
 * Derpibooru & PicPony network helpers with OS temp cache
 * ------------------------------------------------------------------------ */

async function fetchWithRetry(url, init = {}, { retries = 3, timeoutMs = 25_000, label = url } = {}) {
  let lastError = null;
  for (let attempt = 1; attempt <= retries; attempt += 1) {
    try {
      const response = await fetch(url, {
        ...init,
        headers: { 'User-Agent': USER_AGENT, ...(init.headers ?? {}) },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (response.ok) return response;
      const retryable = response.status === 429 || response.status >= 500;
      lastError = new Error(`HTTP ${response.status} for ${label}`);
      if (!retryable || attempt === retries) throw lastError;
      const retryAfterSec = Number(response.headers.get('retry-after'));
      const delayMs = Number.isFinite(retryAfterSec) && retryAfterSec > 0 ? retryAfterSec * 1000 : 900 * attempt;
      await sleep(Math.min(delayMs, 8000));
    } catch (error) {
      lastError = error;
      if (attempt === retries) break;
      await sleep(900 * attempt);
    }
  }
  throw lastError ?? new Error(`Failed to fetch ${label}`);
}

function readJsonIfPresent(filePath) {
  if (!existsSync(filePath)) return null;
  try {
    return JSON.parse(readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function isNonEmptyFile(filePath) {
  try {
    return statSync(filePath).size > 0;
  } catch {
    return false;
  }
}

function extensionFor(image, url, contentType) {
  if (contentType?.includes('gif')) return 'gif';
  if (contentType?.includes('png')) return 'png';
  if (contentType?.includes('webp')) return 'webp';
  if (contentType?.includes('jpeg') || contentType?.includes('jpg')) return 'jpg';
  const urlMatch = url.split(/[?#]/, 1)[0].match(/\.([a-z0-9]{2,5})$/i);
  if (urlMatch) return urlMatch[1].toLowerCase();
  return (image.format || 'jpg').toLowerCase();
}

function mimeFor(ext, contentType, fallbackMime) {
  if (contentType && contentType.startsWith('image/')) return contentType.split(';', 1)[0].trim();
  if (fallbackMime && fallbackMime.startsWith('image/')) return fallbackMime;
  if (ext === 'gif') return 'image/gif';
  if (ext === 'png') return 'image/png';
  if (ext === 'webp') return 'image/webp';
  return 'image/jpeg';
}

async function fetchImageMeta(id, { metaDir, noCache }) {
  const cachePath = path.join(metaDir, `${id}.json`);
  if (!noCache) {
    const cached = readJsonIfPresent(cachePath);
    if (cached?.id === id && cached.representations) return cached;
  }

  let lastError = null;
  for (const origin of DERPI_API_ORIGINS) {
    const apiUrl = `${origin}/api/v1/json/images/${id}`;
    try {
      const response = await fetchWithRetry(apiUrl, {}, { retries: 3, timeoutMs: 20_000, label: `meta #${id}` });
      const payload = await response.json();
      if (!payload?.image?.id || !payload.image.representations) {
        throw new Error(`Invalid Derpibooru payload for #${id}`);
      }
      writeFileSync(cachePath, JSON.stringify(payload.image, null, 2), 'utf8');
      return payload.image;
    } catch (error) {
      lastError = error;
    }
  }
  throw new Error(`Could not fetch Derpibooru metadata for #${id}: ${lastError?.message ?? 'unknown error'}`);
}

function candidateMediaUrls(image, preferFull) {
  const reps = image.representations ?? {};
  const size = image.size ?? image.orig_size ?? 0;
  const order =
    preferFull && (size === 0 || size <= FULL_FEATURED_MAX_BYTES)
      ? ['full', 'large', 'medium']
      : ['large', 'medium', 'full'];

  const candidates = [];
  const seen = new Set();
  for (const slot of order) {
    const url = reps[slot];
    if (typeof url === 'string' && url && !seen.has(url)) {
      seen.add(url);
      candidates.push({ slot, url });
    }
  }
  if (typeof image.view_url === 'string' && image.view_url && !seen.has(image.view_url)) {
    candidates.push({ slot: 'view', url: image.view_url });
  }
  return candidates;
}

async function fetchImageMedia(image, { mediaDir, preferFull, noCache }) {
  const candidates = candidateMediaUrls(image, preferFull);
  if (candidates.length === 0) throw new Error(`No downloadable representation URLs for #${image.id}`);

  const infoPath = path.join(mediaDir, `${image.id}.json`);
  if (!noCache) {
    const cachedInfo = readJsonIfPresent(infoPath);
    const desiredSlot = candidates[0].slot;
    const cachedFile = cachedInfo?.file ? path.join(mediaDir, cachedInfo.file) : null;
    if (
      cachedInfo &&
      cachedFile &&
      isNonEmptyFile(cachedFile) &&
      (!preferFull || cachedInfo.slot === desiredSlot || desiredSlot !== 'full')
    ) {
      const buf = readFileSync(cachedFile);
      return { mime: cachedInfo.mime, slot: cachedInfo.slot, b64: buf.toString('base64'), cached: true };
    }
  }

  let lastError = null;
  for (const { slot, url } of candidates) {
    try {
      const response = await fetchWithRetry(
        url,
        {},
        { retries: 3, timeoutMs: 25_000, label: `#${image.id} (${slot})` },
      );
      const buf = Buffer.from(await response.arrayBuffer());
      if (buf.length === 0) throw new Error(`Empty response body for #${image.id} (${slot})`);
      const contentType = response.headers.get('content-type') ?? '';
      const ext = extensionFor(image, url, contentType);
      const mime = mimeFor(ext, contentType, image.mime_type);
      const file = `${image.id}-${slot}.${ext}`;
      writeFileSync(path.join(mediaDir, file), buf);
      writeFileSync(infoPath, JSON.stringify({ file, mime, slot }, null, 2), 'utf8');
      return { mime, slot, b64: buf.toString('base64'), cached: false };
    } catch (error) {
      lastError = error;
      console.warn(`  retrying next rendition for #${image.id} after ${slot} failed: ${error.message}`);
    }
  }
  throw new Error(`Could not download media for #${image.id}: ${lastError?.message ?? 'unknown error'}`);
}

async function fetchDictionaryTranslations(tags, { cacheDir, noCache }) {
  const uniqueTags = [...new Set(tags.map((tag) => String(tag).trim().toLowerCase()).filter(Boolean))];
  const cachePath = path.join(cacheDir, 'translations.json');
  const cached = readJsonIfPresent(cachePath);

  const merged = {
    translations: { ...OFFLINE_DICTIONARY_FALLBACK.translations, ...(cached?.translations ?? {}) },
    categories: { ...OFFLINE_DICTIONARY_FALLBACK.categories, ...(cached?.categories ?? {}) },
    queriedTags: Array.isArray(cached?.queriedTags) ? [...cached.queriedTags] : [],
  };

  const alreadyQueried = new Set(noCache ? [] : merged.queriedTags);
  const missingTags = uniqueTags.filter((tag) => !alreadyQueried.has(tag));
  if (missingTags.length === 0) {
    return { translations: merged.translations, categories: merged.categories };
  }

  try {
    const chunkSize = 200;
    for (let offset = 0; offset < missingTags.length; offset += chunkSize) {
      const chunk = missingTags.slice(offset, offset + chunkSize);
      const response = await fetchWithRetry(
        DICTIONARY_TRANSLATIONS_URL,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ tags: chunk }),
        },
        { retries: 2, timeoutMs: 12_000, label: 'dictionary/translations' },
      );
      const payload = await response.json();
      Object.assign(merged.translations, payload?.translations ?? {});
      Object.assign(merged.categories, payload?.categories ?? {});
      for (const tag of chunk) alreadyQueried.add(tag);
    }
    merged.queriedTags = [...alreadyQueried].sort();
    writeFileSync(cachePath, JSON.stringify(merged, null, 2), 'utf8');
  } catch (error) {
    console.warn(`  live tag dictionary unavailable (${error.message}); using cached/offline fallback`);
  }

  return { translations: merged.translations, categories: merged.categories };
}

async function mapWithConcurrency(items, limit, worker) {
  const results = new Array(items.length);
  let nextIndex = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (nextIndex < items.length) {
      const idx = nextIndex;
      nextIndex += 1;
      results[idx] = await worker(items[idx], idx);
    }
  });
  await Promise.all(runners);
  return results;
}

async function prepareAssets(featuredId, { noCache }) {
  const metaDir = path.join(CACHE_DIR, 'meta');
  const mediaDir = path.join(CACHE_DIR, 'media');
  mkdirSync(metaDir, { recursive: true });
  mkdirSync(mediaDir, { recursive: true });

  const feedIds = CURATED_FEED_IDS.filter((id) => id !== featuredId);
  const allIds = [
    ...new Set([
      featuredId,
      ...feedIds,
      DETAIL_SHOT_IDS.desktop,
      DETAIL_SHOT_IDS.mobileLeft,
      DETAIL_SHOT_IDS.mobileRight,
      ...THEME_PHONES.map((phone) => phone.imageId),
    ]),
  ];

  console.log(`Preparing ${allIds.length} Derpibooru images (featured=#${featuredId}, cache=${CACHE_DIR})...`);

  const metaById = new Map();
  const mediaById = new Map();
  let downloadedCount = 0;

  await mapWithConcurrency(allIds, FETCH_CONCURRENCY, async (id) => {
    const meta = await fetchImageMeta(id, { metaDir, noCache });
    const media = await fetchImageMedia(meta, { mediaDir, preferFull: id === featuredId, noCache });
    metaById.set(id, meta);
    mediaById.set(id, media);
    if (!media.cached) downloadedCount += 1;
  });

  console.log(`  assets ready (${allIds.length - downloadedCount} cached, ${downloadedCount} downloaded)`);

  const allTags = [];
  for (const meta of metaById.values()) {
    if (Array.isArray(meta.tags)) allTags.push(...meta.tags);
  }
  const dictionary = await fetchDictionaryTranslations(allTags, { cacheDir: CACHE_DIR, noCache });

  return { feedIds, metaById, mediaById, dictionary };
}

/* ---------------------------------------------------------------------------
 * Request stubbing for local Next.js SSR + CDP browser captures
 * ------------------------------------------------------------------------ */

function extractImageIdFromMediaUrl(rawUrl) {
  let decoded = rawUrl;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.pathname === '/_next/image' && parsed.searchParams.get('url')) {
      decoded = parsed.searchParams.get('url');
    }
  } catch {
    /* keep raw string */
  }
  const match = decoded.match(/\/img\/(?:view\/)?\d{4}\/\d{1,2}\/\d{1,2}\/(\d+)/);
  return match ? Number(match[1]) : null;
}

function createCaptureStub({ featuredId, feedIds, metaById, mediaById, dictionary }) {
  const feedImages = feedIds.map((id) => metaById.get(id)).filter(Boolean);

  return function customStub(urlStr, method = 'GET') {
    const mediaId = extractImageIdFromMediaUrl(urlStr);
    if (mediaId && mediaById.has(mediaId)) {
      const item = mediaById.get(mediaId);
      return { status: 200, contentType: item.mime, body: item.b64, binary: true };
    }

    let parsed;
    try {
      parsed = new URL(urlStr);
    } catch {
      return stubFor(urlStr, method);
    }

    let derpiPath = parsed.pathname;
    if (derpiPath === '/api/relay' && parsed.searchParams.get('url')) {
      try {
        derpiPath = new URL(parsed.searchParams.get('url')).pathname;
      } catch {
        /* ignore malformed inner URL */
      }
    }

    if (derpiPath.endsWith('/api/v1/json/images/featured')) {
      return {
        status: 200,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify({ image: metaById.get(featuredId), interactions: [] }),
      };
    }
    if (derpiPath.endsWith('/api/v1/json/search/images')) {
      return {
        status: 200,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify({ total: 1200, images: feedImages }),
      };
    }
    const singleMatch = derpiPath.match(/\/api\/v1\/json\/images\/(\d+)$/);
    if (singleMatch) {
      const image = metaById.get(Number(singleMatch[1]));
      if (image) {
        return {
          status: 200,
          contentType: 'application/json; charset=utf-8',
          body: JSON.stringify({ image }),
        };
      }
    }
    if (derpiPath.endsWith('/api/v1/json/search/comments')) {
      return {
        status: 200,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify({ total: 0, comments: [] }),
      };
    }
    if (derpiPath.endsWith('/api/v1/json/search/tags')) {
      return {
        status: 200,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify({ total: 0, tags: [] }),
      };
    }

    if (parsed.pathname.endsWith('/dictionary/translations')) {
      return {
        status: 200,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify(dictionary),
      };
    }
    if (parsed.pathname.endsWith('/bootstrap')) {
      const base = JSON.parse(stubFor(urlStr, method).body);
      base.routing_policy.policy.api_policy = 'direct';
      return {
        status: 200,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify(base),
      };
    }
    if (parsed.pathname.endsWith('/routing-policy')) {
      return {
        status: 200,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify({
          policy: { api_policy: 'direct', third_party_url: null, third_party_pass_api_key: false },
          revision: 1,
        }),
      };
    }
    if (parsed.pathname.endsWith('/banner-announcements')) {
      return {
        status: 200,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify({ announcements: [] }),
      };
    }

    if (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost') {
      if (parsed.pathname.startsWith('/api/')) return stubFor(urlStr, method);
      return null;
    }
    return stubFor(urlStr, method);
  };
}

/* ---------------------------------------------------------------------------
 * iOS device chrome & HTML card composition
 * ------------------------------------------------------------------------ */

function computePhoneMetrics({ width, height, bezel = 7, radius = 36, top, cardHeight }) {
  const innerWidth = width - bezel * 2;
  const innerRadius = radius - bezel;
  // Real iPhone 15 Pro / 16 (393×852pt, iOS 18) status bar proportions:
  // - Status bar 54pt / top safe area 59pt (nav content clears at ~56pt)
  // - Dynamic Island 125.5×36.7pt, top inset 11.3pt (vertical center ~29.6pt)
  // - Left ear `9:41` centered at x = 70.0pt (17.81%, optical midpoint between curved bezel & pill)
  // - Right ear icon cluster (78.5pt wide) centered at x = 320.8pt (81.63%, 72.2pt from right edge)
  const scale = innerWidth / 393;
  const statusHeight = Math.round(55.5 * scale);
  const islandTop = Math.round(11.3 * scale);
  const islandHeight = Math.round(36.7 * scale);
  const islandWidth = snapHalf(125.5 * scale);
  const timeCenterX = snapHalf(70.0 * scale);
  const iconsCenterX = snapHalf(320.8 * scale);
  const timeSize = snapHalf(18.0 * scale);

  const maxInnerAppHeight = height - bezel * 2 - statusHeight;
  const visibleAppHeight = cardHeight
    ? Math.min(maxInnerAppHeight, cardHeight - (top + bezel + statusHeight))
    : maxInnerAppHeight;

  return {
    innerWidth,
    innerRadius,
    scale,
    statusHeight,
    islandTop,
    islandHeight,
    islandWidth,
    timeCenterX,
    iconsCenterX,
    timeSize,
    visibleAppHeight,
  };
}

function statusBarIconsSvg(ink, scale) {
  const width = snapHalf(78.5 * scale);
  const height = snapHalf(13 * scale);
  return `
    <svg width="${width}" height="${height}" viewBox="0 0 78.5 13" fill="none" xmlns="http://www.w3.org/2000/svg" style="display:block; overflow:visible;">
      <!-- Cellular signal: 4 progressively taller rounded capsules -->
      <rect x="0" y="8.0" width="3.2" height="4.6" rx="1.15" fill="${ink}"/>
      <rect x="5.3" y="5.7" width="3.2" height="6.9" rx="1.15" fill="${ink}"/>
      <rect x="10.6" y="3.1" width="3.2" height="9.5" rx="1.15" fill="${ink}"/>
      <rect x="15.9" y="0.4" width="3.2" height="12.2" rx="1.15" fill="${ink}"/>

      <!-- Wi-Fi: authentic 3-tier iOS SF Symbols icon (1 bottom dot + 2 concentric curved arcs) -->
      <circle cx="35.1" cy="10.85" r="1.75" fill="${ink}"/>
      <path d="M 31.15 7.45 A 5.75 5.75 0 0 1 39.05 7.45" stroke="${ink}" stroke-width="2.25" stroke-linecap="round"/>
      <path d="M 28.00 4.35 A 10.1 10.1 0 0 1 42.20 4.35" stroke="${ink}" stroke-width="2.25" stroke-linecap="round"/>

      <!-- Battery: authentic iOS rounded outline, symmetrical inner fill and subtle terminal cap -->
      <rect x="51.2" y="0.85" width="23.8" height="11.3" rx="3.45" stroke="${ink}" stroke-opacity="0.4" stroke-width="1.25"/>
      <rect x="53.3" y="2.95" width="19.6" height="7.1" rx="1.75" fill="${ink}"/>
      <path d="M 76.55 4.45 L 76.95 4.45 A 1.15 1.15 0 0 1 78.1 5.6 L 78.1 7.4 A 1.15 1.15 0 0 1 76.95 8.55 L 76.55 8.55 Z" fill="${ink}" fill-opacity="0.45"/>
    </svg>
  `;
}

function phoneMockup({
  assetOrigin,
  src,
  left,
  top,
  width,
  height,
  cardHeight,
  statusBg,
  statusInk,
  screenBg,
  bezel = 7,
  radius = 36,
  zIndex = 10,
  shadow = '0 22px 48px rgba(42, 21, 25, 0.22), 0 6px 16px rgba(42, 21, 25, 0.12)',
}) {
  const m = computePhoneMetrics({ width, height, bezel, radius, top, cardHeight });
  return `
    <div style="
      position:absolute; left:${left}px; top:${top}px; width:${width}px; height:${height}px;
      border-radius:${radius}px;
      background:#1D1B1F;
      padding:${bezel}px;
      box-sizing:border-box;
      box-shadow:${shadow}, inset 0 0 0 1px rgba(255,255,255,0.16), 0 0 0 0.5px rgba(0,0,0,0.22);
      z-index:${zIndex};
    ">
      <div style="
        width:100%; height:100%;
        border-radius:${m.innerRadius}px;
        overflow:hidden;
        background:${screenBg};
        display:flex; flex-direction:column;
        position:relative;
      ">
        <div style="height:${m.statusHeight}px; background:${statusBg}; position:relative; flex:0 0 auto;">
          <div style="
            position:absolute; left:${m.timeCenterX}px; top:${m.islandTop}px; height:${m.islandHeight}px;
            transform:translateX(-50%);
            display:flex; align-items:center; justify-content:center;
          ">
            <span style="
              font-family:${STATUS_TIME_FONT};
              font-size:${m.timeSize}px; font-weight:650; letter-spacing:-0.015em;
              color:${statusInk};
              font-variant-numeric:tabular-nums;
              font-feature-settings:'tnum' 1;
              line-height:1;
              text-box:trim-both cap alphabetic;
              white-space:nowrap;
              opacity:0.999;
            ">9<span style="position:relative; top:-0.06em;">:</span>41</span>
          </div>
          <div style="
            position:absolute; left:50%; top:${m.islandTop}px; transform:translateX(-50%);
            width:${m.islandWidth}px; height:${m.islandHeight}px;
            border-radius:999px;
            background:#0F0E11;
          "></div>
          <div style="
            position:absolute; left:${m.iconsCenterX}px; top:${m.islandTop}px; height:${m.islandHeight}px;
            transform:translateX(-50%);
            display:flex; align-items:center; justify-content:center;
          ">
            ${statusBarIconsSvg(statusInk, m.scale)}
          </div>
        </div>
        <div style="height:${m.visibleAppHeight}px; flex:0 0 auto; overflow:hidden; position:relative; background:${screenBg};">
          <img src="${assetOrigin}/${src}" style="width:100%; height:100%; object-fit:cover; object-position:top center; display:block;" />
        </div>
      </div>
    </div>
  `;
}

function browserMockup({
  assetOrigin,
  src,
  url,
  left,
  top,
  width,
  height,
  screenBg,
  chromeHeight = 32,
  zIndex = 5,
  shadow = '0 24px 60px rgba(42, 21, 25, 0.14), 0 4px 16px rgba(42, 21, 25, 0.08)',
}) {
  return `
    <div style="
      position:absolute; left:${left}px; top:${top}px; width:${width}px; height:${height}px;
      border-radius:14px;
      overflow:hidden;
      background:#FFFFFF;
      box-shadow:${shadow}, 0 0 0 1px rgba(42, 21, 25, 0.08);
      display:flex; flex-direction:column;
      z-index:${zIndex};
    ">
      <div style="
        height:${chromeHeight}px;
        background:linear-gradient(180deg, #F6F1F3 0%, #EFE9EC 100%);
        border-bottom:1px solid rgba(42, 21, 25, 0.07);
        display:flex; align-items:center;
        padding:0 14px;
        position:relative; flex:0 0 auto;
      ">
        <div style="display:flex; gap:7px; align-items:center;">
          <span style="width:10px; height:10px; border-radius:50%; background:#FF5F57; box-shadow:inset 0 0 0 0.5px rgba(0,0,0,0.12);"></span>
          <span style="width:10px; height:10px; border-radius:50%; background:#FEBC2E; box-shadow:inset 0 0 0 0.5px rgba(0,0,0,0.12);"></span>
          <span style="width:10px; height:10px; border-radius:50%; background:#28C840; box-shadow:inset 0 0 0 0.5px rgba(0,0,0,0.12);"></span>
        </div>
        <div style="
          position:absolute; left:50%; top:50%; transform:translate(-50%, -50%);
          width:290px; height:20px; border-radius:6px;
          background:rgba(255, 255, 255, 0.78);
          border:1px solid rgba(42, 21, 25, 0.05);
          display:flex; align-items:center; justify-content:center;
          font-size:11px; font-weight:500; color:#776166; letter-spacing:0.01em;
        ">${url}</div>
      </div>
      <div style="flex:1 1 auto; overflow:hidden; position:relative; background:${screenBg};">
        <img src="${assetOrigin}/${src}" style="width:100%; height:auto; display:block;" />
      </div>
    </div>
  `;
}

function cardPage({ width, height, glows, body }) {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: ${width}px;
    height: ${height}px;
    background: transparent;
    overflow: hidden;
    font-family: ${FONT_STACK};
    -webkit-font-smoothing: antialiased;
    text-rendering: optimizeLegibility;
  }
  .card {
    position: relative;
    width: ${width}px;
    height: ${height}px;
    border-radius: 28px;
    overflow: hidden;
    background: linear-gradient(180deg, #FFFCFC 0%, #FFF7F8 100%);
  }
  .card-border {
    position: absolute;
    inset: 0;
    border-radius: 28px;
    border: 1px solid #F1DADF;
    pointer-events: none;
    z-index: 999;
  }
  .glow {
    position: absolute;
    border-radius: 50%;
    pointer-events: none;
    z-index: 0;
  }
</style>
</head>
<body>
  <div class="card">
    ${glows}
    ${body}
    <div class="card-border"></div>
  </div>
</body>
</html>`;
}

function radialGlow(hex, alpha) {
  return `radial-gradient(circle, ${hexToRgba(hex, alpha)} 0%, ${hexToRgba(hex, 0)} 70%)`;
}

function buildCardsHtml(assetOrigin, surfaceTokens) {
  const defaultLight = paletteColors('default', 'light');
  const twilightLight = paletteColors('twilight', 'light');
  const rainbowLight = paletteColors('rainbow', 'light');
  const fluttershyLight = paletteColors('fluttershy', 'light');
  const defaultSurface = surfaceTokens.surfaceOf('default', false);

  const showcaseHtml = cardPage({
    width: SHOWCASE_CARD.width,
    height: SHOWCASE_CARD.height,
    glows: `
      <div class="glow" style="left:-110px; top:-160px; width:640px; height:640px; background:${radialGlow(defaultLight.primary, 0.58)};"></div>
      <div class="glow" style="left:320px; top:-200px; width:620px; height:620px; background:${radialGlow(twilightLight.primary, 0.4)};"></div>
      <div class="glow" style="right:-120px; top:-40px; width:560px; height:560px; background:${radialGlow(rainbowLight.primary, 0.36)};"></div>
      <div class="glow" style="left:280px; bottom:-240px; width:640px; height:640px; background:${radialGlow(fluttershyLight.primary, 0.34)};"></div>
    `,
    body: `
      ${browserMockup({
        assetOrigin,
        src: 'home-desktop.png',
        url: 'picpony.top',
        left: 60,
        top: 52,
        width: 900,
        height: 602,
        screenBg: defaultSurface,
      })}
      ${phoneMockup({
        assetOrigin,
        src: 'home-mobile.png',
        ...SHOWCASE_PHONE,
        statusBg: defaultLight.primary,
        statusInk: defaultLight.onPrimary,
        screenBg: defaultSurface,
      })}
    `,
  });

  const detailHtml = cardPage({
    width: DETAIL_CARD.width,
    height: DETAIL_CARD.height,
    glows: `
      <div class="glow" style="right:-80px; top:-140px; width:640px; height:640px; background:${radialGlow(defaultLight.primary, 0.52)};"></div>
      <div class="glow" style="left:-140px; bottom:-140px; width:560px; height:560px; background:${radialGlow(rainbowLight.primary, 0.38)};"></div>
      <div class="glow" style="left:360px; bottom:-180px; width:620px; height:620px; background:${radialGlow(twilightLight.primary, 0.42)};"></div>
    `,
    body: `
      <div style="position:absolute; left:62px; top:76px; width:360px; z-index:10;">
        <div style="font-size:15px; font-weight:700; letter-spacing:3px; color:${surfaceTokens.brandInk}; margin-bottom:16px;">看图</div>
        <div style="font-size:50px; font-weight:800; line-height:1.18; letter-spacing:1px; color:#2A1519; margin-bottom:20px;">
          专注于<br/>画面本身。
        </div>
        <div style="font-size:19px; font-weight:500; line-height:1.68; color:#836A6F;">
          原图、作者、标签与评论各安其位，<br/>
          从不喧宾夺主。点开缩略图，<br/>
          它会顺势展开成一张大图。
        </div>
      </div>

      ${browserMockup({
        assetOrigin,
        src: 'detail-desktop-stacked.png',
        url: `picpony.top/pic/${DETAIL_SHOT_IDS.desktop}`,
        left: 454,
        top: 146,
        width: 772,
        height: 506,
        zIndex: 8,
        screenBg: defaultSurface,
      })}

      ${phoneMockup({
        assetOrigin,
        src: 'detail-mobile-1.png',
        left: 72,
        top: 377,
        width: 210,
        height: 430,
        cardHeight: DETAIL_CARD.height,
        statusBg: defaultLight.primary,
        statusInk: defaultLight.onPrimary,
        bezel: 7,
        radius: 36,
        zIndex: 18,
        screenBg: defaultSurface,
      })}

      ${phoneMockup({
        assetOrigin,
        src: 'detail-mobile-2.png',
        left: 302,
        top: 433,
        width: 210,
        height: 430,
        cardHeight: DETAIL_CARD.height,
        statusBg: defaultLight.primary,
        statusInk: defaultLight.onPrimary,
        bezel: 7,
        radius: 36,
        zIndex: 20,
        screenBg: defaultSurface,
      })}
    `,
  });

  const swatches = [
    ...SWATCH_PALETTE_ORDER.map((id) => paletteColors(id, 'light').primary),
    `linear-gradient(135deg, ${skyPrimary('dawn')} 0%, ${skyPrimary('morning')} 46%, ${skyPrimary('starlight')} 100%)`,
  ];

  const themesHtml = cardPage({
    width: THEMES_CARD.width,
    height: THEMES_CARD.height,
    glows: `
      <div class="glow" style="left:-80px; bottom:-140px; width:520px; height:520px; background:${radialGlow(twilightLight.primary, 0.52)};"></div>
      <div class="glow" style="left:360px; bottom:-120px; width:560px; height:560px; background:${radialGlow(defaultLight.primary, 0.44)};"></div>
      <div class="glow" style="right:-80px; bottom:-140px; width:520px; height:520px; background:${radialGlow(rainbowLight.primary, 0.42)};"></div>
    `,
    body: `
      <div style="position:absolute; left:0; right:0; top:56px; text-align:center; z-index:10;">
        <div style="font-size:15px; font-weight:700; letter-spacing:3px; color:${surfaceTokens.brandInk}; margin-bottom:14px;">主题配色</div>
        <div style="font-size:48px; font-weight:800; line-height:1.15; letter-spacing:1px; color:#2A1519; margin-bottom:16px;">十一种配色，各有性格。</div>
        <div style="font-size:19.5px; font-weight:500; color:#836A6F; margin-bottom:22px;">十套角色主题与随天色流转的「天空」，或交给一张喜欢的图——整个界面随之取色。</div>
        <div style="display:inline-flex; align-items:center; gap:10px;">
          ${swatches
            .map(
              (bg) =>
                `<span style="width:16px; height:16px; border-radius:50%; background:${bg}; box-shadow:inset 0 0 0 1px rgba(42,21,25,0.12);"></span>`,
            )
            .join('')}
        </div>
      </div>

      ${THEME_PHONES.map((phone) => {
        const colors = paletteColors(phone.palette, phone.dark ? 'dark' : 'light');
        return phoneMockup({
          assetOrigin,
          src: `${phone.name}.png`,
          left: phone.left,
          top: phone.top,
          width: phone.width,
          height: phone.height,
          statusBg: colors.primary,
          statusInk: colors.onPrimary,
          bezel: phone.bezel,
          radius: phone.radius,
          zIndex: phone.zIndex,
          shadow: phone.shadow,
          screenBg: surfaceTokens.surfaceOf(phone.palette, phone.dark),
        });
      }).join('\n')}
    `,
  });

  return [
    { name: 'showcase', html: showcaseHtml, ...SHOWCASE_CARD },
    { name: 'detail', html: detailHtml, ...DETAIL_CARD },
    { name: 'themes', html: themesHtml, ...THEMES_CARD },
  ];
}

/* ---------------------------------------------------------------------------
 * Live page capture and WebP rendering
 * ------------------------------------------------------------------------ */

async function capturePageShot({
  serverOrigin,
  customStub,
  shotsDir,
  activeSessions,
  name,
  urlPath,
  width,
  height,
  dpr = 2,
  mobile = false,
  palette = 'default',
  dark = false,
  detailLayout = 'stacked',
}) {
  const session = await launchCdpBrowser({
    width,
    height,
    deviceScaleFactor: dpr,
    mobile,
    touch: mobile,
    stub: customStub,
    profilePrefix: 'picpony-readme-cdp-',
  });
  activeSessions.add(session);

  try {
    const { cdp } = session;
    await cdp.send('Network.setCookies', {
      cookies: [
        { name: 'devBannerDismissed', value: 'true', url: serverOrigin },
        { name: 'entranceMotion', value: 'off', url: serverOrigin },
        { name: 'motion', value: 'off', url: serverOrigin },
        { name: 'palette', value: palette, url: serverOrigin },
        { name: 'darkMode', value: dark ? 'true' : 'false', url: serverOrigin },
        { name: 'galleryImageSize', value: 'medium', url: serverOrigin },
        { name: 'detailImageSize', value: 'large', url: serverOrigin },
        { name: 'detailLayout', value: detailLayout, url: serverOrigin },
      ],
    });

    await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `
        try {
          localStorage.setItem('picpony_dev_banner_dismissed', 'true');
          localStorage.setItem('picpony_entrance_motion', 'off');
          localStorage.setItem('picpony_motion', 'off');
          localStorage.setItem('picpony_show_mascot', 'false');
          localStorage.setItem('picpony_palette', ${JSON.stringify(palette)});
          localStorage.setItem('darkMode', ${JSON.stringify(dark ? 'true' : 'false')});
          localStorage.setItem('followSystemPrefersColorScheme', 'false');
          localStorage.setItem('picpony_gallery_image_size', 'medium');
          localStorage.setItem('picpony_detail_image_size', 'large');
          localStorage.setItem('picpony_detail_layout', ${JSON.stringify(detailLayout)});
          localStorage.setItem('picpony_hk_relay', 'false');
          localStorage.setItem('picpony_show_tag_counts', 'false');
          localStorage.setItem('picpony_show_chinese_tags', 'true');
          localStorage.setItem('picpony_detail_mobile_step_buttons', 'false');
        } catch {}
      `,
    });

    const loadDone = new Promise((resolve) => {
      const off = cdp.on('Page.loadEventFired', () => {
        off();
        resolve();
      });
    });
    await cdp.send('Page.navigate', { url: `${serverOrigin}${urlPath}` });
    await Promise.race([loadDone, sleep(12_000)]);

    const stats = await cdp.evaluate(`
      (async () => {
        await document.fonts.ready;
        // Let React hydration and ResizeObserver masonry passes start before checking stability.
        await new Promise((resolve) => setTimeout(resolve, 450));

        const inspect = () => {
          const visibleImgs = [...document.querySelectorAll('img')].filter((img) => {
            if (img.getAttribute('aria-hidden') === 'true') return false;
            const rect = img.getBoundingClientRect();
            return rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.top < window.innerHeight + 350;
          });
          const pendingImgs = visibleImgs.filter(
            (img) => !img.complete || img.naturalWidth === 0 || Number(getComputedStyle(img).opacity) < 0.99,
          );
          const visiblePlaceholders = [...document.querySelectorAll('.media-loading-placeholder')].filter((el) => {
            const rect = el.getBoundingClientRect();
            if (rect.width <= 0 || rect.height <= 0 || rect.bottom <= 0 || rect.top >= window.innerHeight) {
              return false;
            }
            return Number(getComputedStyle(el).opacity) > 0.05;
          });
          const skeletons = document.querySelectorAll('[data-image-detail-meta-loading], [aria-busy="true"]').length;
          return {
            visibleTotal: visibleImgs.length,
            visibleReady: visibleImgs.length - pendingImgs.length,
            pendingCount: pendingImgs.length,
            placeholderCount: visiblePlaceholders.length,
            skeletons,
          };
        };

        const deadline = Date.now() + 20000;
        let stableTicks = 0;
        let lastReadyCount = -1;
        let snapshot = inspect();

        while (Date.now() < deadline) {
          snapshot = inspect();
          const settled =
            snapshot.visibleTotal > 0 &&
            snapshot.pendingCount === 0 &&
            snapshot.placeholderCount === 0 &&
            snapshot.skeletons === 0;
          if (settled && snapshot.visibleReady === lastReadyCount) {
            stableTicks += 1;
            if (stableTicks >= 2) break;
          } else {
            stableTicks = settled ? 1 : 0;
            lastReadyCount = settled ? snapshot.visibleReady : -1;
          }
          await new Promise((resolve) => setTimeout(resolve, 300));
        }

        await new Promise((resolve) => setTimeout(resolve, 250));
        snapshot = inspect();
        return {
          ...snapshot,
          palette: document.documentElement.dataset.palette || 'default',
          dark: document.documentElement.classList.contains('dark'),
        };
      })()
    `);

    if (stats.visibleTotal === 0 || stats.pendingCount > 0 || stats.placeholderCount > 0) {
      throw new Error(
        `Timed out waiting for ${name} to settle (ready=${stats.visibleReady}/${stats.visibleTotal}, placeholders=${stats.placeholderCount}, skeletons=${stats.skeletons})`,
      );
    }

    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(path.join(shotsDir, `${name}.png`), Buffer.from(data, 'base64'));
    console.log(
      `  captured ${name} (${width}x${height} @${dpr}x, palette=${stats.palette}, dark=${stats.dark}, imgs=${stats.visibleReady}/${stats.visibleTotal})`,
    );
  } finally {
    activeSessions.delete(session);
    await session.close();
  }
}

async function renderCardWebp({ name, html, width, height, runDir, activeSessions }) {
  const session = await launchCdpBrowser({
    width,
    height,
    deviceScaleFactor: 2,
    stub: null,
    profilePrefix: 'picpony-readme-compose-',
  });
  activeSessions.add(session);

  try {
    const { cdp } = session;
    await cdp.send('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } });
    const htmlPath = path.join(runDir, `${name}.html`);
    writeFileSync(htmlPath, html, 'utf8');

    const loadDone = new Promise((resolve) => {
      const off = cdp.on('Page.loadEventFired', () => {
        off();
        resolve();
      });
    });
    await cdp.send('Page.navigate', { url: pathToFileURL(htmlPath).href });
    await Promise.race([loadDone, sleep(8000)]);

    await cdp.evaluate(`
      (async () => {
        await document.fonts.ready;
        const imgs = [...document.querySelectorAll('img')];
        await Promise.all(
          imgs.map((img) =>
            img.complete
              ? Promise.resolve()
              : new Promise((resolve) => {
                  img.onload = resolve;
                  img.onerror = resolve;
                }),
          ),
        );
        await new Promise((resolve) => setTimeout(resolve, 150));
      })()
    `);

    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
    const pngBuf = Buffer.from(data, 'base64');

    mkdirSync(OUTPUT_DIR, { recursive: true });
    const webpPath = path.join(OUTPUT_DIR, `${name}.webp`);
    await sharp(pngBuf).webp({ quality: 90, alphaQuality: 100, effort: 6 }).toFile(webpPath);

    const { data: raw, info } = await sharp(webpPath).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const alphaAt = (x, y) => raw[(y * info.width + x) * 4 + 3];
    const cornerAlphas = [
      alphaAt(0, 0),
      alphaAt(info.width - 1, 0),
      alphaAt(0, info.height - 1),
      alphaAt(info.width - 1, info.height - 1),
    ];
    if (info.width !== width * 2 || info.height !== height * 2) {
      throw new Error(`Unexpected dimensions for ${name}.webp: ${info.width}x${info.height}`);
    }
    if (cornerAlphas.some((alpha) => alpha !== 0)) {
      throw new Error(`Expected transparent corners for ${name}.webp, got [${cornerAlphas.join(',')}]`);
    }

    const bytes = statSync(webpPath).size;
    console.log(
      `  wrote assets/readme/${name}.webp (${info.width}x${info.height}, ${(bytes / 1024).toFixed(1)} KB, corners=[${cornerAlphas.join(',')}])`,
    );
  } finally {
    activeSessions.delete(session);
    await session.close();
  }
}

/* ---------------------------------------------------------------------------
 * Main orchestration with guaranteed process & temp cleanup
 * ------------------------------------------------------------------------ */

async function main() {
  const { featuredId, noCache } = parseCliArgs(process.argv.slice(2));
  assertNextBuild(REPO_ROOT, 'readme:screenshots');

  const surfaceTokens = readSurfaceTokens();
  const assets = await prepareAssets(featuredId, { noCache });
  const customStub = createCaptureStub({ featuredId, ...assets });

  const runDir = mkdtempSync(path.join(tmpdir(), 'picpony-readme-run-'));
  const shotsDir = path.join(runDir, 'shots');
  mkdirSync(shotsDir, { recursive: true });

  const activeSessions = new Set();
  let upstream = null;
  let server = null;
  let assetServer = null;
  let cleaned = false;

  const cleanupSync = () => {
    if (cleaned) return;
    cleaned = true;
    for (const session of activeSessions) {
      session.cdp?.close();
      session.browser?.kill();
      try {
        rmSync(session.profileDir, { recursive: true, force: true });
      } catch {
        /* best effort */
      }
    }
    server?.process?.kill();
    upstream?.server?.closeAllConnections?.();
    upstream?.server?.close();
    assetServer?.closeAllConnections?.();
    assetServer?.close();
    try {
      rmSync(runDir, { recursive: true, force: true });
    } catch {
      /* best effort */
    }
  };

  const onSignal = () => {
    cleanupSync();
    process.exit(130);
  };
  for (const signal of SIGNALS) process.on(signal, onSignal);

  try {
    upstream = await startFixtureUpstream({
      stub: (urlStr, method) => customStub(urlStr, method) ?? stubFor(urlStr, method),
    });
    server = await startNextServer({
      root: REPO_ROOT,
      upstreamOrigin: upstream.origin,
      derpiOrigin: `${upstream.origin}/api/v1/json`,
      label: 'readme:screenshots',
    });

    const showcaseMetrics = computePhoneMetrics(SHOWCASE_PHONE);
    const showcaseMobileHeight = Math.ceil((390 * showcaseMetrics.visibleAppHeight) / showcaseMetrics.innerWidth);

    const shotSpecs = [
      { name: 'home-desktop', urlPath: '/', width: 1360, height: 874, dpr: 2, mobile: false },
      { name: 'home-mobile', urlPath: '/', width: 390, height: showcaseMobileHeight, dpr: 3, mobile: true },
      {
        name: 'detail-desktop-stacked',
        urlPath: `/pic/${DETAIL_SHOT_IDS.desktop}`,
        width: 1360,
        height: 855,
        dpr: 2,
        mobile: false,
        detailLayout: 'stacked',
      },
      {
        name: 'detail-mobile-1',
        urlPath: `/pic/${DETAIL_SHOT_IDS.mobileLeft}`,
        width: 390,
        height: 854,
        dpr: 3,
        mobile: true,
      },
      {
        name: 'detail-mobile-2',
        urlPath: `/pic/${DETAIL_SHOT_IDS.mobileRight}`,
        width: 390,
        height: 854,
        dpr: 3,
        mobile: true,
      },
      ...THEME_PHONES.map((phone) => ({
        name: phone.name,
        urlPath: `/pic/${phone.imageId}`,
        width: 390,
        height: phone.captureHeight,
        dpr: 3,
        mobile: true,
        palette: phone.palette,
        dark: phone.dark,
      })),
    ];

    console.log(`Capturing ${shotSpecs.length} live screens from ${server.origin}...`);
    for (const spec of shotSpecs) {
      await capturePageShot({
        serverOrigin: server.origin,
        customStub,
        shotsDir,
        activeSessions,
        ...spec,
      });
    }

    await server.close();
    server = null;
    await upstream.close();
    upstream = null;

    assetServer = createServer((req, res) => {
      const fileName = path.basename(decodeURIComponent((req.url ?? '/').split('?')[0]));
      const fullPath = path.join(shotsDir, fileName);
      try {
        const buf = readFileSync(fullPath);
        res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'no-store' });
        res.end(buf);
      } catch {
        res.writeHead(404).end();
      }
    });
    assetServer.listen(0, '127.0.0.1');
    await once(assetServer, 'listening');
    const assetOrigin = `http://127.0.0.1:${assetServer.address().port}`;

    console.log('Composing README WebP cards...');
    const cards = buildCardsHtml(assetOrigin, surfaceTokens);
    for (const card of cards) {
      await renderCardWebp({ ...card, runDir, activeSessions });
    }
    console.log('README screenshots updated cleanly.');
  } finally {
    for (const signal of SIGNALS) process.off(signal, onSignal);
    cleaned = true;
    for (const session of [...activeSessions]) {
      activeSessions.delete(session);
      await session.close();
    }
    await server?.close();
    await upstream?.close();
    if (assetServer) {
      assetServer.closeAllConnections?.();
      await new Promise((resolve) => assetServer.close(resolve));
    }
    try {
      rmSync(runDir, { recursive: true, force: true });
    } catch {
      /* best effort */
    }
  }
}

await main();
