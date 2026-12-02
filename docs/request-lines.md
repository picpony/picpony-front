# Request lines and maintenance

Server-pushed Derpibooru API/image routing and maintenance state. [lib/route.ts](../lib/route.ts) owns policy; PicPony's own backend protocol is covered by [Backend API](backend-api.md).

## Policy and maintenance

API and image lines are independent. They do not change PicPony's `/api/v1`, avatars, banners or asset origin.

A forced server policy overrides local switches. Settings show the named line with a forced-policy badge and hide switches for that axis.

`app/layout.tsx` renders `MaintenanceScreen` before route reads when maintenance is enabled. Staff retain the shell with a notice. `COOKIE_KEYS.maintenanceStaff` is an SSR hint corrected from the backend's `is_admin` answer in both directions, not authorization.

`lib/bootstrap.server.ts` consolidates cold SSR reads for routing policy, maintenance, system block tags and the public image blocklist into one `GET /api/v1/bootstrap` request tagged with all three invalidation tags, failing open with safe defaults when the backend is unreachable. The development-only `devMaintenancePreview` cookie previews the screen without changing the backend switch.

## Line mapping

| API line | Destination |
| --- | --- |
| `direct` | Canonical `trixiebooru.org/api/v1/json/...` |
| `api_accel` | `PROXY_API_BASE` plus encoded Derpibooru URL; GET / HEAD / OPTIONS only |
| `picpony_api` | Same-origin `/api/relay?url=…&xp_user=…` |
| `third_party` | Admin-supplied origin with the Derpibooru path and query |

| Image line | Destination |
| --- | --- |
| `direct` | Canonical `derpicdn.net` URL |
| `cdn` | `IMAGE_CDN_BASE` plus encoded URL (images and GIFs only; `.webm`/`.mp4` video URLs bypass `cdn` to `direct`) |
| `picpony` | `IMAGE_WORKER_BASE` plus encoded URL and thumbnail marker |

Apply policy per request over a canonical URL. Do not mutate exported base constants.

`proxyFetch` awaits `ensureRoutePolicy()` on every call. The policy promise never rejects and waits at most two seconds when the document has no policy. A failure retains `auto`; a later answer governs subsequent requests.

`applyImageLine` runs in `lib/api/derpi.ts` for every image-bearing response. It strips an existing wrapper before applying the current policy, including forced direct.

## API keys and rate limits

- A keyed read on `api_accel` uses the same-origin relay so the third-party acceleration Worker does not receive the key.
- `third_party` strips `key=` unless `global_api_third_party_pass_api_key` is enabled.
- A write on a third-party line goes directly to Derpibooru through `applyApiLineToWrite`.
- `xp_user` is an untrusted accounting label, never identity or authorization.
- `/api/relay`, `/api/upload/submit` and `/api/search/*` are limited per client address (validated `X-Real-IP`, else the last validated `X-Forwarded-For` hop): 600 reads per minute, 30 submissions per ten minutes and 60 reverse-image searches per minute. Exceeding a limit returns 429 with `SANDBOX_HEADERS`.

Keys forwarded in URL queries can reach access logs on this server and the relay. Keep the key-stripping branch working even when an administrator enables forwarding.

The current caches and rate limits are process-local. Multi-instance deployment requires the shared storage described in the [architecture guide](architecture-guide.md#deployment).

## Failure and recovery

Forced API lines and `picpony_api` retry in place under the existing three-attempt policy; they do not silently change origin. Forced image lines also stay on the selected line, correcting a pre-policy URL if necessary (except `.webm`/`.mp4` video URLs under forced `cdn`, which step to `direct` because `wsrv.nl` is image-only).

Under `auto`, `useHongKongRelay` defaults on. The relay has no failover. For users who disable it, the reachable ladder is direct → acceleration → direct with cooldown.

| Rule | Value or behaviour |
| --- | --- |
| API cooldown | 30 seconds; ten minutes after 403 / 503 |
| Direct recovery probe | After ten seconds, then exponential backoff up to ten minutes |
| API attempt deadline | 12 seconds |
| Whole retry ladder | 25 seconds, including pauses |
| Line notices | Once per line notice per session |

Only network failures and designated proxy statuses retry. Cancellation, 429 and keyed-request 403 must not trigger failover. A GET resolves only with an OK response; exhausted failures retain their last status in `ApiError`. A user search's 400 is `kind: 'syntax'` and does not offer a retry action.

Image probes use a decoded `Image()`, not an opaque no-CORS fetch. Probing starts after an actual image failure or a recovery probe, not at boot. Both hosts use three distinct failed URLs within ten seconds before degrading.

## Relay and response boundaries

`app/api/relay/route.ts` makes the server-side hop required by the relay's Origin allowlist:

- Forward GET / HEAD only, handling `HEAD`, `204` and `205` null-body responses cleanly.
- Validate protocol, host, port, credentials and path. Path validation prevents serving third-party HTML from this origin.
- Reject redirects and non-JSON upstream bodies (upstream 4xx statuses pass through as JSON errors without the upstream body).
- Bound and validate `xp_user`.
- Preserve the handler's response sandbox policy.

`app/api/upload/submit/route.ts` proxies Derpibooru submissions through the relay with `BODY_IDLE_MS` (30 s) stall pacing (`408 BODY_STALLED`), client abort cancellation (`499`) and a 512 KiB `BODY_TOO_LARGE` (`413`) ceiling.

`app/api/search/[...path]/route.ts` proxies reverse image search under `/api/search/*` (replacing the former raw `/search-api/*` rewrite):

- Allow `POST` only for `api/upload-search` (multipart, 20 MiB cap, `BODY_IDLE_MS` pacing) and `api/reverse-search` (JSON, 64 KiB cap buffered whole with `Content-Length`); answer `404` for any other path.
- Strip incoming credentials (`Cookie`, `Authorization`, `X-CSRF-Token`) and upstream `Server`, `X-Powered-By`, `Set-Cookie` and CORS headers.
- Reject upstream redirects and non-JSON responses.
- The Rust backend's assistant tool `search_by_image` also posts to `api/upload-search`, server to server without credentials, with a picture the user attached to the chat. The route's per-address ceiling therefore counts every assistant search as one address.

All five route handlers (`/api/v1/*`, `/api/relay`, `/api/upload/submit`, `/api/search/*`, `/s/*`) and `rateLimited()` 429 answers emit `SANDBOX_HEADERS` (`Cache-Control: private, no-store`, `X-Content-Type-Options: nosniff`, `Content-Security-Policy: sandbox; default-src 'none'; frame-ancestors 'none'`, `X-Robots-Tag: noindex, nofollow`) from [lib/routeResponse.server.ts](../lib/routeResponse.server.ts).

`next.config.ts` applies `frame-ancestors 'self'`, `X-Frame-Options`, `nosniff` and `strict-origin-when-cross-origin` to every path except the five sandboxed handlers (`/api/v1/*`, `/api/relay`, `/api/upload/submit`, `/api/search/*`, `/s/*`) and `/companions/ponies-frame`, whose handlers own their policies; a second config policy replaces the handler's CSP. Catch-all prefixes require a trailing slash and exact handlers match whole segments, so bare `/api/v1`, `/api/search`, `/s` HTML 404s, app routes (`/search`, `/settings`, `/shop`, `/stats`, `/subscriptions`, `/upload`) and static `/companions/*.js` assets retain the application's security headers. Proxies remove upstream server-identifying headers.

Short links are created through `POST /api/v1/share-links`. Visiting `/s/<id>` redirects to the backend's preview page with `SANDBOX_HEADERS` instead of serving its user-supplied HTML from this origin. [app/robots.ts](../app/robots.ts) allows `/`, `/s/` and `/api/v1/share-links/` (via RFC 9309 longest-match so chat link-preview crawlers can fetch short links and share preview images while `X-Robots-Tag: noindex, nofollow` keeps them out of search indexes) and disallows `/_next/image`, `/api/`, `/admin`, `/perf`, `/settings`, `/messages`, `/claim-badge` and `/favorites/privacy/`.

## Verification

Run `bun run check`; routing and handler boundaries are covered by `tests/unit/dataBoundaries.test.mjs`, `tests/unit/routeFallback.test.mjs`, `tests/unit/siteStatus.test.mjs`, `tests/unit/apiTransport.test.mjs` and `tests/unit/proxyPacing.test.mjs`. Changes to screen reads also require `bun run net:audit`.
