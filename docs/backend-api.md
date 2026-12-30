# Backend API

Protocol and transport rules for the Rust backend at [api.picpony.top](https://api.picpony.top). Resource caching belongs to [Data requests](data-requests.md); Derpibooru routing belongs to [Request lines](request-lines.md).

## Protocol

- The API surface is `/api/v1/...`. The path ID is authoritative; a conflicting body ID returns 400. GET requests have no body.
- A successful response is a bare JSON DTO, or 204 without a body. There is no `success` envelope.
- A failure is non-2xx with `{"error":{"code","message"}}`.
- Login and registration return `{ token, csrf_token, expires_in }`. Read the profile with `GET /me`, which embeds active `equipped_badges`.
- Only `GET /me` includes `upstream_credential_status`: `unbound`, `no_activity` (pending legacy check), `key_verified` (authenticated key without a visible favourite or vote), `verified` (authenticated key and confirmed profile), or `invalid`. Only `verified` supplies a public `upstream_identity`. Never infer an unbound key from an absent identity. Account changes update the session immediately; verification never downloads the key.
- `upstream_credential_revision` prevents an older session response from undoing a credential change. `upstream_binding_revision` matches `binding_revision` on `/me/upstream-credential` and changes on replacement or removal. Never persist or prefill the key. Discard both forms of legacy browser storage on startup and on session updates.
- `verified` and `key_verified` accounts use the signed-in API without a local key. Send `expected_credential_revision` from `/me` with every operation. `GET /me/derpi/favorites` and `GET /me/derpi/uploads` take `page` and `per_page` (1–50); `GET /me/derpi/filters` and `GET /me/derpi/filters/{id}` take just the revision. Private resources belong to one session and revision.
- Stage at `POST /me/uploads/works`, then send `{ expected_credential_revision, url, tag_input, source_url?, description? }` to `POST /me/derpi/images`. Only an owned, live work URL is accepted. The server returns `{image:{id}}` on success. A rejection may include field `errors`; a lost or malformed success remains unconfirmed. Do not replay.
- `GET /forum/posts` supports `summary=1` for lightweight list rows; the frontend always requests summary rows for forum lists.
- A session needs both `Authorization: Bearer <token>` and the backend's `HttpOnly` `auth_bind` cookie. Writes also send `X-CSRF-Token`.
- Retryable UI operations such as posting, replying and messaging carry an `Idempotency-Key`. Never automatically retry a write whose outcome is unknown.

## PonyGuard

`POST /auth/challenges?mode=auto` with `{account}` lets the server select the login
challenge. The first login on a browser requires a slider. After a successful password
and slider login for an ordinary account, the server automatically issues an HttpOnly
`picpony_device` cookie for 14 days. It survives logout, but does not extend the
session or replace the password. Automatic verification does not renew the cookie.
The server checks the account, device, password stamp, expiry and risk. Repeated
failures or rate limits can require a slider again. Administrators always need a
slider. Automatic proofs cannot be used for other accounts, registration, resend,
reset or feedback. See the PonyGuard section of the Rust repository’s `DEPLOY.md`.

The server chooses `browser` or `slider`. Browser work uses the versioned
`sha256-12-v1` contract in [ponyGuard.ts](../lib/ponyGuard.ts). The client uses
Web Crypto in batches of 32 and stops at 65,536 candidates or a 1.2 s budget.
The input is the ASCII salt, a colon and the decimal nonce; the first 12 bits of
the SHA-256 digest must be zero. Send `{nonce}` to `POST /auth/challenges/{id}/verification`.
This is a bounded cost, not proof of human identity. Never send a password, an account
or browser data to a third-party verifier.

Omitting the mode always requests the original slider with `{x, trace}` verification.
Reuse an issued slider. Each submitted challenge is single-use; a rejected or expired
puzzle needs a new challenge. Browser challenges last 90 seconds, sliders 300 seconds,
and proofs 120 seconds. The challenge cookie is refreshed for 10 minutes at issuance.

Challenge requests have an 8 s timeout and are cancelled on close. Manual selection,
unknown algorithms, missing Web Crypto or failed automatic verification switch to a
slider. HTTP 429 stops automatic retries. A login rejected for an invalid proof reopens
a slider, not an automatic attempt. Never resubmit a protected action on a timeout.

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

## Image auto-tagging

- After an image is selected, `GET /me/auto-tags/status` reports `{available}`. Selection alone must not send the image.
- The explicit `自动打标` action sends one original image as multipart `file` to `POST /me/auto-tags`. It is separate from staging and publication. The proxy allows 80 seconds for the response after the upload finishes.
- The response is `{tags, cached, image_sha256, first_frame_only?}`. A first-frame result (GIF, animated WebP or APNG) must not set a rating. The server keeps confidence scores in `[0.90, 1]` and shares the first successful result, even `[]`, for 30 minutes by file content. Apply it once per selected image without replacing manual choices.
- The backend rechecks the session and bound model before sending the image. A disabled or unbound model also blocks cached responses. Requests waiting on an identical image can return 429; leave retries to the user.
- Stopping the wait discards the result locally. The server may still complete an accepted request. `重新检查` refreshes availability only; neither action automatically sends the image again.
- `GET /admin/assistant/providers` includes `harness.auto_tag_model_id` and its readiness. `PUT /admin/assistant/auto-tag-config` takes `{revision, auto_tag_model_id}` and returns the harness. `PUT /admin/assistant/chat-routing-config` takes `{revision, primary_model_id, fallback_model_ids}` and returns the full configuration. Model edits omit routing fields. Both PUTs require explicit keys, including `null` to clear a model and `[]` for no fallbacks.
- Roll out the database migrations and all backend instances before the frontend. Older backends require routing fields on every model edit and do not expose the two binding endpoints.

## Assistant turns

The [session](../lib/assistant/session.ts) follows one active turn through the [turn monitor](../lib/assistant/turnMonitor.ts). `GET /me/assistant/conversations/{cid}/turns/{tid}` owns the state, confirmation and persisted messages. `GET /me/assistant/tasks/{tid}/events` provides a live preview.

- `sync` replaces the preview before replay. `reset` drops the failed attempt, preserving completed tool rounds. Both discard queued characters.
- `paused`, `done` and `failed` close the stream and request a fresh projection. A signal during a read queues one check after it. Unexpected disconnects use bounded reconnects while polling continues.
- Reload restores a confirmation card from the projection. Issued browser calls wait for explicit review (`核对任务`); loading history must never dispatch them. The last receipt starts a new streaming round.
- A stop request can race with a terminal projection. Only the current turn can settle, and only persisted message IDs enter the conversation from server replies.
- `GET /me/assistant/conversations/{cid}/messages` includes `turn_id` on every message, and turn projections include `user_message_id` and per-message `turn_id` so newly sent turns carry persisted IDs before reload.
- `DELETE /me/assistant/conversations/{cid}/messages/{mid}` deletes the entire turn containing `mid` (user prompt, assistant replies and hidden tool rows) and returns `{ conversation_id, revision, removed, deleted_turn_id, deleted_message_ids, cleared_compactions, cancelled_turns }`. The panel exposes the delete action on user messages only (while the API accepts any visible message ID in the turn), blocks deletion while a turn or unconfirmed send is active, revokes local `blob:` attachment URLs on every removed message, and resyncs conversation state on `409 HISTORY_CONFLICT`.

## Browser and server paths

All same-origin BFF handlers live under `/api/` (`/api/v1/*`, `/api/relay`, `/api/upload/submit`, `/api/search/*`, `/api/media/*`). Together with `/s/*` short links, they share `SANDBOX_HEADERS` (`Cache-Control: private, no-store`, `X-Content-Type-Options: nosniff`, `Content-Security-Policy: sandbox; default-src 'none'; frame-ancestors 'none'`, `X-Robots-Tag: noindex, nofollow`) from [lib/routeResponse.server.ts](../lib/routeResponse.server.ts) so API answers, local errors and rate-limit responses are never framed, sniffed or indexed. See [Relay and response boundaries](request-lines.md#relay-and-response-boundaries) for the anonymous hops and `next.config.ts` exclusion rules.

The browser reaches the Rust backend through the same-origin [API proxy](../app/api/v1/[...path]/route.ts). It:

- Removes application preference cookies. The device cookie is only sent to the challenge and login POSTs; the challenge cookie also reaches registration, resend, reset and search feedback. Neither accompanies anonymous media reads.
- Preserves multiple `Set-Cookie` headers. On plain HTTP it strips `Secure` and replaces `SameSite=None` with `Lax` for local testing; use HTTPS in production.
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
