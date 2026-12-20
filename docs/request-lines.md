# Request lines and maintenance

[lib/route.ts](../lib/route.ts) resolves the site's API and media policies independently. PicPony's backend protocol is covered by [Backend API](backend-api.md).

## Policy and maintenance

The API switch controls browser reads of the Derpibooru API. PicPony requests (`/api/v1`), reverse search (`/api/search/*`), publication (`/api/upload/submit`) and [media delivery](#media-delivery) have separate destinations.

A forced server policy overrides the local switch. Settings show the named API line with a forced-policy badge and hide the API switch.

`app/layout.tsx` renders `MaintenanceScreen` before route reads when maintenance is enabled. Staff retain the shell with a notice. `COOKIE_KEYS.maintenanceStaff` is an SSR hint corrected from the backend's `is_admin` answer in both directions, not authorization.

`lib/bootstrap.server.ts` consolidates cold SSR reads for routing policy, maintenance, system block tags and the public image blocklist into one `GET /api/v1/bootstrap` request tagged with all three invalidation tags, failing open with safe defaults when the backend is unreachable (omitting `blockFilters` and `blacklist` on the inlined fallback so the browser fetches live policy, filters and blocklist through `ensureRoutePolicy()`). The development-only `devMaintenancePreview` cookie previews the screen without changing the backend switch.

## Line mapping

| API line | Destination |
| --- | --- |
| `direct` | Original `trixiebooru.org/api/v1/json/...` URL |
| `picpony_api` | Same-origin `/api/relay?url=…&xp_user=…` → `cdn.picpony.top/relay` with a `derpibooru.org` target |
| `third_party` | One configured HTTPS origin with the original API path and query, subject to [key forwarding](#api-keys-and-rate-limits) |

`auto` uses the synced `useHongKongRelay` preference (on by default: `picpony_api`; off: `direct`). An unknown policy or invalid third-party origin resolves to `auto`. There is no per-request load balancing. [Anonymous SSR reads](data-requests.md#home-cache-and-filtering) go directly to the gallery upstream.

Use the inline policy when available. On a bootstrap miss the browser reads the policy and missing public rules concurrently and applies the line as soon as it arrives. `重新检测` only reloads `/api/v1/routing-policy`. Gallery requests wait at most 2 seconds, then use the last known policy or `auto`. Late results affect subsequent requests; an older response cannot undo a newer refresh or an acknowledged save.

## Media delivery

`媒体加速` defaults to on. Only an opt-out stores `false` in `LS_KEYS.mediaAcceleration` and its SSR mirror `COOKIE_KEYS.mediaAcceleration`. `强制使用媒体加速线路` enables the same size-based routing without overwriting the device choice. Removing the override restores that choice.

The public `policy.force_media_acceleration` boolean arrives with `/api/v1/routing-policy` and `routing_policy.policy` in `/api/v1/bootstrap`. Missing means not forced. The existing `/api/v1/admin/api-route-policy` editor sends `force_media_acceleration` and reads `global_force_media_acceleration`. A successful save updates this document and invalidates the bootstrap tag. Other documents see the change on reload or `重新检测`, not via push.

The layout preconnects to `derpicdn.net` and, when enabled, `derpicdn.muyni.dpdns.org`. `MediaSizeProvider` hydrates from the same SSR snapshot. Apply [media routing](../lib/mediaRoute.ts) after choosing a rendition or codec, without a HEAD probe or parallel race.

| Request | First destination | On failure |
| --- | --- | --- |
| Production still thumbnail | `/_next/image` with canonical input | Direct CDN |
| `thumb*`, `small`, `medium`, gallery previews and posters | Direct CDN | Stay direct; [optional card previews](scrolling.md#video-cards) do not retry automatically |
| Public `large`, `tall`, `full` and `view` | Worker when enabled, otherwise direct CDN | Switch from Worker to direct CDN once |
| Single and ZIP downloads | Same rule as the original file | Discard partial data and restart once on direct CDN; no replay after cancellation or while offline |

Use `useMediaUrl()` for large rendered media and `currentMediaUrl()` for matching warmups and downloads. Keep source records, share links, history, translation and optimizer inputs canonical. Never route private paths, site assets, arbitrary hosts or query parameters through the Worker. Keep time fragments intact; `?retry=` requests always go direct. The explicit open-original link is independent. See [image delivery](scrolling.md#image-delivery-and-ssr) for the retry budget.

### Original image connection

On a confirmed single-image zoom, [the transport decision](../lib/originalTransport.ts) may try anonymous CORS once per tab. Only use the last real `img` or image `link` transfer for the displayed Worker A detail, completed in the last minute. It must report both `h2` and IPv6. Skip the attempt for an identical or previously requested original, a CDN fallback, animation, video, translation, slideshow, cache hit or unavailable timing or storage. Store only a one-bit attempt marker in session storage.

The preload and the viewer use the same URL and credentials mode. This can give the browser a new connection opportunity, not a guarantee of IPv4 or HTTP/3. Do not add a probe, retry, preconnect, hostname or forced protocol. The Worker sets `Timing-Allow-Origin` to the verified site origin for resource timing and reports the address family as the `ppaf` server-timing description on image responses. Neither field contains a client address.

### Media speed test

`媒体线路测速` in [settings](../app/settings/MediaSpeedTest.tsx) is manual, even when the administrator pins acceleration. It never saves results or changes the active line. A is the existing acceleration Worker. B (`derpicdn.lumiuwu.dpdns.org`) is a test-only Worker: no preconnect, viewer, download or fallback uses B. No probe runs on mount, policy refresh or toggle.

[The probe](../lib/mediaSpeed.ts) downloads the same 5,375,507-byte public PNG nine times (about 48.4 MB total). The three rounds run direct → A → B, A → B → direct, then B → direct → A. Reads are sequential, omit credentials, bypass the browser cache and reject redirects.

Each sample includes connection setup through the last byte. Show the mean time per image and total bytes divided by total time per line. Compare only lines that finish all three rounds. Report time saved relative to the runner-up; lines within 5% of the fastest are shown as similar. A failed, incomplete or timed-out sample (60 seconds per transfer) skips the rest of that line without fallback. Cancelling or leaving the page aborts the run.

Successful Worker GETs can supply `X-Media-Protocol`, `X-Media-Family` and `X-Media-Colo` for each of the existing transfers. Count the observed combinations together; do not infer missing fields from other samples or another request. The colo is the ingress, not the Worker placement. Direct CDN results have no Worker diagnostics.

### Deploy the media Worker

1. Deploy [workers/derpi-media.mjs](../workers/derpi-media.mjs) as a Cloudflare module Worker on `derpicdn.muyni.dpdns.org`. For the independent test Worker B, change only the host to `derpicdn.lumiuwu.dpdns.org` in its copy. Keep one exact HTTPS hostname per deployment. No bindings are needed. The root and `workers.dev` are not production routes.
   If the zone uses [Cloudflare Hotlink Protection](https://developers.cloudflare.com/waf/tools/scrape-shield/hotlink-protection/), use a configuration rule to turn that feature off only for `(http.host eq "derpicdn.muyni.dpdns.org" and starts_with(http.request.uri.path, "/img/"))`. Otherwise Cloudflare can reject legitimate cross-site image requests with 1011 before the Worker runs, even when videos work. Keep the Worker’s own origin and referrer checks.
2. Verify a public PNG, a WebM byte range and a CORS download from the site before shipping the frontend. Requests without the site headers can return 403; a top-level document request is not a media test. A valid `Range: bytes=0-1023` request should return 206 and a matching `Content-Range` when the source supports ranges.
3. Back up PostgreSQL. Run `migrate` with the **new** Rust binary to apply its embedded `0062_force_media_acceleration.sql` migration, then start the backend. `serve` does not run migrations. An older binary may reject the newer schema.
4. Deploy the frontend. Do not enable the override until both user choices work. Revert the frontend before removing the Worker: turning off the override does not change the default.

Example smoke check after the custom domain is bound (expect `206`, `video/webm` and `Content-Range: bytes 0-1023/…` for this public sample):

```sh
curl -sS -D - -o /dev/null -H 'Origin: https://dev.picpony.top' -r 0-1023 https://derpicdn.muyni.dpdns.org/img/view/2022/6/23/2893510.webm
```

The Worker accepts public dated `view` and rendition paths only. It validates media MIME, permits GET, HEAD and local CORS preflight, never follows redirects or forwards caller credentials, and streams the upstream body. Single byte ranges, validators and 416 responses are preserved. Full public files can be reused in the browser; partial responses and errors are not cached. Origin and referrer checks are hotlink deterrents, not authorization. Configure traffic limits at the edge as appropriate.

## API keys and rate limits

- `third_party` strips `key=` unless `global_api_third_party_pass_api_key` is enabled. Optional-key reads such as the featured image can run anonymously. When forwarding is disabled, requests marked `requiresKey` (personal favourites and filter imports) go straight to `picpony_api`, without first contacting the third party.
- `applyApiLineToWrite` bypasses the read relay and sends a keyed write to the original host if a third party cannot receive the key. Publication always stages the file at `/api/v1/me/uploads/works` and submits its URL through `/api/upload/submit` to the relay. Do not replay a write after an unknown outcome.
- `xp_user` is an untrusted accounting label, never identity or authorization.
- `/api/relay`, `/api/upload/submit` and `/api/search/*` are limited per client address (validated `X-Real-IP`, else the last validated `X-Forwarded-For` hop): 600 reads per minute, 30 submissions per ten minutes and 60 reverse-image searches per minute. Exceeding a limit returns 429 with `SANDBOX_HEADERS`.

Keys forwarded in URL queries can reach access logs on this server and the relay. Keep the key-stripping branch working even when an administrator enables forwarding.

The current caches and rate limits are process-local. Multi-instance deployment requires the shared storage described in the [architecture guide](architecture-guide.md#deployment).

## Failure and recovery

A gallery read fixes its destination before the first attempt. Changing a preference cannot send a retry to another host. If the third-party destination or key permission no longer permits the original request, retries stop. Server-side relay alerts (`/relay/origin-alert` and `/relay/origin-recovered`) can switch the site policy to a configured third party and back; the browser sees it on the next policy read.

| Rule | Value or behaviour |
| --- | --- |
| In-place retries | Up to 3 attempts (300 ms / 600 ms backoff) |
| API attempt deadline | 12 seconds |
| Whole retry ladder | 25 seconds, including pauses |

Only GET/HEAD network failures, attempt timeouts and `500`/`502`/`503`/`504` retry. Cancellation, any 4xx (including anonymous `403` and `429`) and `501` stop immediately. Exhausted failures retain their last status in `ApiError`. A user search’s `400` is `kind: 'syntax'` and does not offer a retry action.

Admin service-line checks probe direct `derpicdn.net` reachability with a decoded `Image()` (`probeImage`), not an opaque `no-cors` fetch.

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

For media changes, run `node --test tests/unit/mediaRoute.test.mjs tests/unit/mediaSpeed.test.mjs tests/unit/derpiMediaWorker.test.mjs` and, after a production build, `node tests/browser/run.mjs --script=tests/browser/mediaRoute.py` and `bun run test:card-video`.

Run `bun run check`; focused suites include `tests/unit/dataLayer.test.mjs`, `tests/unit/dataBoundaries.test.mjs`, `tests/unit/apiErrors.test.mjs`, `tests/unit/siteStatus.test.mjs`, `tests/unit/apiTransport.test.mjs` and `tests/unit/proxyPacing.test.mjs`. Changes to screen reads also require `bun run net:audit`.
