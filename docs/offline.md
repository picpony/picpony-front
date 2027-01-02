# Offline and PWA

Service Worker caching, offline navigation and installation. Resource caching remains owned by [Data requests](data-requests.md).

## Service Worker scope

[public/sw.js](../public/sw.js) is handwritten. It caches static assets and provides a hard-refresh fallback; it is not an offline-first application shell.

Non-GET requests return without `respondWith`, leaving writes to the browser's normal transport.

| Request | Policy |
| --- | --- |
| Documents and navigations | Network only; on failure serve `/offline.html` |
| `/img/caicai/offline.svg` | Precache separately from the offline document; cache first within the static cache generation |
| `/_next/static/*` | Cache first, with network fallback |
| `/_next/image` | Cache first, FIFO 500, unversioned cache (no background revalidation) |
| `/api/*`, `/s/*`, `/companions/ponies-frame`, RSC payloads | Do not intercept (bypassed ahead of navigation handling) |
| `derpicdn.net` and the [media Worker](request-lines.md#media-delivery) | Do not intercept |

For Next.js scripts and stylesheets, check `Content-Type` before serving or storing a cache entry. Discard mismatches. On a miss, fetch once with `cache: 'no-store'` to bypass existing HTTP cache entries and prevent the browser from storing a `200` HTML fallback.

The exclusions preserve request identity:

- Documents contain the current feed seed, request-line policy and appearance cookies.
- `/api/*` covers all same-origin BFF handlers: `/api/v1/*` carries account data and `auth_bind` session cookies, while `/api/relay` and `/api/search/*` are dynamic API hops. `/api/media/*` streams media without server caching. The page owns [verified original reuse](request-lines.md#original-reuse) independently of this worker. Never write a partial response to Cache Storage.
- `/s/*` serves dynamic short-link redirects and must bypass navigation caching.
- `/companions/ponies-frame` and iframe navigations must not receive `/offline.html` (which would paint an opaque offline page inside the fullscreen transparent companion layer).
- Cross-origin image responses are opaque. Caching them could retain a failed response and bypass the image loader's recovery.

## Updates and registration

Do not call `skipWaiting()` or `clients.claim()`. An active document may still lazy-load its build's chunks. A future “new version ready” prompt and its message handler must be introduced together; there is currently no update message handler.

[components/ServiceWorker.tsx](../components/ServiceWorker.tsx) registers on idle with `?v=<buildId>` and `updateViaCache: 'none'`. Keep the matching cache headers in `next.config.ts`.

Registration is disabled under `navigator.webdriver`. Plain-CDP probes do not set that flag, so they must send `Network.setBypassServiceWorker` before installing network stubs. The Service Worker probe must retain worker control.

## Offline behaviour

`public/offline.html` is a static, script-free document. It can be served at any failed navigation URL without route hydration. Its default-palette colours are a deliberate exception to token-only styling because the application stylesheet is unavailable.

Next's `experimental.useOffline` keeps soft navigation, prefetch, RSC fetches and Server Actions pending across a disconnection. It does not replace the hard-refresh fallback.

`OfflineBanner` is shell chrome below the app bar, included in `--app-chrome-bottom`, with a separate status region. It opens after one second continuously offline and closes after 1.5 seconds continuously online; do not bind its layout directly to every connectivity flip.

## Manifest and icons

- `app/manifest.ts` omits `theme_color`; `app/layout.tsx` supplies it from the selected palette cookie.
- `background_color` controls the installed application's splash.
- `bun run icons:write` generates 192 px, 512 px and maskable 512 px icons from the existing mark; `bun run icons` checks them.
- Maskable artwork stays inside the 80%-diameter safe circle. Update the mark and generator together.

## Verification

Run `bun run check`, then `bun run perf:sw` for worker behaviour. Check installation icons after artwork changes.

The offline probe stops the server instead of emulating a page-only network failure: the worker fetches from its own thread.
