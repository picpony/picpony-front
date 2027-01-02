# Request lines and maintenance

[lib/route.ts](../lib/route.ts) resolves the site's API and media policies independently. PicPony's backend protocol is covered by [Backend API](backend-api.md).

## Gallery scheduler

The optional node flag `disable_cooldown` defaults to false. When enabled it suppresses local backoff for ordinary transport, payload and gateway failures, including relay busy/timeout. Attempts still count, and the same read never revisits a failed node. Existing holds, origin protections (500/501), rate limits and explicit server waits remain binding. Saved fault rules are preserved. This switch applies to scheduled public reads, not legacy or shadow traffic.

[The editor](../components/admin/siteTools/SchedulerPanel.tsx) controls anonymous browser reads and a separate [account read policy](#api-keys-and-rate-limits). Its draft and revision are independent of the base API line and media budget. The default `legacy` mode uses the base policy. Shadow mode predicts a choice without sending an additional request. Otherwise the scheduler takes precedence even over a forced base line. Restoring a snapshot creates a draft; saving it creates a new revision and preserves active holds.

- [Selection](../lib/routePlan.ts): only anonymous GET/HEAD image searches, image IDs and tag searches with recognised parameters qualify. Fixed uses the first enabled node; ordered respects tier and position; equal and weighted use smooth weighted round robin within the first available tier; primary requires one main node, equal standby traffic and a final tier. One request visits a node at most once. Work is coalesced by revision, URL, method and cache mode. Count attempts separately from completed user operations.
- [Runtime](../lib/api/galleryScheduler.ts): concurrent reads share one `routing-state` request and reuse the answer for five seconds. For five seconds after adopting a legacy snapshot, a base relay read relies on the gateway’s per-request check instead of a duplicate browser check. This never authorizes a direct or custom read. A cancellation stops only that waiter. Node/operation cooldowns and half-open leases are stored by revision, with Web Locks when supported. The total attempt budget includes protection refreshes and lock waits. Explicit 502/503/504 and invalid data cool immediately, timeout and confirmed connection errors after two failures within a minute. Unreadable CORS failures stop without inferring a status. Half-open nodes need two successful trials. The primary resumes at 5/25/50/75 percent over the configured period, then fully.
- Restrictions take precedence over selection. A new gallery `500` or `501` pauses reads for at least 20 minutes or 60 seconds respectively, plus five seconds after the longer of that delay and `Retry-After`. An existing hold never restarts the clock. `429` or an explicit service pause (`503` with `Retry-After`, reported as `service_pause`) stops the request without failover. A later incident cannot shorten a hold.
- Anonymous samples carry only operation, revision, random event ID, node IDs, outcome codes and elapsed milliseconds. Flush up to 20 at a time, after 30 seconds or on page hide; restrictions are reported immediately. Delivery is best effort. The charts reflect accepted samples for the current revision, not full server traffic. Percentiles are histogram upper bounds. Client estimates are not authorization, billable usage, or proof of origin failure.
- The new endpoints are GET /api/v1/routing-state, POST /api/v1/routing-reports and GET/PUT /api/v1/admin/route-scheduler. Public bootstrap and routing policy include the optional scheduler snapshot. The admin PUT needs a live administrator, CSRF, a write receipt and the expected scheduler revision. The anonymous report never accepts a URL or a user-supplied IP.

Run `node --test tests/unit/routeScheduler.test.mjs`, then after a production build run `node tests/browser/run.mjs --script=tests/browser/routeScheduler.py`. Both use isolated fixtures.

### Owned PicPony API relay

The built-in `relay` node and the base `picpony_api` line share the [read-only hop](../app/api/relay/route.ts). Neither the base line nor the scheduler handles [account-bound reads](#api-keys-and-rate-limits). A custom origin never gains built-in privileges. Use an HTTPS origin without credentials, paths or queries. Custom nodes must allow browser CORS reads of errors and `Retry-After`. Only the browser contacts them.

[The gateway](../lib/galleryGate.server.ts) reads at most 4 KiB of the error envelope for at most one second. It accepts a top-level code, a nested error code or an exact legacy relay message. The larger of `retry_after` (seconds) and `Retry-After` (seconds or date) wins. The response contains a fixed error and headers, not upstream diagnostic text. Only the owned line interprets `X-PicPony-Relay` and `X-PicPony-Gallery-Stop`.

The gateway forwards the same validated client address chain as the API proxy. A source or global hold stops all gallery lines. A `shared` stop affects only the shared server exit, including this relay and anonymous SSR. Do not switch lines within a stopped request. Independent direct and custom reads remain eligible. Local holds survive reloads and are shared across tabs; device identity is not network identity.

| Signal | Scheduling and reporting |
| --- | --- |
| RELAY_BUSY / RELAY_TIMEOUT | Relay-only hold. The node rules relay_busy and relay_timeout are optional, 3–86400 seconds, default 3. Never shorten a longer server delay. A public read can transfer within the plan. A legacy read stops without replay. |
| ORIGIN_BLOCKED / ORIGIN_501 / raw 500 or 501 | New incident. Respect the configured 500/501 minimum plus the safety margin. No transfer. |
| ORIGIN_COOLDOWN / ORIGIN_501_PAUSE | Existing protection. Honor remaining seconds without restarting the incident. |
| CLIENT_COOLDOWN / 429 | Stop the source, not the node. The legacy mixed challenge/rate-limit message cannot prove a 501, so do not count it as one. |
| Unclassified relay 503 | Pause conservatively. No transfer on missing, oversized or malformed diagnostics. |

The admin snapshot is read on dashboard load or refresh, not by gallery requests. An unavailable reading is not zero load. Open the relay details to view concurrency, waiting requests and the relay's reported origin block, or open its management and error log pages separately. Busy and upstream timeout count as node faults; user limits and origin protection affect actual return rate but not node health. A request that never reached a second node is not a transfer. Only new restrictions may carry `retry_seconds` (1–86400).

## Policy and maintenance

The base API switch controls browser reads of the Derpibooru API outside the public-read scheduler. PicPony requests (`/api/v1`), reverse search (`/api/search/*`), publication (`/api/v1/me/derpi/images`) and [media delivery](#media-delivery) have separate destinations.

A forced base policy overrides the local switch. Settings show the named API line with a forced-policy badge and hide the API switch.

`app/layout.tsx` renders `MaintenanceScreen` before route reads when maintenance is enabled. Staff retain the shell with a notice. `COOKIE_KEYS.maintenanceStaff` is an SSR hint corrected from the backend's `is_admin` answer in both directions, not authorization.

`lib/bootstrap.server.ts` consolidates cold SSR reads for routing policy, maintenance, system block tags and the public image blocklist into one `GET /api/v1/bootstrap` request tagged with all three invalidation tags, failing open with safe defaults when the backend is unreachable (omitting `blockFilters` and `blacklist` on the inlined fallback so the browser fetches live policy, filters and blocklist through `ensureRoutePolicy()`). The development-only `devMaintenancePreview` cookie previews the screen without changing the backend switch.

### Testing draft API origins

Use 测试链接 in the PicPony API details or with the corresponding base policy selected. This sends one anonymous search through the same guarded relay URL as the scheduler, without an account label, API key, fallback or scheduler report. The relay snapshot is separate from this live check. A busy relay pauses relay probes only.

For third-party checks, use 测试链接 beside a custom scheduler origin or the base fallback list. The current browser checks each distinct HTTPS origin with one anonymous image search, without following redirects, sending credentials, saving the draft, changing trust or reporting scheduler samples. A successful result requires readable JSON matching the search contract. Results reflect this browser’s network and CORS access, not server reachability or authenticated routing. Probes respect gallery holds; a new restriction pauses further probes in the current page.

## Line mapping

| API line | Destination |
| --- | --- |
| `direct` | Original `trixiebooru.org/api/v1/json/...` URL |
| `picpony_api` | Same-origin `/api/relay?url=…&xp_user=…` → `cdn.picpony.top/relay` with a `derpibooru.org` target |
| `third_party` | One configured HTTPS origin with the original API path and [public query](#api-keys-and-rate-limits) |

`auto` uses the synced API relay preference (on by default: `picpony_api`; off: `direct`). An unknown policy or invalid third-party origin resolves to `auto`. The editor, SSR bootstrap and browser accept only HTTPS origins without credentials, paths, queries or fragments. The base lines do not perform per-request load balancing. [Anonymous SSR reads](data-requests.md#home-cache-and-filtering) go directly to the gallery upstream.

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

Resolve a confirmed open, Save or ZIP entry once. Never probe with HEAD, race whole files or change the chosen lines during a transfer. The browser negotiates the connections. Keep share URLs and source records canonical. The table describes [cache misses](#original-reuse).

| Mode | Requests |
| --- | --- |
| Parallel, acceleration off | Start two ranges on DerpiCDN. At most three concurrent direct reads per file. |
| Parallel, acceleration on | Start one direct range and one on the selected accelerator. At most two direct and one accelerated read per file. |
| Parallel off or ineligible | One ordinary request on the selected line (DerpiCDN when acceleration is off) |

`并行加载` is a separate default-on device setting (`picpony_parallel_media`, stored as `false` only when disabled). [The range reader](../lib/mediaParts.ts) requires a public `view` or `full` original, its published SHA-512 and size (1–64 MiB), Web Crypto and an online connection without a data-saving preference. A user-requested transfer is not speculative: browser network quality estimates do not disable it. Check the recorded format when present. Never use an original digest for a resized image or transcoded codec alternative.

- Use the same reader for stills, animated originals and WebM/MP4 files in Save and ZIP. Keep native video playback and seeking, gallery previews, resized detail, slideshows and speed tests independent. Do not turn playback into a whole-file download.
- A new still-image viewer needs `ImageDecoder` to start parallel reads. Animated originals use the completed verified `Blob` without partial decoding. A viewer and Save share one transfer in either order. Closing the viewer cancels work unless a save still needs it.
- Pin the URL for preload, viewing and Save until close, even after a preference change in another tab. If detail and original name the same file, keep the detail route. Native Save uses an ordinary GET so the browser can reuse a cacheable response.

### Original reuse

Check [detail access](data-requests.md#picture-detail-access) before offering a viewer or Save. For an eligible public original with a published size and SHA-512, the viewer, single-file saves and ZIP entries check the [verified file cache](../lib/originalCache.ts). Key the entry by canonical URL, size and digest, not by acceleration or parallel preferences. A miss keeps the original load mode: the native viewer preloads the selected URL, while parallel ranges can reuse a fresh whole-file HTTP cache entry. A whole-file recovery bypasses HTTP caching. The ZIP writer consumes the assembled bytes directly on a miss, without creating a second file-sized `Blob` for the cache. Never fetch an extra copy to populate a cache.

- Keep completed, full-length files only. Never store a partial response, a short PNG recovery, a decoded surface or a `blob:` URL. Each viewer releases its own URL. Do not reuse `no-store`, `no-cache` or stale responses.
- The document memo holds up to 64 MiB for at most five minutes, least recently used first for eviction. Clear it on page exit.
- Only if all contributing responses have explicit freshness, asynchronously store the verified `Blob` as a full `200` in `picpony-originals-v1` (Cache Storage). Calculate freshness when headers arrive, using `max-age` or `Expires`, `Date` and `Age` where available. Use the earliest expiry, capped at seven days. A whole-file retry replaces the discarded ranges’ policy. Trim oldest writes first to 256 MiB. A later open rechecks length, type and SHA-512. Invalid entries, blocked storage and quota failures must not block a network load or fail a save. Changing sessions invalidates both layers, even outside the viewer. Editing the current profile does not.
- Cache Storage is separate from the browser HTTP cache. The [service worker](offline.md#service-worker-scope) does not intercept these requests. Browsers can evict either cache.

### Range ownership and recovery

- Start two adjacent reads. Up to 4 MiB, split the file in half, rounding up. For larger files on different origins, start with 512 KiB each. On one origin end the reads at one sixth and one half of the file, rounding up, to overlap request setup with the longer read.
- As soon as one opening finishes, allocate the remaining work in proportion to bytes received over the same interval, deducting the opening ranges. If a peer has delivered nothing yet on a file of at least 16 MiB, leave the last third of the remaining work available for whichever reader becomes free. Absorb fragments under 512 KiB. Do not persist estimates, assume equal bandwidth or wait for a round to end.
- From 8 MiB, an extra direct read can join after the sample. Require both openings to be productive: the peer must have delivered at least 80% as many bytes as the first finisher. On one origin overlap both tails with the longer opening. With acceleration, split only the direct share, keeping a short leading piece and the rest at the end. Normal transfers need at most four direct-only or five mixed requests. See [transfer replay](performance.md#original-transfer-replay).
- Validate the status, media type, length and any exposed `Content-Range` (direct CORS may hide it). Stop reading at the exact byte boundary instead of waiting for a delayed EOF. A rejected or broken range retires that lane. Preserve the bytes it already supplied. If the selected line ignores Range and starts a valid 200 before any bytes are accepted, use it as the whole file instead of requesting it again.
- Compare the cost of a new read with the remaining time at the current owner’s recent rate. Give a buffered peer a brief start allowance and a new tail its own sample. Once a reader is available, recheck progress at intervals of at most one second, including on a shared origin. A stalled or much slower reader can yield without reaching the 20-second transport stall timeout.
- Revoke the owner before queuing its unread suffix. Merge adjacent gaps and repair the earliest first. Pause a long later request for prefix repair only when no reader is free. Only a contiguous prefix can paint.
- A direct 206 may reveal a smaller file through its total or a clipped `Content-Length`. A direct 416 bounds the end by the requested offset. Stop assigning bytes past that end and keep the existing ranges if all contributors are direct. Never infer completion from a broken body or a 416 alone.
- Verify the published SHA-512 for every result. Only a shorter, direct-only still PNG may also pass when the digest is stale: require the recorded dimensions, valid [chunk checksums](../lib/mediaPng.ts), image data and an exact end marker. Never apply this exception to an animation, a same-size file or a mixed-source assembly.
- If verification or assembly fails, reset the preview and allow at most one whole-file GET. Use the selected line when both lanes explicitly reject ranges without supplying data, or direct CDN otherwise. A shorter direct recovery must declare a length consistent with the range response, match the media type and finish at exactly that length. Never restart a failed shared job as a native image. Cancellation, offline state and ZIP expiry do not start recovery. The ZIP deadline spans all attempts.

### Media speed test

`媒体线路测速` in [settings](../app/settings/MediaSpeedTest.tsx) is manual even when acceleration is forced. No probe runs on mount, policy refresh or toggle. Results are not saved and cannot change the selected route. Keep the traffic cost visible before starting. The results show speed and average time; `连接详情` expands optional connection observations.

[The probe](../lib/mediaSpeed.ts) downloads the same 5,375,507-byte public PNG sequentially for three rounds. Each start or retest shuffles the lines once, then rotates the order by one place per round. Each line gets three different positions; result rows keep their usual order. A complete test uses 9 reads (48.4 MB) for three lines or 12 reads (64.5 MB) for four. Omit credentials and reject redirects, cache, parallel splitting and automatic fallback. Each relay charges only its own reads.

Each sample includes connection setup through the last byte. Show the mean time per image and total bytes divided by total time per line. Compare only lines that finish every round. Report time saved relative to the runner-up; lines within 5% of the fastest are shown as similar. A failed, incomplete or timed-out sample (60 seconds per transfer) skips the rest of that line without fallback. Cancelling or leaving the page aborts the run.

Successful CORS fetches to a Worker can supply `X-Media-Protocol`, `X-Media-Family` and `X-Media-Colo` for each of the existing transfers. Count the observed combinations together; do not infer missing fields from other samples or another request. The colo is the ingress, not the Worker placement. Direct CDN and relay results have no Worker diagnostics.

### Streaming relay and budget

[The local relay](../lib/mediaRelay.server.ts) accepts same-origin GET and HEAD for dated public large media. It uses a fixed HTTPS CDN origin, no query strings, no redirects or caller credentials, and validates one Range and the matching media type. The relay uses `Host` and `X-Forwarded-Proto` to check the request origin. If TLS terminates earlier, the public-origin fallback requires `Sec-Fetch-Site: same-origin`, an exact HTTPS member of `SITE_HOSTS`, and matching Origin and Referer when both exist. Both relays disable proxy buffering and keep the upstream hop uncached. Only validated original image GETs (200 or 206) with explicit public freshness and no `Set-Cookie` can send a private browser `max-age`. Serve these identity-encoded files without varying on `Accept-Encoding` so a Range fetch can reuse a native image. Other responses stay `private, no-store, no-transform`. Do not cache the media in Next, the service worker or on server disk.

The [usage ledger](../lib/mediaQuota.server.ts) uses `node:sqlite` and persists across restarts. Processes serving the same relay must share one ledger. Each reservation is atomic; storage errors stop relay service (503).

The local and remote relays default to 100 GB and 300 GB per month respectively (decimal GB). Each relay has one independent site-wide allowance shared by incoming and outgoing transfers. Each counter resets on the first read or reservation of the next Asia/Shanghai calendar month. Reserve 32 KiB per request plus 64 KiB in each direction for the start of a GET, then grants of at most 256 KiB in each direction before forwarding. Unused grants are not refunded. A known closed body never needs a new grant to check EOF. This is conservative application accounting, not the provider’s meter for the entire machine, TCP retransmissions or TLS. A refused initial grant returns 429 with `X-Media-Quota: exhausted` before origin contact; refusal midstream, expiry or cancellation aborts the stream. Rate-limit 429 responses are separate. The normal fallback is direct, never a different paid route.

### Site-wide acceleration and traffic

The [routes panel](../components/admin/siteTools/RoutesTab.tsx) reads both ledgers with the administrator policy request, never by polling. Only the [website server](../lib/taiwanMedia.server.ts) reads or adjusts remote usage after administrator authentication. A failed read leaves the meter unavailable, not zero. Each meter counts traffic reserved by its own relay, not machine-wide network use.

Adjust the monthly cap or enter a corrected total in decimal GB (0–1,000). A blank correction leaves all usage intact. A correction applies the difference from the displayed reading so concurrent reservations survive. Zero usage clears the displayed amount; a zero cap stops new grants. Lowering the cap never erases usage. Only usage resets each month.

The [website adapter](../lib/mediaControl.server.ts) removes `media_control` from the policy PUT before forwarding the Rust DTO. Rust authenticates the administrator, bound session, CSRF token and write receipt. Only a newly accepted save may update the pin and local meter. An optional `media_control.taiwan` adjustment follows a successful local update and carries its own month and version. Each store checks both before applying a change. The stores do not share a transaction: a conflict or unconfirmed adjustment after an accepted save returns 409. On a media conflict the editor independently refreshes the public policy and the administrator snapshot without replaying the write. An unrelated PUT does not wait on a remote read; the subsequent panel refresh fetches both ledgers.

The website keeps the v1 table, constraints and schema version; the remote relay pin is an extra row keyed to the administrator revision in the same transaction. The previous website release still reads and charges the same balance and treats a remote relay pin as user choice. Editing under that release supersedes the extra pin. Existing standalone v2 ledgers are accepted without rebuilding or resetting usage.

Verify with `node --test tests/unit/mediaControl.test.mjs tests/unit/mediaQuota.test.mjs`. After a production build, run `node tests/browser/run.mjs --script=tests/browser/adminMedia.py` and `node tests/browser/run.mjs --script=tests/browser/mediaRoute.py` using local fixtures.

### Media Worker

The [Worker](../workers/derpi-media.mjs) accepts public dated `view` and rendition paths only. It validates media MIME, permits GET, HEAD and local CORS preflight, never follows redirects or forwards caller credentials, and streams the upstream body. Single byte ranges, validators and 416 responses are preserved. Browser caching is private. Full public files and validated image-original ranges can reuse upstream freshness. Video seeks, other partial responses and errors remain uncached. Origin and referrer checks are hotlink deterrents, not authorization.

## API keys and rate limits

The administrator dashboard advertises `key_origins` only when the backend supports account read routing. Enabling it adds `key_pass` to every node. With forwarding off, each enabled node must name a live forwarding node by ID in `key_target`. A target never chains. Changing a public address clears forwarding. These fields never confer permission to send credentials from the browser.

The backend selects one account read route independently of browser health, using its own trusted loopback mapping. Legacy, shadow and unconfigured plans retain the default relay. Disable the account routing switch and save to restore this behavior. Publishing and identity verification always use the default relay.

- The public gallery, featured image and aggregate counters run anonymously. [Public gallery URLs](../lib/routePlan.ts) accept only `q`, `filter_id`, `page`, `per_page`, `sf`, `sd` and `fields`. Reject credentials, fragments and unknown parameters before forwarding, including when a caller addresses the relay directly.
- The [browser transport](../lib/api/client.ts) accepts only GET/HEAD without request bodies or caller-supplied headers. It omits credentials and referrers, rejects redirects and never reroutes a rejected request.
- Private favourites, uploads and filter imports always use the [signed-in API](backend-api.md), independent of the selected line. Only the backend can attach the account key to a fixed Derpibooru operation through its loopback relay.
- Publication stages the file at `/api/v1/me/uploads/works` and submits its URL to `/api/v1/me/derpi/images`. The backend checks the signed-in owner and the credential revision. Never replay an unconfirmed submission.
- `xp_user` is an untrusted accounting label, never identity or authorization.
- `/api/relay` and `/api/search/*` are limited per client address (validated `X-Real-IP`, else the last validated `X-Forwarded-For` hop): 600 gallery reads and 60 reverse-image searches per minute respectively. Exceeding a limit returns 429 with `SANDBOX_HEADERS`.

Browser holds are local. Shared protection and reports live in PostgreSQL. The anonymous web proxy’s rate limits and server memos remain process-local. See [deployment boundaries](architecture-guide.md#deployment).

## Failure and recovery

A base-line gallery read fixes its destination before the first attempt. Changing a preference cannot send a retry to another host. If the third-party origin changes or the line is no longer selected, retries stop. Server-side relay alerts (`/relay/origin-alert` and `/relay/origin-recovered`) can switch the site policy to a configured third party and back; the browser sees it on the next policy read.

| Rule | Value or behaviour |
| --- | --- |
| In-place retries | Up to 3 attempts (300 ms / 600 ms backoff) |
| API attempt deadline | 12 seconds |
| Whole retry ladder | 25 seconds, including pauses |

Only GET/HEAD network failures, attempt timeouts and `502`/`503`/`504` without a service hold retry on the base line. Cancellation, any 4xx (including anonymous `403` and `429`) and `500`/`501` stop immediately. Exhausted failures retain their last status in `ApiError`. A user search’s `400` is `kind: 'syntax'` and does not offer a retry action.

Admin service-line checks probe direct `derpicdn.net` reachability with a decoded `Image()` (`probeImage`), not an opaque `no-cors` fetch.

## Relay and response boundaries

`app/api/relay/route.ts` makes the server-side hop required by the relay's Origin allowlist:

- Forward GET / HEAD only, handling `HEAD`, `204` and `205` null-body responses cleanly.
- Validate protocol, host, port, credentials and path. Path validation prevents serving third-party HTML from this origin.
- Reject redirects and non-JSON upstream bodies (upstream 4xx statuses pass through as JSON errors without the upstream body).
- Bound and validate `xp_user`.
- Preserve the handler's response sandbox policy.

Publication through `/api/v1/me/derpi/images` has a 105-second BFF budget for the backend’s 90-second relay call.

`app/api/search/[...path]/route.ts` proxies reverse image search under `/api/search/*`:

- Allow `POST` only for `api/upload-search` (multipart, 20 MiB cap, `BODY_IDLE_MS` pacing) and `api/reverse-search` (JSON, 64 KiB cap buffered whole with `Content-Length`); answer `404` for any other path.
- Strip incoming credentials (`Cookie`, `Authorization`, `X-CSRF-Token`) and upstream `Server`, `X-Powered-By`, `Set-Cookie` and CORS headers.
- Reject upstream redirects and non-JSON responses.
- The Rust backend's assistant tool `search_by_image` also posts to `api/upload-search`, server to server without credentials, with a picture the user attached to the chat. The route's per-address ceiling therefore counts every assistant search as one address.

All sandboxed handlers (`/api/v1/*`, `/api/relay`, `/api/search/*`, `/api/media/*`, `/s/*`) and `rateLimited()` 429 answers emit `SANDBOX_HEADERS` (`Cache-Control: private, no-store`, `X-Content-Type-Options: nosniff`, `Content-Security-Policy: sandbox; default-src 'none'; frame-ancestors 'none'`, `X-Robots-Tag: noindex, nofollow`) from [lib/routeResponse.server.ts](../lib/routeResponse.server.ts).

`next.config.ts` applies `frame-ancestors 'self'`, `X-Frame-Options`, `nosniff` and `strict-origin-when-cross-origin` to every path except the sandboxed handlers (`/api/v1/*`, `/api/relay`, `/api/search/*`, `/api/media/*`, `/s/*`) and `/companions/ponies-frame`, whose handlers own their policies; a second config policy replaces the handler's CSP. Catch-all prefixes require a trailing slash and exact handlers match whole segments, so bare `/api/v1`, `/api/search`, `/api/media`, `/s` HTML 404s, app routes (`/search`, `/settings`, `/shop`, `/stats`, `/subscriptions`, `/upload`) and static `/companions/*.js` assets retain the application's security headers. Proxies remove upstream server-identifying headers.

Short links are created through `POST /api/v1/share-links`. Visiting `/s/<id>` redirects to the backend's preview page with `SANDBOX_HEADERS` instead of serving its user-supplied HTML from this origin. [app/robots.ts](../app/robots.ts) allows `/`, `/s/` and `/api/v1/share-links/` (via RFC 9309 longest-match so chat link-preview crawlers can fetch short links and share preview images while `X-Robots-Tag: noindex, nofollow` keeps them out of search indexes) and disallows `/_next/image`, `/api/`, `/admin`, `/perf`, `/settings`, `/messages`, `/claim-badge` and `/favorites/privacy/`.

## Verification

For media changes run `node --test tests/unit/media*.test.mjs tests/unit/derpiMediaWorker.test.mjs tests/unit/downloadFallback.test.mjs`. After a production build, run `node tests/browser/run.mjs --script=tests/browser/mediaRoute.py`, `node tests/browser/run.mjs --script=tests/browser/mediaParts.py` and `bun run test:card-video`.

Run `bun run check`; focused suites include `tests/unit/dataLayer.test.mjs`, `tests/unit/dataBoundaries.test.mjs`, `tests/unit/apiErrors.test.mjs`, `tests/unit/siteStatus.test.mjs`, `tests/unit/apiTransport.test.mjs` and `tests/unit/proxyPacing.test.mjs`. Changes to screen reads also require `bun run net:audit`.
