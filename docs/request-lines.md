# Request lines and maintenance

Server-pushed Derpibooru API routing and maintenance state. [lib/route.ts](../lib/route.ts) owns policy; PicPony's own backend protocol is covered by [Backend API](backend-api.md).

## Policy and maintenance

API lines apply only to Derpibooru `/api/` calls. They do not change PicPony's `/api/v1`, avatars, banners, asset origin or [media delivery](#media-delivery).

A forced server policy overrides the local switch. Settings show the named API line with a forced-policy badge and hide the API switch.

`app/layout.tsx` renders `MaintenanceScreen` before route reads when maintenance is enabled. Staff retain the shell with a notice. `COOKIE_KEYS.maintenanceStaff` is an SSR hint corrected from the backend's `is_admin` answer in both directions, not authorization.

`lib/bootstrap.server.ts` consolidates cold SSR reads for routing policy, maintenance, system block tags and the public image blocklist into one `GET /api/v1/bootstrap` request tagged with all three invalidation tags, failing open with safe defaults when the backend is unreachable (omitting `blockFilters` and `blacklist` on the inlined fallback so the browser fetches live policy, filters and blocklist through `ensureRoutePolicy()`). The development-only `devMaintenancePreview` cookie previews the screen without changing the backend switch.

## Line mapping

| API line | Destination |
| --- | --- |
| `direct` | Canonical `trixiebooru.org/api/v1/json/...` |
| `picpony_api` | Same-origin `/api/relay?url=…&xp_user=…` (`cdn.picpony.top/relay`) |
| `third_party` | Admin-supplied origin with the Derpibooru path and query |

Apply policy per request over a canonical URL. Do not mutate exported base constants.

`proxyFetch` awaits `ensureRoutePolicy()` on every call. The policy promise never rejects and waits at most two seconds when the document has no policy. A failure retains `auto`; a later answer governs subsequent requests.

## Media delivery

The device switch `媒体加速` defaults to **on**. Only an explicit opt-out stores `false` in `LS_KEYS.mediaAcceleration` and its first-render mirror `COOKIE_KEYS.mediaAcceleration`. The admin control `强制使用媒体加速线路` takes precedence without writing that preference. Turning off the override restores the device choice. No route races, recovery timers or failover to another media host.

The public `policy.force_media_acceleration` boolean arrives with `/api/v1/routing-policy` and `routing_policy.policy` in `/api/v1/bootstrap`. Missing means not forced. The existing `/api/v1/admin/api-route-policy` editor sends `force_media_acceleration` and reads `global_force_media_acceleration`. A successful save updates this document and invalidates the bootstrap tag. Other documents see the change on reload or `重新检测`, not via push.

The layout preconnects only to the effective media host. `MediaSizeProvider` uses the same SSR snapshot during hydration and subscribes once to local and policy changes. Apply [lib/mediaRoute.ts](../lib/mediaRoute.ts) **after** selecting renditions, GIF posters and MP4 alternatives:

- Use `useMediaUrl()` for rendered URLs and `currentMediaUrl()` for imperative warmups and downloads. The accelerated host is `https://derpicdn.muyni.dpdns.org`; direct mode uses `https://derpicdn.net`. Preserve paths, `?retry=` and video time fragments. A format change is not a host change.
- Keep the data store, share links, translation inputs, history records and optimizer inputs canonical. The optimizer never uses the Worker. The decision applies to ordinary browser requests for public gallery images, videos, slides and downloads, not to private keys, site assets or arbitrary third-party URLs. The explicit open-original action is a link, not a background retry.

### Deploy the media Worker

1. Replace the trial on `derpicdn.muyni.dpdns.org` with [workers/derpi-media.mjs](../workers/derpi-media.mjs) as a Cloudflare module Worker. No bindings are needed. Serve only this exact HTTPS hostname. The former test page, the root and `workers.dev` are not production routes.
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

- `third_party` strips `key=` unless `global_api_third_party_pass_api_key` is enabled.
- A write on a third-party line goes directly to Derpibooru through `applyApiLineToWrite`.
- `xp_user` is an untrusted accounting label, never identity or authorization.
- `/api/relay`, `/api/upload/submit` and `/api/search/*` are limited per client address (validated `X-Real-IP`, else the last validated `X-Forwarded-For` hop): 600 reads per minute, 30 submissions per ten minutes and 60 reverse-image searches per minute. Exceeding a limit returns 429 with `SANDBOX_HEADERS`.

Keys forwarded in URL queries can reach access logs on this server and the relay. Keep the key-stripping branch working even when an administrator enables forwarding.

The current caches and rate limits are process-local. Multi-instance deployment requires the shared storage described in the [architecture guide](architecture-guide.md#deployment).

## Failure and recovery

Under `auto`, `useHongKongRelay` defaults on (`picpony_api`); turning it off uses `direct`. Every API line retries in place up to three attempts and never silently changes origin on the client — server-side Relay origin alerts (`/relay/origin-alert` / `/relay/origin-recovered`) handle switching the whole site to a configured `third_party` fallback and back.

| Rule | Value or behaviour |
| --- | --- |
| In-place retries | Up to 3 attempts (300 ms / 600 ms backoff) |
| API attempt deadline | 12 seconds |
| Whole retry ladder | 25 seconds, including pauses |

Only network failures, timeouts and designated transient statuses (`500`/`501`/`502`/`503`/`504`/`403`) retry. Cancellation, 429 and keyed-request 403 must not retry. A GET resolves only with an OK response; exhausted failures retain their last status in `ApiError`. A user search's 400 is `kind: 'syntax'` and does not offer a retry action.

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

For media changes, run `node --test tests/unit/mediaRoute.test.mjs tests/unit/derpiMediaWorker.test.mjs` and, after a production build, `node tests/browser/run.mjs --script=tests/browser/mediaRoute.py` and `bun run test:card-video`.

Run `bun run check`; routing and handler boundaries are covered by `tests/unit/dataBoundaries.test.mjs`, `tests/unit/routeFallback.test.mjs`, `tests/unit/siteStatus.test.mjs`, `tests/unit/apiTransport.test.mjs` and `tests/unit/proxyPacing.test.mjs`. Changes to screen reads also require `bun run net:audit`.
