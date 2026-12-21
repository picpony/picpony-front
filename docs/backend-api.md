# Backend API

Protocol and transport rules for the Rust backend at [api.picpony.top](https://api.picpony.top). Resource caching belongs to [Data requests](data-requests.md); Derpibooru routing belongs to [Request lines](request-lines.md).

## Protocol

- The API surface is `/api/v1/...`. The path ID is authoritative; a conflicting body ID returns 400. GET requests have no body.
- A successful response is a bare JSON DTO, or 204 without a body. There is no `success` envelope.
- A failure is non-2xx with `{"error":{"code","message"}}`.
- Login and registration return `{ token, csrf_token, expires_in }`. Read the profile with `GET /me`, which embeds active `equipped_badges`.
- `GET /forum/posts` supports `summary=1` for lightweight list rows; the frontend always requests summary rows for forum lists.
- A session needs both `Authorization: Bearer <token>` and the backend's `HttpOnly` `auth_bind` cookie. Writes also send `X-CSRF-Token`.
- Retryable UI operations such as posting, replying and messaging carry an `Idempotency-Key`. Never automatically retry a write whose outcome is unknown.

## PonyGuard

`POST /auth/challenges?mode=auto` with `{account}` asks for a returning login only.
Only ordinary users who explicitly opted into `remember_device` during a successful
slider login may receive a browser challenge. The HttpOnly `picpony_device` cookie
lasts 14 days, including across logout. It cannot replace a password. The server
checks the account, device, password stamp, expiry and risk. An automatic proof
cannot be used for other accounts, registration, resend, reset or feedback.
Administrators always need a slider. Where configured they must also supply
`totp` (six digits). See the PonyGuard section of the Rust repository’s `DEPLOY.md`.

The server chooses `browser` (a local illustration, challenge ID, salt and bounded PBKDF2 iterations) or `slider`.
The browser submits `{work}` to `POST /auth/challenges/{id}/verification`. The workload raises
request cost; it is not evidence of human identity. Keep the cookie and use the returned
single-use proof once. No external service or CDN is involved.

Omitting the query always requests the original slider with `{x, trace}` verification. Reuse
an issued slider on step-up. Missing Web Crypto, verification errors or manual selection
switch to a new slider, not to a new automatic attempt. Respect HTTP 429. Closing the
dialog discards late callbacks; never resubmit a protected action on a timeout.

## Transport and adapters

[lib/api/http.ts](../lib/api/http.ts) owns transport:

| API | Use |
| --- | --- |
| `api()` | Decoded responses |
| `apiRequest()` + `readApi()` | A stream, header or other access to the `Response` |
| `ApiError` | HTTP status and backend code; `network` / `timeout` for transport failures |

A 404 maps to `notFound`; `notFoundStatuses` adds endpoint-specific cases. Preserve the backend message as `serverMessage`; user-facing errors use [lib/api/errors.ts](../lib/api/errors.ts).

A `CSRF_MISMATCH` refusal happens before the handler runs. Transport refreshes via `GET /auth/csrf` and sends the request once more. Other failures are not automatically retried.

Adapters map Rust's actual field names to domain types. Validate real inputs and nullable fields; do not add speculative aliases or coercions for fields whose types are guaranteed. `readObject` and `listOf` remain appropriate for third-party Derpibooru and image-search responses.

## Assistant turns

The [session](../lib/assistant/session.ts) follows one active turn through the [turn monitor](../lib/assistant/turnMonitor.ts). `GET /me/assistant/conversations/{cid}/turns/{tid}` owns the state, confirmation and persisted messages. `GET /me/assistant/tasks/{tid}/events` provides a live preview.

- `sync` replaces the preview before replay. `reset` drops the failed attempt, preserving completed tool rounds. Both discard queued characters.
- `paused`, `done` and `failed` close the stream and request a fresh projection. A signal during a read queues one check after it. Unexpected disconnects use bounded reconnects while polling continues.
- Reload restores a confirmation card from the projection. Issued browser calls wait for explicit review (`核对任务`); loading history must never dispatch them. The last receipt starts a new streaming round.
- A stop request can race with a terminal projection. Only the current turn can settle, and only persisted message IDs enter the conversation from server replies.

## Browser and server paths

All same-origin BFF handlers live under `/api/` (`/api/v1/*`, `/api/relay`, `/api/upload/submit`, `/api/search/*`, `/api/media/*`). Together with `/s/*` short links, they share `SANDBOX_HEADERS` (`Cache-Control: private, no-store`, `X-Content-Type-Options: nosniff`, `Content-Security-Policy: sandbox; default-src 'none'; frame-ancestors 'none'`, `X-Robots-Tag: noindex, nofollow`) from [lib/routeResponse.server.ts](../lib/routeResponse.server.ts) so API answers, local errors and rate-limit responses are never framed, sniffed or indexed. See [Relay and response boundaries](request-lines.md#relay-and-response-boundaries) for the anonymous hops and `next.config.ts` exclusion rules.

The browser reaches the Rust backend through the same-origin [API proxy](../app/api/v1/[...path]/route.ts). It:

- Forwards only the backend cookies, removing application preference cookies.
- Removes `Secure` from the returned `auth_bind` cookie when the incoming request is plain HTTP.
- Bounds bodyless requests at 30 seconds; upload bodies use the `BODY_IDLE_MS` pacing rule.
- Passes `Accept: text/event-stream` through unbuffered and without the total deadline, so the AI turn's live reply may outlast the ordinary read bound; `X-Accel-Buffering: no` keeps a front proxy from collecting it.
- Forwards conditional validators (`If-None-Match`, `If-Modified-Since`) and passes `ETag`, `Last-Modified`, and null-body `204`/`205`/`304` answers through cleanly.
- Sets `X-Content-Type-Options: nosniff`, `SANDBOX_CSP` and `X-Robots-Tag: noindex, nofollow` on every upstream and local-error (`400`, `408`, `413`, `499`, `502`) response.
- Forwards upstream `Cache-Control` (with `Vary: Authorization, Cookie`) only for `GET`/`HEAD` `200`/`304` responses without `Authorization` or `Set-Cookie` whose upstream `Cache-Control` carries `public` without `private` or `no-store`: anonymous requests keep `public`, while cookie-only browser reads (such as signed-in same-origin `<img>` tags carrying `auth_bind`) downgrade `public` to `private` and strip `s-maxage` so the browser caches public assets without allowing shared caches to store credentialed responses; every other response stays `private, no-store`.
- Expires public filter, blacklist and site-status caches (including the SSR bootstrap snapshot) after accepted admin writes.
- Adds only the effective media pin to the public policy when forced. The [admin policy extension](request-lines.md#site-wide-acceleration-and-traffic) reads usage only after a successful administrator response. Rewritten policy responses are private and omit upstream validators.

Server readers and route handlers use `upstreamOrigin()` from [lib/upstream.server.ts](../lib/upstream.server.ts) and append `/api/v1/...`; they do not fetch the relative browser proxy URL. Backend-hosted media resolves under `/api/v1/` (`/api/v1/media/...`, `/api/v1/mascots/images/...`, `/api/v1/ponies/assets/...`, `/api/v1/translation/files/...`). `SITE_ORIGIN` is the canonical site origin for relay headers, own-host link matching and status probes, not a static asset host.

## Verification

Run `bun run check` after transport or adapter changes. The focused suites are `tests/unit/apiTransport.test.mjs`, `tests/unit/apiErrors.test.mjs` and `tests/unit/sessionAndTags.test.mjs`. If reads change, also run `bun run net:audit`.
