# Request lines and maintenance

[lib/route.ts](../lib/route.ts) resolves the site's API and media policies independently. PicPony's backend protocol is covered by [Backend API](backend-api.md).

## Policy and maintenance

The API switch controls browser reads of the Derpibooru API. PicPony requests (`/api/v1`), reverse search (`/api/search/*`), publication (`/api/v1/me/derpi/images`) and [media delivery](#media-delivery) have separate destinations.

A forced server policy overrides the local switch. Settings show the named API line with a forced-policy badge and hide the API switch.

`app/layout.tsx` renders `MaintenanceScreen` before route reads when maintenance is enabled. Staff retain the shell with a notice. `COOKIE_KEYS.maintenanceStaff` is an SSR hint corrected from the backend's `is_admin` answer in both directions, not authorization.

`lib/bootstrap.server.ts` consolidates cold SSR reads for routing policy, maintenance, system block tags and the public image blocklist into one `GET /api/v1/bootstrap` request tagged with all three invalidation tags, failing open with safe defaults when the backend is unreachable (omitting `blockFilters` and `blacklist` on the inlined fallback so the browser fetches live policy, filters and blocklist through `ensureRoutePolicy()`). The development-only `devMaintenancePreview` cookie previews the screen without changing the backend switch.

## Line mapping

| API line | Destination |
| --- | --- |
| `direct` | Original `trixiebooru.org/api/v1/json/...` URL |
| `picpony_api` | Same-origin `/api/relay?url=…&xp_user=…` → `cdn.picpony.top/relay` with a `derpibooru.org` target |
| `third_party` | One configured HTTPS origin with the original API path and query, subject to [key forwarding](#api-keys-and-rate-limits) |

`auto` uses the synced API relay preference (on by default: `picpony_api`; off: `direct`). An unknown policy or invalid third-party origin resolves to `auto`. There is no per-request load balancing. [Anonymous SSR reads](data-requests.md#home-cache-and-filtering) go directly to the gallery upstream.

Use the inline policy when available. On a bootstrap miss the browser reads the policy and missing public rules concurrently and applies the line as soon as it arrives. `重新检测` only reloads `/api/v1/routing-policy`. Gallery requests wait at most 2 seconds, then use the last known policy or `auto`. Late results affect subsequent requests; an older response cannot undo a newer refresh or an acknowledged save.

## Media delivery

`媒体加速` defaults to off. An opt-in stores `true` in `LS_KEYS.mediaAcceleration` and its SSR mirror `COOKIE_KEYS.mediaAcceleration`. The device chooses `Cloudflare` (`worker`, default), the local relay `香港中转` (`relay`) or the remote relay `台湾中转` (`taiwan`, when available). Only non-default choices need a `mediaMethod` cookie and `picpony_media_method` local preference. A site override never changes these values or forces parallel transfers.

Rust owns `force_media_acceleration` in the public policy and bootstrap. When true, [the website](#site-wide-acceleration-and-traffic) can pin any available method, or leave the method to the device. A missing or invalid pin means the device chooses. The SSR bootstrap and the existing `/api/v1/routing-policy` refresh resolve the same pin. Only the method (`forced_media_method`), never usage or limits, is public. Keep the pin read-only in settings and restore both device choices when the override ends. A save applies immediately in the editing document and invalidates the bootstrap tag. Other documents update on reload or `重新检测`.

Preconnect to `derpicdn.net` and, only when selected, the Worker or remote relay origin. The local relay reuses the site origin. `MediaSizeProvider` hydrates from the same SSR snapshot. Apply [media routing](../lib/mediaRoute.ts) after choosing a rendition or codec. No HEAD request or implicit race.

| Request | First destination | On failure |
| --- | --- | --- |
| Production still thumbnail | `/_next/image` with canonical input | Direct CDN |
| `thumb*`, `small`, `medium`, gallery previews and posters | Direct CDN | Stay direct; [optional card previews](scrolling.md#video-cards) do not retry automatically |
| Public `large`, `tall`, `full` and `view` | Selected accelerator: Cloudflare Worker, the local relay at `/api/media/img/…` or the remote HTTPS relay at `/img/…`. Otherwise direct CDN | Switch from the selected accelerator to direct CDN once |
| Original and ZIP downloads | Same as above, subject to [parallel mode](#original-image-connection) | Recover an unfinished range or discard an invalid assembly; no replay after cancellation or while offline |

Use `useMediaUrl()` for large rendered media and `currentMediaUrl()` for matching warmups and downloads. Keep source records, share links, history, translation and optimizer inputs canonical. Never route private paths, site assets, arbitrary hosts or query parameters through any accelerator. Keep time fragments intact; `?retry=` requests always go direct. The explicit open-original link is independent. See [image delivery](scrolling.md#image-delivery-and-ssr) for the retry budget.

### Original image connection

Resolve a confirmed open, Save or ZIP entry once. Never probe with HEAD, race whole files or change the chosen lines during a transfer. The browser negotiates the connections. Keep share URLs and source records canonical.

| Mode | Requests |
| --- | --- |
| Parallel, acceleration off | Two independent ranges on DerpiCDN |
| Parallel, acceleration on | First range on DerpiCDN, second on the selected accelerator |
| Parallel off or ineligible | One ordinary request on the selected line (DerpiCDN when acceleration is off) |

`并行加载` is a separate default-on device setting (`picpony_parallel_media`, stored as `false` only when disabled). [The range reader](../lib/mediaParts.ts) requires a public original image, its published SHA-512 and size (1–64 MiB), Web Crypto and an online connection without Save-Data or a 2G indication. Never use an original digest for a resized image. Gallery, resized detail, slideshow, video and speed-test traffic do not enter the range reader.

A new parallel viewer also requires a still image and `ImageDecoder`. Otherwise use the native image. Pin the requested URL for the preload, viewer and Save until close, including after a preference change in another tab. If detail and original name the same file, keep the detail route. A native Save uses an ordinary GET so the browser can reuse a cacheable response. A parallel viewer and Save share one transfer in either order. Closing the viewer cancels work unless a save still needs it.

### Range ownership and recovery

- Assign adjacent ranges in file order, starting at 512 KiB per lane. A free lane immediately takes more unclaimed bytes. Fast reads grow up to 4 MiB. The viewer can decode only the continuous prefix; out-of-order bytes count toward transfer progress but cannot paint through a hole.
- Validate the status, media type, length and any exposed `Content-Range` (direct CORS may hide it). Stop reading at the exact byte boundary instead of waiting for a delayed EOF. A rejected or broken range retires that lane. Preserve the bytes it already supplied. If the selected line ignores Range and starts a valid 200 before any bytes are accepted, use it as the whole file instead of requesting it again.
- If a range blocks the visible prefix or the end of the file, compare its estimated finish time with the idle lane’s observed transfer time. Reassign a clear straggler immediately. Give a fresh or nearly finished last request a bounded finish window, with no more than one second of silence. Revoke the old owner before requesting only its unread suffix. The survivor can take all remaining unassigned bytes in one read.
- Only a matching full-file digest can supply a parallel open, Save or ZIP entry. Allow at most one verified whole-file GET: use the selected line when both lanes explicitly reject ranges without supplying data, or direct CDN for a broken or corrupt assembly. Reset the preview before that read. Never restart a failed shared job as a native image. Cancellation, offline state and ZIP expiry do not start recovery. The ZIP deadline spans all attempts.

### Media speed test

`媒体线路测速` in [settings](../app/settings/MediaSpeedTest.tsx) is manual even when acceleration is forced. No probe runs on mount, policy refresh or toggle. Results are not saved and cannot change the selected route. Keep the traffic cost visible before starting. The results show speed and average time; `连接详情` expands optional connection observations.

[The probe](../lib/mediaSpeed.ts) downloads the same 5,375,507-byte public PNG sequentially for three rounds. Each start or retest shuffles the lines once, then rotates the order by one place per round. Each line gets three different positions; result rows keep their usual order. A complete test uses 9 reads (48.4 MB) for three lines or 12 reads (64.5 MB) for four. Omit credentials and reject redirects, cache, parallel splitting and automatic fallback. Each relay charges only its own reads.

Each sample includes connection setup through the last byte. Show the mean time per image and total bytes divided by total time per line. Compare only lines that finish every round. Report time saved relative to the runner-up; lines within 5% of the fastest are shown as similar. A failed, incomplete or timed-out sample (60 seconds per transfer) skips the rest of that line without fallback. Cancelling or leaving the page aborts the run.

Successful CORS fetches to a Worker can supply `X-Media-Protocol`, `X-Media-Family` and `X-Media-Colo` for each of the existing transfers. Count the observed combinations together; do not infer missing fields from other samples or another request. The colo is the ingress, not the Worker placement. Direct CDN and relay results have no Worker diagnostics.

### Streaming relay and budget

[The local relay](../lib/mediaRelay.server.ts) accepts same-origin GET and HEAD for dated public large media. It uses a fixed HTTPS CDN origin, no query strings, no redirects or caller credentials, and validates one Range and the matching media type. The relay uses `Host` and `X-Forwarded-Proto` to check the request origin. If TLS terminates earlier, the public-origin fallback requires `Sec-Fetch-Site: same-origin`, an exact HTTPS member of `SITE_HOSTS`, and matching Origin and Referer when both exist. Responses set `X-Accel-Buffering: no` and `Cache-Control: private, no-store, no-transform`. Do not cache the media in Next, the service worker or on server disk.

The [usage ledger](../lib/mediaQuota.server.ts) uses `node:sqlite` and persists across restarts. Processes serving the same relay must share one ledger. Each reservation is atomic; storage errors stop relay service (503).

The local and remote relays default to 100 GB and 300 GB per month respectively (decimal GB). Each relay has one independent site-wide allowance shared by incoming and outgoing transfers. Each counter resets on the first read or reservation of the next Asia/Shanghai calendar month. Reserve 32 KiB per request plus 64 KiB in each direction for the start of a GET, then grants of at most 256 KiB in each direction before forwarding. Unused grants are not refunded. A known closed body never needs a new grant to check EOF. This is conservative application accounting, not the provider’s meter for the entire machine, TCP retransmissions or TLS. A refused initial grant returns 429 with `X-Media-Quota: exhausted` before origin contact; refusal midstream, expiry or cancellation aborts the stream. Rate-limit 429 responses are separate. The normal fallback is direct, never a different paid route.

### Site-wide acceleration and traffic

The [routes panel](../components/admin/siteTools/RoutesTab.tsx) reads both ledgers with the administrator policy request, never by polling. Only the [website server](../lib/taiwanMedia.server.ts) reads or adjusts remote usage after administrator authentication. A failed read leaves the meter unavailable, not zero. Each meter counts traffic reserved by its own relay, not machine-wide network use.

Adjust the monthly cap or enter a corrected total in decimal GB (0–1,000). A blank correction leaves all usage intact. A correction applies the difference from the displayed reading so concurrent reservations survive. Zero usage clears the displayed amount; a zero cap stops new grants. Lowering the cap never erases usage. Only usage resets each month.

The [website adapter](../lib/mediaControl.server.ts) removes `media_control` from the policy PUT before forwarding the Rust DTO. Rust authenticates the administrator, bound session, CSRF token and write receipt. Only a newly accepted save may update the pin and local meter. An optional `media_control.taiwan` adjustment follows a successful local update and carries its own month and version. Each store checks both before applying a change. The stores do not share a transaction: a conflict or unconfirmed adjustment after an accepted save returns 409. On a media conflict the editor independently refreshes the public policy and the administrator snapshot without replaying the write. An unrelated PUT does not wait on a remote read; the subsequent panel refresh fetches both ledgers.

The website keeps the v1 table, constraints and schema version; the remote relay pin is an extra row keyed to the administrator revision in the same transaction. The previous website release still reads and charges the same balance and treats a remote relay pin as user choice. Editing under that release supersedes the extra pin. Existing standalone v2 ledgers are accepted without rebuilding or resetting usage.

Verify with `node --test tests/unit/mediaControl.test.mjs tests/unit/mediaQuota.test.mjs`. After a production build, run `node tests/browser/run.mjs --script=tests/browser/adminMedia.py` and `node tests/browser/run.mjs --script=tests/browser/mediaRoute.py` using local fixtures.

### Media Worker

The [Worker](../workers/derpi-media.mjs) accepts public dated `view` and rendition paths only. It validates media MIME, permits GET, HEAD and local CORS preflight, never follows redirects or forwards caller credentials, and streams the upstream body. Single byte ranges, validators and 416 responses are preserved. Full public files can be reused in the browser; partial responses and errors are not cached. Origin and referrer checks are hotlink deterrents, not authorization.

## API keys and rate limits

- The public gallery, featured image and aggregate counters run anonymously. Private favourites, uploads and filter imports always use the [signed-in API](backend-api.md). Only the backend can attach the account key to a fixed Derpibooru operation through its loopback relay. The browser’s line preference and `global_api_third_party_pass_api_key` cannot change this route.
- Publication stages the file at `/api/v1/me/uploads/works` and submits its URL to `/api/v1/me/derpi/images`. The backend checks the signed-in owner and the credential revision. Never replay an unconfirmed submission.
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

The active publish request has a 105-second BFF budget for the backend’s 90-second relay call. The legacy caller-key route `app/api/upload/submit/route.ts` has no account access and is not a fallback. It proxies Derpibooru submissions through the relay with `BODY_IDLE_MS` (30 s) stall pacing (`408 BODY_STALLED`), client abort cancellation (`499`) and a 512 KiB `BODY_TOO_LARGE` (`413`) ceiling.

`app/api/search/[...path]/route.ts` proxies reverse image search under `/api/search/*` (replacing the former raw `/search-api/*` rewrite):

- Allow `POST` only for `api/upload-search` (multipart, 20 MiB cap, `BODY_IDLE_MS` pacing) and `api/reverse-search` (JSON, 64 KiB cap buffered whole with `Content-Length`); answer `404` for any other path.
- Strip incoming credentials (`Cookie`, `Authorization`, `X-CSRF-Token`) and upstream `Server`, `X-Powered-By`, `Set-Cookie` and CORS headers.
- Reject upstream redirects and non-JSON responses.
- The Rust backend's assistant tool `search_by_image` also posts to `api/upload-search`, server to server without credentials, with a picture the user attached to the chat. The route's per-address ceiling therefore counts every assistant search as one address.

All sandboxed handlers (`/api/v1/*`, `/api/relay`, `/api/upload/submit`, `/api/search/*`, `/api/media/*`, `/s/*`) and `rateLimited()` 429 answers emit `SANDBOX_HEADERS` (`Cache-Control: private, no-store`, `X-Content-Type-Options: nosniff`, `Content-Security-Policy: sandbox; default-src 'none'; frame-ancestors 'none'`, `X-Robots-Tag: noindex, nofollow`) from [lib/routeResponse.server.ts](../lib/routeResponse.server.ts).

`next.config.ts` applies `frame-ancestors 'self'`, `X-Frame-Options`, `nosniff` and `strict-origin-when-cross-origin` to every path except the sandboxed handlers (`/api/v1/*`, `/api/relay`, `/api/upload/submit`, `/api/search/*`, `/api/media/*`, `/s/*`) and `/companions/ponies-frame`, whose handlers own their policies; a second config policy replaces the handler's CSP. Catch-all prefixes require a trailing slash and exact handlers match whole segments, so bare `/api/v1`, `/api/search`, `/api/media`, `/s` HTML 404s, app routes (`/search`, `/settings`, `/shop`, `/stats`, `/subscriptions`, `/upload`) and static `/companions/*.js` assets retain the application's security headers. Proxies remove upstream server-identifying headers.

Short links are created through `POST /api/v1/share-links`. Visiting `/s/<id>` redirects to the backend's preview page with `SANDBOX_HEADERS` instead of serving its user-supplied HTML from this origin. [app/robots.ts](../app/robots.ts) allows `/`, `/s/` and `/api/v1/share-links/` (via RFC 9309 longest-match so chat link-preview crawlers can fetch short links and share preview images while `X-Robots-Tag: noindex, nofollow` keeps them out of search indexes) and disallows `/_next/image`, `/api/`, `/admin`, `/perf`, `/settings`, `/messages`, `/claim-badge` and `/favorites/privacy/`.

## Verification

For media changes run `node --test tests/unit/media*.test.mjs tests/unit/derpiMediaWorker.test.mjs tests/unit/downloadFallback.test.mjs`. After a production build, run `node tests/browser/run.mjs --script=tests/browser/mediaRoute.py`, `node tests/browser/run.mjs --script=tests/browser/mediaParts.py` and `bun run test:card-video`.

Run `bun run check`; focused suites include `tests/unit/dataLayer.test.mjs`, `tests/unit/dataBoundaries.test.mjs`, `tests/unit/apiErrors.test.mjs`, `tests/unit/siteStatus.test.mjs`, `tests/unit/apiTransport.test.mjs` and `tests/unit/proxyPacing.test.mjs`. Changes to screen reads also require `bun run net:audit`.
