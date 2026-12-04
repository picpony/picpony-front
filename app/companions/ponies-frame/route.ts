import type { NextRequest } from 'next/server';

/**
 * Sandboxed opaque-origin iframe document for Browser Ponies (`components/desktopPonies/PoniesRuntime.tsx`).
 *
 * Served by a Route Handler instead of a static `public/` HTML file with `<meta CSP 'self'>`:
 * `<iframe sandbox="allow-scripts">` (deliberately without `allow-same-origin`) gives the document
 * an opaque origin (`null` / `moz-nullprincipal`). Under CSP3, Firefox >= 115 and Safari >= 16.4
 * evaluate `'self'` against that opaque origin (matching nothing), blocking `browserponies.js`,
 * `ponies-frame.js`, and pony sprite images. Emitting an HTTP `Content-Security-Policy` header
 * with the request's validated explicit origin keeps `sandbox="allow-scripts"` intact across all
 * browsers while still confining scripts and sprites strictly to this origin.
 *
 * The ~80-line template is embedded here so `output: 'standalone'` builds never depend on tracing
 * a static HTML file from `public/`. Static engine scripts stay in `public/companions/` (and
 * `public/companions/ponies-frame.js` remains audited by `scripts/audit/compatAudit.mjs`).
 */
export const dynamic = 'force-dynamic';

const HOSTNAME_RE =
  /^[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?)*(?::\d{1,5})?$/;
const IPV6_HOST_RE = /^\[[0-9a-fA-F:]+\](?::\d{1,5})?$/;

function firstHeaderValue(value: string | null): string {
  return value ? value.split(',')[0].trim() : '';
}

/** Validates an HTTP(S) scheme + authority pair and returns its canonical `origin`, or `null`. */
function parseSafeOrigin(protocol: string, rawHost: string): string | null {
  if (protocol !== 'http:' && protocol !== 'https:') return null;
  const host = rawHost.trim();
  if (!host || host.length > 255) return null;
  if (!HOSTNAME_RE.test(host) && !IPV6_HOST_RE.test(host)) return null;
  try {
    const parsed = new URL(`${protocol}//${host}`);
    if (
      (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
      parsed.username !== '' ||
      parsed.password !== '' ||
      parsed.pathname !== '/' ||
      parsed.search !== '' ||
      parsed.hash !== ''
    ) {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

/**
 * Resolves the browser-facing origin for this request, honouring a front reverse proxy's
 * `X-Forwarded-Proto` / `X-Forwarded-Host` (matching `app/api/v1/[...path]/route.ts`) while
 * strictly validating every candidate so malformed headers cannot inject CSP directives.
 */
function resolvePoniesFrameOrigin(request: Pick<NextRequest, 'headers' | 'nextUrl'>): string | null {
  const forwardedProto = firstHeaderValue(request.headers.get('x-forwarded-proto')).toLowerCase();
  const protocol =
    forwardedProto === 'https'
      ? 'https:'
      : forwardedProto === 'http'
        ? 'http:'
        : request.nextUrl.protocol === 'http:' || request.nextUrl.protocol === 'https:'
          ? request.nextUrl.protocol
          : 'https:';

  const candidates = [
    firstHeaderValue(request.headers.get('x-forwarded-host')),
    firstHeaderValue(request.headers.get('host')),
    request.nextUrl.host,
  ];
  for (const candidate of candidates) {
    const origin = parseSafeOrigin(protocol, candidate);
    if (origin) return origin;
  }
  return null;
}

/** Builds the frame's HTTP CSP header, failing closed to `'none'` if no valid origin exists. */
function buildPoniesFrameCsp(origin: string | null): string {
  const source = origin ?? "'none'";
  return [
    "default-src 'none'",
    `script-src ${source}`,
    `img-src ${source}`,
    "style-src 'unsafe-inline'",
    "connect-src 'none'",
    "media-src 'none'",
    "frame-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'self'",
  ].join('; ');
}

const PONIES_FRAME_HTML = `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>桌面小马</title>
    <style>
      html,
      body {
        margin: 0;
        overflow: hidden;
        background: transparent;
      }
      body {
        font-family: system-ui, sans-serif;
      }
      /* The engine's overlay is \`#browser-ponies\` (its own id, hyphenated). These rules were once
         written against \`#browserponies\` and matched nothing. Include \`-webkit-user-select\` for
         Safari alongside standard \`user-select\`. */
      #browser-ponies {
        pointer-events: none;
        -webkit-user-select: none;
        user-select: none;
      }
      /* Pixel art stays crisp on a dense screen, and stands on the page in a soft shadow like the
         mascot. A pony walks in rather than blinking into place (the engine spawns at a random spot). */
      #browser-ponies > img {
        image-rendering: pixelated;
        filter: drop-shadow(0 2px 3px rgb(0 0 0 / 0.18));
        animation: pony-in calc(200ms * var(--motion, 1)) cubic-bezier(0.05, 0.7, 0.1, 1) backwards;
      }
      @keyframes pony-in {
        from {
          opacity: 0;
          transform: translateY(6px);
        }
      }
      /* A speech bubble stands over its pony (\`ponies-frame.js\` places it, below only where the top
         is in the way) with a tail on the sprite: a square of the bubble's own material turned 45°,
         as the mascot's is. It rises out of that tail on the app's clock (--motion is the speed
         scale). This sandboxed document is outside the design tokens' reach, like offline.html, so
         the curve is emphasized-decelerate's values spelled out. */
      [data-pony-speech] {
        animation: pony-say calc(180ms * var(--motion, 1)) cubic-bezier(0.05, 0.7, 0.1, 1) backwards;
      }
      [data-pony-speech]::after {
        content: '';
        position: absolute;
        left: calc(var(--tail, 50%) - 6px);
        width: 12px;
        height: 12px;
        background: inherit;
        transform: rotate(45deg);
      }
      [data-pony-speech][data-side='above'] {
        transform-origin: var(--tail, 50%) calc(100% + 8px);
        --rise: 4px;
      }
      [data-pony-speech][data-side='above']::after {
        bottom: -6px;
        border-bottom-right-radius: 3px;
      }
      [data-pony-speech][data-side='below'] {
        transform-origin: var(--tail, 50%) -8px;
        --rise: -4px;
      }
      [data-pony-speech][data-side='below']::after {
        top: -6px;
        border-top-left-radius: 3px;
      }
      @keyframes pony-say {
        from {
          opacity: 0;
          transform: translateY(var(--rise, 4px)) scale(0.94);
        }
      }
    </style>
    <script defer src="/companions/browserponies.js"></script>
    <script defer src="/companions/ponies-frame.js"></script>
  </head>
  <body></body>
</html>
`;

function frameHeaders(request: NextRequest): Headers {
  const origin = resolvePoniesFrameOrigin(request);
  return new Headers({
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'private, no-store',
    'Content-Security-Policy': buildPoniesFrameCsp(origin),
    'X-Frame-Options': 'SAMEORIGIN',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'X-Robots-Tag': 'noindex, nofollow',
    Vary: 'Host, X-Forwarded-Host, X-Forwarded-Proto',
  });
}

export function GET(request: NextRequest): Response {
  return new Response(PONIES_FRAME_HTML, {
    status: 200,
    headers: frameHeaders(request),
  });
}

export function HEAD(request: NextRequest): Response {
  return new Response(null, {
    status: 200,
    headers: frameHeaders(request),
  });
}
