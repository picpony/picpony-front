# Request lines and maintenance

[lib/route.ts](../lib/route.ts) resolves the site's API and media policies independently. PicPony's backend protocol is covered by [Backend API](backend-api.md).

## Gallery scheduler

[The editor](../components/admin/siteTools/SchedulerPanel.tsx) changes only public browser gallery reads. Its draft and revision are separate from the base API line, the privileged key opt-in and the media budget. The legacy mode remains the default. Shadow mode computes a candidate without sending an additional request. Administrators can restore a snapshot as a draft; saving it creates a new revision and does not clear holds. Never put credentials in a custom HTTPS origin. Custom targets are used in the browser, not as server proxy targets. They must allow browser CORS reads, including error responses.

- [Selection](../lib/routePlan.ts): only anonymous GET/HEAD image searches, image IDs and tag searches with recognised parameters qualify. Fixed uses the first enabled node; ordered respects tier and position; equal and weighted use smooth weighted round robin within the first available tier; primary requires one main node, equal standby traffic and a final tier. One request visits a node at most once. Work is coalesced by revision, URL, method and cache mode. Count attempts separately from completed user operations.
- [Runtime](../lib/api/galleryScheduler.ts): a state read is shared and fresh for five seconds. Node/operation cooldowns and half-open leases are stored by revision, with Web Locks when supported. The first ordinary retryable transport failure can transfer a read. Explicit 502/503/504 and invalid data cool immediately, timeout and confirmed connection errors after two failures within a minute. Unreadable CORS failures stop without inferring a status. Half-open nodes need two successful trials. The primary resumes at 5/25/50/75 percent over the configured period, then fully.
- Upstream restrictions override every mode. Gallery 500/501 mean 20 minutes/60 seconds followed by a five-second margin. A new incident restarts its clock; another cause cannot shorten the longest active hold. 429 and explicit service pauses are not failover signals. No probe, direct fallback or queued replay during protection. Existing holds returned by the proxy are not new incidents. A local hold survives reloads and is shared across tabs. The server independently checks the address as resolved by its trusted-proxy policy. Device and network address are not interchangeable.
- Anonymous samples carry only operation, revision, random event ID, node IDs, outcome codes and elapsed milliseconds. Flush 20 at a time, after 30 seconds or on page hide; restrictions are reported immediately. Delivery is best effort. The charts reflect accepted samples for the current revision, not full server traffic. Percentiles are histogram upper bounds. Client estimates are not authorization, billable usage, or proof of origin failure.
- The new endpoints are GET /api/v1/routing-state, POST /api/v1/routing-reports and GET/PUT /api/v1/admin/route-scheduler. Public bootstrap and routing policy include the optional scheduler snapshot. The admin PUT needs a live administrator, CSRF, a write receipt and the expected scheduler revision. The anonymous report never accepts a URL or a user-supplied IP.

Run `node --test tests/unit/routeScheduler.test.mjs`, then after a production build run `node tests/browser/run.mjs --script=tests/browser/routeScheduler.py`. Both use isolated fixtures.

### Owned PicPony API relay

The built-in `relay` node and the trusted base line share the same [read-only hop](../app/api/relay/route.ts). Only the base policy can carry private reads, never the scheduler. A name or matching URL does not confer built-in status. Existing revisions keep their timeouts. New relay nodes allow eight seconds to include the usual five-second queue wait; the request budget still caps the entire operation.

[The gateway](../lib/galleryGate.server.ts) reads at most 4 KiB of the error envelope for at most one second. It accepts a top-level code, a nested error code or an exact legacy relay message. The larger of retry_after (seconds) and Retry-After (seconds or date) wins. The response contains a fixed error and headers, not upstream diagnostic text. Only the owned line interprets X-PicPony-Relay and X-PicPony-Gallery-Stop.

| Signal | Scheduling and reporting |
| --- | --- |
| RELAY_BUSY / RELAY_TIMEOUT | Relay-only hold. The node rules relay_busy and relay_timeout are optional, 3–86400 seconds, default 3. Never shorten a longer server delay. A public read can transfer within the plan. A private or legacy read stops without replay. |
| ORIGIN_BLOCKED / ORIGIN_501 / raw 500 or 501 | New incident. Respect the configured 500/501 minimum plus the safety margin. No transfer. |
| ORIGIN_COOLDOWN / ORIGIN_501_PAUSE | Existing protection. Honor remaining seconds without restarting the incident. |
| CLIENT_COOLDOWN / 429 | Stop the source, not the node. The legacy mixed challenge/rate-limit message cannot prove a 501, so do not count it as one. |
| Unclassified relay 503 | Pause conservatively. No transfer on missing, oversized or malformed diagnostics. |

The admin snapshot is read on dashboard load or refresh, not by gallery requests. An unavailable reading is not zero load. Open the relay details to view concurrency, waiting requests and the relay's reported origin block, or open its management and error log pages separately. Busy and upstream timeout count as node faults; user limits and origin protection affect actual return rate but not node health. Reports may include bounded retry_seconds only for new restrictions. Deploy the matching Rust backend before enabling the new rule fields. Before downgrading the backend, restore a pre-change plan from history and verify it has no relay-only fields.

## Policy and maintenance

The base API switch controls browser reads of the Derpibooru API outside the public-read scheduler. PicPony requests (`/api/v1`), reverse search (`/api/search/*`), publication (`/api/upload/submit`) and [media delivery](#media-delivery) have separate destinations.

A forced server policy overrides the local switch. Settings show the named API line with a forced-policy badge and hide the API switch.

`app/layout.tsx` renders `MaintenanceScreen` before route reads when maintenance is enabled. Staff retain the shell with a notice. `COOKIE_KEYS.maintenanceStaff` is an SSR hint corrected from the backend's `is_admin` answer in both directions, not authorization.

`lib/bootstrap.server.ts` consolidates cold SSR reads for routing policy, maintenance, system block tags and the public image blocklist into one `GET /api/v1/bootstrap` request tagged with all three invalidation tags, failing open with safe defaults when the backend is unreachable (omitting `blockFilters` and `blacklist` on the inlined fallback so the browser fetches live policy, filters and blocklist through `ensureRoutePolicy()`). The development-only `devMaintenancePreview` cookie previews the screen without changing the backend switch.

## Line mapping

| API line | Destination |
| --- | --- |
| `direct` | Original `trixiebooru.org/api/v1/json/...` URL |
| `picpony_api` | Same-origin `/api/relay?url=…&xp_user=…` → `cdn.picpony.top/relay` with a `derpibooru.org` target |
| `third_party` | One configured HTTPS origin with the original API path and query, subject to [key forwarding](#api-keys-and-rate-limits) |

`auto` uses the synced `useHongKongRelay` preference (on by default: `picpony_api`; off: `direct`). An unknown policy or invalid third-party origin resolves to `auto`. These legacy choices alone do not perform per-request load balancing. [Anonymous SSR reads](data-requests.md#home-cache-and-filtering) go directly to the gallery upstream.

Use the inline policy when available. On a bootstrap miss the browser reads the policy and missing public rules concurrently and applies the line as soon as it arrives. `重新检测` only reloads `/api/v1/routing-policy`. Gallery requests wait at most 2 seconds, then use the last known policy or `auto`. Late results affect subsequent requests; an older response cannot undo a newer refresh or an acknowledged save.

## Media delivery

`媒体加速` defaults to off. An opt-in stores `true` in `LS_KEYS.mediaAcceleration` and its SSR mirror `COOKIE_KEYS.mediaAcceleration`. The device chooses `Cloudflare` (`worker`, default), `香港中转` (`relay`) or [`台湾中转`](#deploy-the-taiwan-relay) (`taiwan`). Only non-default choices need a `mediaMethod` cookie and `picpony_media_method` local preference. A site override never changes these values or forces parallel transfers.

Rust owns `force_media_acceleration` in the public policy and bootstrap. When true, [the website](#site-wide-acceleration-and-traffic) can pin any available method, or leave the method to the device. A missing or invalid pin means the device chooses. The SSR bootstrap and the existing `/api/v1/routing-policy` refresh resolve the same pin. Only the method (`forced_media_method`), never usage or limits, is public. Keep the pin read-only in settings and restore both device choices when the override ends. A save applies immediately in the editing document and invalidates the bootstrap tag. Other documents update on reload or `重新检测`.

Preconnect to `derpicdn.net` and, only when selected, the external Worker or Taiwan origin. Hong Kong reuses the site origin. `MediaSizeProvider` hydrates from the same SSR snapshot. Apply [media routing](../lib/mediaRoute.ts) after choosing a rendition or codec. No HEAD request or implicit race.

| Request | First destination | On failure |
| --- | --- | --- |
| Production still thumbnail | `/_next/image` with canonical input | Direct CDN |
| `thumb*`, `small`, `medium`, gallery previews and posters | Direct CDN | Stay direct; [optional card previews](scrolling.md#video-cards) do not retry automatically |
| Public `large`, `tall`, `full` and `view` | Selected accelerator: Cloudflare Worker, same-origin `/api/media/img/…` in Hong Kong or `/img/…` at the Taiwan HTTPS origin. Otherwise direct CDN | Switch from the selected accelerator to direct CDN once |
| Original and ZIP downloads | Same as above, subject to [parallel mode](#original-image-connection) | Recover an unfinished range or discard an invalid assembly; no replay after cancellation or while offline |

Use `useMediaUrl()` for large rendered media and `currentMediaUrl()` for matching warmups and downloads. Keep source records, share links, history, translation and optimizer inputs canonical. Never route private paths, site assets, arbitrary hosts or query parameters through any accelerator. Keep time fragments intact; `?retry=` requests always go direct. The explicit open-original link is independent. See [image delivery](scrolling.md#image-delivery-and-ssr) for the retry budget.

### Original image connection

Ordinary opens use the same URL and mode for the preload and viewer. No pre-open download, connection probe, IP-family inference, protocol pinning or hidden tab preference. The browser negotiates HTTP and connection reuse. If the detail and original point at the same file, keep the detail route instead of splitting or changing its host.

`并行加载` is a separate, default-on local preference (`picpony_parallel_media`, stored as `false` only when disabled). It applies to confirmed original still opens, single saves and ZIP entries, not the gallery, resized detail, slideshows, video or speed tests. [The range reader](../lib/mediaParts.ts) needs the published SHA-512 and size (1–64 MiB) and Web Crypto. Otherwise use the ordinary single request. Never copy an original hash onto a resized variant.

Use at most two active bounded ranges. The front starts on DerpiCDN; the tail starts on the selected accelerator or DerpiCDN if acceleration is off. Each lane claims more unassigned bytes as it finishes, without a HEAD. A rejected range retires that lane. A slow last range may yield its remaining bytes after a grace period. Validate 206, media type, lengths, visible range boundaries and the assembled file digest. Direct CORS can hide `Content-Range`. Never save a mixed or truncated image. A confirmed zoom and a save share one job, in either order, including a single verified direct fallback. Do not start a new image request after that fallback fails. A ZIP entry keeps its original deadline across attempts.

### Media speed test

`媒体线路测速` in [settings](../app/settings/MediaSpeedTest.tsx) is manual even when acceleration is forced. No probe runs on mount, policy refresh or toggle. Results are not saved and cannot change the selected route. Keep the traffic cost visible before starting. The results show speed and average time; `连接详情` expands optional connection observations.

[The probe](../lib/mediaSpeed.ts) downloads the same 5,375,507-byte public PNG sequentially for three rounds. Each start or retest shuffles the lines once, then rotates the order by one place per round. Each line gets three different positions; result rows keep their usual order. A complete test uses 9 reads (48.4 MB) for three lines or 12 reads (64.5 MB) for four. Omit credentials and reject redirects, cache, parallel splitting and automatic fallback. Each relay charges only its own reads.

Each sample includes connection setup through the last byte. Show the mean time per image and total bytes divided by total time per line. Compare only lines that finish every round. Report time saved relative to the runner-up; lines within 5% of the fastest are shown as similar. A failed, incomplete or timed-out sample (60 seconds per transfer) skips the rest of that line without fallback. Cancelling or leaving the page aborts the run.

Successful CORS fetches to a Worker can supply `X-Media-Protocol`, `X-Media-Family` and `X-Media-Colo` for each of the existing transfers. Count the observed combinations together; do not infer missing fields from other samples or another request. The colo is the ingress, not the Worker placement. Direct CDN and relay results have no Worker diagnostics.

### Streaming relay and budget

[The relay](../lib/mediaRelay.server.ts) accepts same-origin GET and HEAD for dated public large media. It uses a fixed HTTPS CDN origin, no query strings, no redirects or caller credentials, and validates one Range and the matching media type. Keep the public `Host` and `X-Forwarded-Proto` on the reverse proxy. If TLS terminates earlier, the public-origin fallback requires `Sec-Fetch-Site: same-origin`, an exact HTTPS member of `SITE_HOSTS`, and matching Origin and Referer when both exist. Route `/api/media/` to Node before static file extension matches. Disable proxy buffering, temporary-file spooling and caching for this location. Responses set `X-Accel-Buffering: no` and `Cache-Control: private, no-store, no-transform`. Do not cache the media in Next, the service worker or on server disk.

Use Node ≥22.18 with `node:sqlite` available. Set `PICPONY_MEDIA_STATE_DIR` to an absolute private directory outside the release and public trees or keep the default `~/.picpony/state` under a stable service account. Only the tiny usage ledger is persistent. Preserve it across restarts and deployments. Each reservation is atomic; storage errors stop relay service (503). Use one shared local filesystem, not a separate counter per replica.

Hong Kong defaults to 100,000,000,000 bytes per month and Taiwan to 300,000,000,000 bytes per month. Each relay has one independent site-wide allowance shared by incoming and outgoing transfers. Each counter resets on the first read or reservation of the next Asia/Shanghai calendar month. Reserve 32 KiB per request plus 64 KiB in each direction for the start of a GET, then grants of at most 256 KiB in each direction before forwarding. Unused grants are not refunded. A known closed body never needs a new grant to check EOF. This is conservative application accounting, not the provider’s meter for the entire machine, TCP retransmissions or TLS. A refused initial grant returns 429 with `X-Media-Quota: exhausted` before origin contact; refusal midstream, expiry or cancellation aborts the stream. Rate-limit 429 responses are separate. The normal fallback is direct, never a different paid route.

### Site-wide acceleration and traffic

The [routes panel](../components/admin/siteTools/RoutesTab.tsx) reads both configured ledgers with the existing administrator policy read, never by polling. Each meter counts traffic reserved by its own relay, not machine-wide network use. Adjust the monthly cap or enter a corrected total in decimal GB (0–1,000). A blank correction leaves all usage intact. A correction applies the difference from the displayed reading so concurrent reservations survive. Zero usage clears the displayed amount; a zero cap stops new grants. Lowering the cap never erases usage. Only usage resets each month.

The [website adapter](../lib/mediaControl.server.ts) removes `media_control` from the policy PUT before forwarding the Rust DTO. Rust authenticates the administrator, bound session, CSRF token and write receipt. Only a newly accepted save may update the local pin and Hong Kong meter. An optional `media_control.taiwan` adjustment follows a successful local update and carries its own month and version. Each store checks both before applying a change. The stores do not share a transaction: a conflict or unconfirmed adjustment after an accepted save returns 409. On a media conflict the editor independently refreshes the public policy and the administrator snapshot without replaying the write. An unrelated PUT does not wait on a remote read; the subsequent panel refresh fetches both ledgers.

Keep the private state directories across releases. Back up the ledger before upgrading and drain old writers. The website keeps the v1 table, constraints and schema version; the Taiwan pin is an extra row keyed to the administrator revision in the same transaction. The previous website release still reads and charges the same balance and sees a Taiwan pin as user choice. Editing under that release supersedes the extra pin. Existing standalone v2 ledgers are accepted without rebuilding or resetting usage.

Verify with `node --test tests/unit/mediaControl.test.mjs tests/unit/mediaQuota.test.mjs`. After a production build, run `node tests/browser/run.mjs --script=tests/browser/adminMedia.py` and `node tests/browser/run.mjs --script=tests/browser/mediaRoute.py` using local fixtures.

### Deploy the Taiwan relay

The browser connects directly to `https://api.picponycdn.top:14705`. The DNS-only CNAME points to `newtw.ipp.rest`; TCP port 14705 maps to TLS on private port 80. Do not proxy this record through Cloudflare or bake its changing IP address into a build. Taiwan does not double-hop through Hong Kong, share its counter or relay arbitrary URLs.

1. On a build host, bundle the [Node entry](../workers/serve-taiwan.ts) with `bun build workers/serve-taiwan.ts --target=node --outfile=.workbuddy/taiwan/relay.mjs`. The bundle uses only Node built-ins.
2. On Alpine with OpenRC, install Node ≥22.18 with `node:sqlite`. Create a non-login `picpony-media` user and group. Install the bundle as `/opt/picpony-media/relay.mjs` (root-owned, mode 0644) and the [OpenRC service](../workers/picpony-media.initd) as `/etc/init.d/picpony-media` (root-owned, mode 0755). Give the service its own persistent `/var/lib/picpony-media` directory (0700). Preserve its SQLite ledger across releases.
3. Provision `/etc/picpony-media/control.key` once with 32 random bytes encoded as 64 lowercase hex digits. Use a root-owned directory (0750) and file (0640), both readable by the service group only. Do not reuse SSH or site credentials. For the direct origin, provision the matching GitHub Actions **secret** `PICPONY_TAIWAN_MEDIA_TOKEN`. Do not supply it to the build or browser.
4. Start with `rc-service picpony-media start` and enable with `rc-update add picpony-media default`. The default HTTP listener is `127.0.0.1:8787`. Terminate TLS on a local reverse proxy, not on the SSH port. If necessary, `media_host` and `media_port` in `/etc/conf.d/picpony-media` select a private listener; keep it reachable only by trusted ingress. Never expose a plaintext management path over the public network.
5. Forward `/img/` with unchanged paths, `Origin`, `Referer`, fetch metadata, `Range` and validators. Allow GET, HEAD and OPTIONS. Disable caching, transformation, proxy buffering and temporary files. Have a local proxy overwrite `X-Real-IP` with the verified client IP. Preserve CORS and `Content-Range`. Restrict `/_picpony/traffic` (GET/PUT) to the website server where possible; preserve `Authorization` and JSON `Content-Length`, do not log credentials and never cache or replay a PUT.
6. Use the [direct Nginx configuration](../workers/taiwan-media.nginx.conf) with a publicly trusted certificate for `api.picponycdn.top`. Keep only one server definition for this hostname. Allow at most 28 concurrent media transfers to reserve capacity for administration. Test with `nginx -t` before reloading. Verify a site-origin PNG, WebM range, CORS preflight and HTTP 403 without management credentials. Rebuild and deploy the website, inspect both meters and test the personal choice before pinning it. Remove the pin before retiring the origin.

The [node](../workers/taiwan-media.ts) accepts the public site hosts and loopback development origins. It does not send visitor credentials upstream. Only the [website server](../lib/taiwanMedia.server.ts) reads or adjusts Taiwan usage after administrator authentication; a missing token or network failure leaves that meter unavailable, not zero. No public policy or media request contacts the management endpoint.

For the [CI](../.github/workflows/ci.yml) and [manual deployment](../.github/workflows/deploy.yml) builds, an absent or empty GitHub Actions variable `NEXT_PUBLIC_PICPONY_TAIWAN_MEDIA_ORIGIN` uses the direct origin above. Set it to `off` to hide the line or to another verified, cookie-free HTTPS origin (optional non-default port, no credentials, path, query or fragment) to replace it. This is a **build-time** setting.

Only the restart step sends the token over the existing SSH channel. [The deploy script](../scripts/build/deployServer.sh) checks the live application directory and listener UID, tests a new token with an authenticated read before stopping the site, then installs it outside the web root at `/etc/picpony-front/taiwan-media.token` (0400). The file is used only for the direct origin; a custom endpoint or manual deployment must supply its own `PICPONY_TAIWAN_MEDIA_TOKEN` in the website process environment. A failed preflight leaves the current application running.

The browser fixtures intercept the selected origin. For an isolated test origin set `NEXT_PUBLIC_PICPONY_TAIWAN_MEDIA_ORIGIN` to `https://taiwan-media.invalid` for both `bun run build` and the browser test commands above. Use `off` in both to verify the original choices. Never ship a fixture build.

#### Renew the direct certificate

Use Certbot with the Cloudflare DNS-01 plugin on the node; the public port cannot serve HTTP-01. The `picponycdn.top` DNS edit token is separate from the website management credential. Store it only on the node in `/etc/letsencrypt/picpony-cloudflare.ini` (`dns_cloudflare_api_token`, root-owned, 0600). Never put it in Git, an Actions secret or the website environment. Never replace the public chain with a Cloudflare Origin CA certificate.

On Alpine install `certbot-dns-cloudflare`. To convert a manual certificate, run `certbot reconfigure` below. Install [the deploy hook](../workers/picpony-nginx.sh) as `/etc/letsencrypt/renewal-hooks/deploy/picpony-nginx` and [the renewal check](../workers/picpony-cert.sh) as `/etc/periodic/daily/picpony-cert`, root-owned and executable (0700, no filename extension). Verify `crond` runs the daily directory. Only a successful renewal of this certificate triggers the Nginx configuration check and graceful reload. Test the complete path against staging after provisioning or rotating the DNS token.

```sh
certbot reconfigure --cert-name api.picponycdn.top --authenticator dns-cloudflare --dns-cloudflare-credentials /etc/letsencrypt/picpony-cloudflare.ini --dns-cloudflare-propagation-seconds 45 --non-interactive
certbot renew --cert-name api.picponycdn.top --dry-run --run-deploy-hooks --non-interactive
```

Verify from outside the node without overriding certificate checks. Expect 206, `video/webm`, a 1,024-byte body and a matching `Content-Range`. With no other transfers, the initial debit is 163,840 bytes on the Taiwan ledger.

```sh
curl -sS -D - -o /dev/null -H 'Origin: https://picpony.top' -r 32768-33791 https://api.picponycdn.top:14705/img/view/2022/6/23/2893510.webm
```

### Deploy the media Worker

1. Deploy [workers/derpi-media.mjs](../workers/derpi-media.mjs) as the Cloudflare Worker module on `derpicdn.muyni.dpdns.org` with **Smart Placement**. Keep the exact hostname, HTTPS and streaming. No extra deployments or bindings are needed. Do not send clients to `workers.dev`.
   If the zone uses [Cloudflare Hotlink Protection](https://developers.cloudflare.com/waf/tools/scrape-shield/hotlink-protection/), use a configuration rule to turn that feature off only for `(http.host eq "derpicdn.muyni.dpdns.org" and starts_with(http.request.uri.path, "/img/"))`. Otherwise Cloudflare can reject legitimate cross-site image requests with 1011 before the Worker runs, even when videos work. Keep the Worker’s own origin and referrer checks.
2. Verify a public PNG, a WebM byte range and a CORS download from the site before shipping the frontend. Requests without the site headers can return 403; a top-level document request is not a media test. A valid `Range: bytes=0-1023` request should return 206 and a matching `Content-Range` when the source supports ranges.
3. Back up PostgreSQL. Run `migrate` with the **new** Rust binary to apply its embedded `0062_force_media_acceleration.sql` migration, then start the backend. `serve` does not run migrations. An older binary may reject the newer schema.
4. Deploy the frontend. Do not enable the override until both user choices work. Revert the frontend before removing the Worker: devices may still have the Worker selected.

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

A legacy gallery read fixes its destination before the first attempt. Changing a preference cannot send a retry to another host. If the third-party destination or key permission no longer permits the original request, retries stop. Server-side relay alerts (`/relay/origin-alert` and `/relay/origin-recovered`) can switch the site policy to a configured third party and back; the browser sees it on the next policy read.

| Rule | Value or behaviour |
| --- | --- |
| In-place retries | Up to 3 attempts (300 ms / 600 ms backoff) |
| API attempt deadline | 12 seconds |
| Whole retry ladder | 25 seconds, including pauses |

Only GET/HEAD network failures, attempt timeouts and `502`/`503`/`504` without a service hold retry on the legacy read line. Cancellation, any 4xx (including anonymous `403` and `429`) and `500`/`501` stop immediately. Exhausted failures retain their last status in `ApiError`. A user search’s `400` is `kind: 'syntax'` and does not offer a retry action.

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

All sandboxed handlers (`/api/v1/*`, `/api/relay`, `/api/upload/submit`, `/api/search/*`, `/api/media/*`, `/s/*`) and `rateLimited()` 429 answers emit `SANDBOX_HEADERS` (`Cache-Control: private, no-store`, `X-Content-Type-Options: nosniff`, `Content-Security-Policy: sandbox; default-src 'none'; frame-ancestors 'none'`, `X-Robots-Tag: noindex, nofollow`) from [lib/routeResponse.server.ts](../lib/routeResponse.server.ts).

`next.config.ts` applies `frame-ancestors 'self'`, `X-Frame-Options`, `nosniff` and `strict-origin-when-cross-origin` to every path except the sandboxed handlers (`/api/v1/*`, `/api/relay`, `/api/upload/submit`, `/api/search/*`, `/api/media/*`, `/s/*`) and `/companions/ponies-frame`, whose handlers own their policies; a second config policy replaces the handler's CSP. Catch-all prefixes require a trailing slash and exact handlers match whole segments, so bare `/api/v1`, `/api/search`, `/api/media`, `/s` HTML 404s, app routes (`/search`, `/settings`, `/shop`, `/stats`, `/subscriptions`, `/upload`) and static `/companions/*.js` assets retain the application's security headers. Proxies remove upstream server-identifying headers.

Short links are created through `POST /api/v1/share-links`. Visiting `/s/<id>` redirects to the backend's preview page with `SANDBOX_HEADERS` instead of serving its user-supplied HTML from this origin. [app/robots.ts](../app/robots.ts) allows `/`, `/s/` and `/api/v1/share-links/` (via RFC 9309 longest-match so chat link-preview crawlers can fetch short links and share preview images while `X-Robots-Tag: noindex, nofollow` keeps them out of search indexes) and disallows `/_next/image`, `/api/`, `/admin`, `/perf`, `/settings`, `/messages`, `/claim-badge` and `/favorites/privacy/`.

## Verification

For media changes run `node --test tests/unit/media*.test.mjs tests/unit/derpiMediaWorker.test.mjs tests/unit/downloadFallback.test.mjs`. After a production build, run `node tests/browser/run.mjs --script=tests/browser/mediaRoute.py`, `node tests/browser/run.mjs --script=tests/browser/mediaParts.py` and `bun run test:card-video`.

Run `bun run check`; focused suites include `tests/unit/dataLayer.test.mjs`, `tests/unit/dataBoundaries.test.mjs`, `tests/unit/apiErrors.test.mjs`, `tests/unit/siteStatus.test.mjs`, `tests/unit/apiTransport.test.mjs` and `tests/unit/proxyPacing.test.mjs`. Changes to screen reads also require `bun run net:audit`.
