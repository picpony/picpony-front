# Backend API

Protocol and transport rules for the Rust backend at [api.picpony.top](https://api.picpony.top). Resource caching belongs to [Data requests](data-requests.md); Derpibooru routing belongs to [Request lines](request-lines.md).

## Protocol

- The API surface is `/api/v1/...`. The path ID is authoritative; a conflicting body ID returns 400. GET requests have no body.
- A successful response is a bare JSON DTO, or 204 without a body. There is no `success` envelope.
- A failure is non-2xx with `{"error":{"code","message"}}`.
- Login and registration return `{ token, csrf_token, expires_in }`. Read the profile with `GET /me`, which embeds active `equipped_badges`.
- Only `GET /me` includes `upstream_credential_status`: `unbound`, `no_activity` (awaiting verification), `key_verified` (authenticated key without a visible favourite or vote), `verified` (authenticated key and confirmed profile), or `invalid`. Only `verified` supplies a public `upstream_identity`. Never infer an unbound key from an absent identity. Account changes update the session immediately; verification never downloads the key.
- `upstream_credential_revision` prevents an older session response from undoing a credential change. `upstream_binding_revision` matches `binding_revision` on `/me/upstream-credential` and changes on replacement or removal. Never persist or prefill the key. Use the same field allowlist for reading, merging and writing the device session. Only keep the confirmed favourites visibility settings there; the full preferences and access grants stay in the in-memory `GET /me` resource.
- `verified` and `key_verified` accounts use the signed-in API without a local key. Send `expected_credential_revision` from `/me` with every operation. `GET /me/derpi/favorites` and `GET /me/derpi/uploads` take `page` and `per_page` (1–50); `GET /me/derpi/filters` and `GET /me/derpi/filters/{id}` take just the revision. Private resources belong to one session and revision.
- Stage at `POST /me/uploads/works`, then send `{ expected_credential_revision, url, tag_input, source_url?, description? }` to `POST /me/derpi/images`. Only an owned, live work URL is accepted. The server returns `{image:{id}}` on success. A rejection may include field `errors`; a lost or malformed success remains unconfirmed. Do not replay.
- `GET /forum/posts` supports `summary=1` for lightweight list rows; the frontend always requests summary rows for forum lists. A full tag-group share uses `tags` for tag groups and separate `hidden_tags` and `spoilered_tags` for block groups.
- `GET /announcements` and `GET /announcements/latest` return Markdown source. Render it with the shared [Markdown renderer](design/typography-and-copy.md#rich-text-rhythm), including in admin previews.
- `POST /site-visits` sends only `{ visitor_id }`. Check the route locally and never send a path, query, fragment or session with the beacon.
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

The decorative WebP files in `public/img/caicai/guard/` are separate from the
server's private puzzle backgrounds and stickers. Browser verification shows
the confirmation during its existing feedback interval. A rate limit shows
the hourglass; a slider failure that needs user intervention shows the puzzle
illustration. Automatic resets keep the puzzle area available for the next
challenge. Artwork loading never gates verification or retries.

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

## Dictionary workbench

- Apply migrations 0069 (feedback) and 0070 (batch plans and history), then deploy the Rust API before the client. Image details use `GET /dictionary/tags/exact?name=…`, never a page of fuzzy results. Keep `oc:` and `artist:` in the lookup and translation cache key. A successful miss is `{ "tag": null }`; transport errors are not misses.
- Single tag deletion uses `DELETE /editor/dictionary/tags/{id}?expected_revision=N`. Include zero. Missing or stale revisions return 409; refresh before reconfirming.
- Create-only TXT exchange uses `en = cn, alias` or `#!picpony-v1 ` followed by a JSON string array `[en, cn, ...aliases]` for delimiter-sensitive rows. Use JSON for full metadata and translation updates.
- Editors follow `/admin?tab=glossary&editTag=…` to the authenticated `GET /editor/dictionary/tags/exact` read. The authenticated list is `GET /editor/dictionary/tags`. Public lists, suggestions, exact reads and bulk translations exclude sensitive rows.
- Search is literal by default. The expanded filter sends `advanced=true`, optionally `exact=true`. For example, `(en:oc:* OR en:artist:*) AND 原创` finds original translations in both namespaces. The list and filtered exports share the same grammar.
- POST/PUT send independent `original_translation`, `sensitive` and `restricted` flags. Omitted flags retain their values on update. Keep the revision guard and handle `409 ALREADY_EXISTS` on a duplicate canonical name, even after a successful preflight check.

### Batch management

Selection is local to one signed-in console. Keep each selected ID, spelling and original revision across ordinary page and filter changes, including when a new page contains a selected row. Re-select a changed item explicitly. Duplicate mode uses `GET /editor/dictionary/duplicates?group_by=en|cn&page=1&limit=20` with group-based pagination. Only complete English groups are eligible for conservative suggestions; the operator always decides what to delete.

- POST `/editor/dictionary/batches/preview` with `operation` (attributes or delete), `note` and `items`. Each item names `id` and `expected_revision`. Only attribute items include `patch`: omit a field to leave it untouched. Quick marking uses the same endpoint with one patch per changed item. Limits are 500 attribute edits or 200 deletions. The preview reports changes, no-ops, conflicts and refused items. Any conflict blocks the entire submission.
- POST `/editor/dictionary/corrections/preview` with `terms`, `method` (alias, reset or replace), optional replacement, excluded IDs and a note. Match whole names only. A reset clears every alias on a matching row, not just the matching alias. Re-preview any exclusion.
- GET `/editor/dictionary/batches` (12 records per page) and `/editor/dictionary/batches/{id}` show committed changes. POST `/editor/dictionary/batches/{id}/undo` only previews an undo. Deletion is permanent; never offer undo on a deletion or another undo.
- All valid previews are actor-bound for ten minutes. Only POST `/editor/dictionary/batches` with `{ batch_id }` and an idempotency key commits a plan. On conflict, preserve the user's edits and refresh the list. On an unknown outcome, check history before taking any further action; do not automatically resubmit.
- Editors can mark individual tags sensitive. Only administrators can remove the mark, manage it in bulk, filter by it, delete a sensitive tag or inspect sensitive history. Public dictionary visibility remains unchanged.

### Feedback review

- The UI requires sign-in to submit feedback. `POST /dictionary/feedback` sends `tag`, `content` and `suggestion` separately. An empty `suggestion` string means no proposed translation. Never infer a translation from the explanation.
- GET /editor/dictionary/feedback returns cursor-paged reports and global counts for pending, processed, rejected, all and pending guests. Each row includes a revision, the current translation, the number of pending reports for that name and a staff-only review note. Overview and glossary reuse the pending queue resource.
- To accept a report, POST or PUT the dictionary tag **once**, adding `feedback: { id, expected_revision, note }` alongside the tag fields and its own version. Do not send a second status write. Cancel, switching entries or leaving a creation dialog detaches the report. A conflict leaves the draft available for review.
- To reject or reopen a report, PUT /editor/dictionary/feedback/{id} with `status`, `expected_revision` and an optional internal `note`. Do not retry unconfirmed writes. POST /admin/guest-feedback/deletions requires explicit confirmation in the UI and an idempotency key; it affects **all** pending guest reports, not just the current page.

## Translation workbench

The optional translation desk splits names into local reference words without changing the full tag. Derpibooru reads are opt-in; only exact matches are shown. References modify the draft only. The existing text translation hook translates individual descriptions only on request. Whole-library progress uses stats.total and stats.translated; ten_plus excludes artist and OC prefixes and requires at least ten pictures. The leaderboard counts translated tags by last editor. Select a contributor to reset conflicting filters and search for the exact username with the ordinary translator filter. The first ten rows come from list statistics, and the full list is requested only on expansion.

Admins can open the sensitive-only view from the glossary toolbar. Advanced conditions invalid_name, invalid_category and invalid_alias find naming, category and normalized alias issues without modifying data.

## Dictionary imports and exports

- Plain-text import is create-only. JSON and JSONL accept an array, `{tags:[…]}`, `{entries:[…]}`, or one JSON object per line. Preview invalid and duplicate source rows before submitting; new rows must pass the editor role and current backend validation.
- The separate `更新已有翻译` tool allows per-field selection after choosing a row. It accepts JSON/JSONL (including comment lines), keeps the first valid spelling and reports physical line numbers or one-based array positions. POST /editor/dictionary/import-preview reads at most 20 names per page. A missing or ambiguous match is not writable. Empty fields preserve existing content. Category, popularity and flags cannot be supplied by the file. Review and select replacements explicitly. Each selected PUT carries the preview revision and a fresh idempotency key; a conflict needs a new preview. An unknown receipt stops subsequent writes.
- Create-only imports use one write per row. A 409 is a known skip. Network/timeouts/5xx are uncertain outcomes; report their source rows and do not retry automatically. Check for an exact existing tag before any manual retry. The client caps each serialized import at 900 KiB and at 10,000 rows.
- Current-page TXT remains round-trippable through the text parser. Current-page JSON includes only the row fields intended for re-import. Neither is a full-library export.
- Export translated-only with GET /editor/dictionary/exports/translated (streaming NDJSON). Filtered full export uses the existing POST /editor/dictionary/exports → GET /{id} → GET /{id}/download lifecycle. Poll status, honour cancellation and expiry, and verify the browser actually receives non-empty bytes. A successful job creation is not a completed export.
- Never repeat a filtered export POST after an unknown acknowledgement. Keep the job ID once returned; status reads can be retried, while the download GET is safe to repeat. The backend enforces per-account concurrent job limits.

## Wiki workbench

The glossary combines wiki_overlap, exclude_artist and exclude_oc with ordinary search, advanced filters and background exports. Only an expanded editor requests GET /wiki/match. Ignore partial alternate-name matches. Applying selected fields edits the draft only; an explicit save still uses the original dictionary revision. Wiki writes invalidate cached comparisons and dictionary pages.

The Rust wiki API is exposed through the normal same-origin admin transport. Public reads use `GET /wiki/entries?keyword=…&page=1&limit=50`; editors use `GET /editor/wiki/duplicates?page=1&limit=50`. Read results are pages, not an invitation to fetch all entries to the browser.

Administrators create and update with `POST /admin/wiki/entries` and `PUT /admin/wiki/entries/{id}`. Updates must carry the row's `expected_revision`. Deletion uses `DELETE /admin/wiki/entries/{id}?expected_revision=N`. Preserve every field, particularly `locked`; stale edits show a conflict and must not retry automatically.

JSON and text imports are administrator-only: `POST /admin/wiki/imports {entries:[…]}` and `POST /admin/wiki/text-imports {lines:[…]}`. The panel caps files and the normalized UTF-8 request at 900 KiB and accepts up to 10,000 entries. JSON accepts an array or `{entries:[…]}`. Use `en`, `alternate`, `original_dub`, `mandarin_dub`, `fan_citation`, `official_citation`, `description` and a boolean `locked`. Row IDs, editor IDs, revisions and timestamps are never submitted. Unknown fields make a row invalid so an unrecognised format cannot silently clear a translation. In replace mode JSON replaces the unlocked record, while text preserves alternate names and citations. Both skip locked entries. Keep blank lines in the text request: invalid_indices are zero-based source positions. Report one-based failures and retain only those rows for manual correction. Current-page exports use the loaded page only. JSON includes all editable fields; TXT uses four columns. Quote fields with commas, quotes or line breaks and double embedded quotes. Keep each logical record at its starting line with empty placeholders for continuation lines. Unclosed quotes prevent submission. English names must not span lines.

POST /admin/wiki/batches takes lock, unlock or delete plus 1–200 versioned rows. Frozen selections survive page changes. The server rejects the entire transaction for stale rows or a deletion containing locked rows. Import defaults to fill_only=true in this panel and never arbitrarily chooses a duplicate from the database.

To trim quotes, post `{confirm:false}` to `/editor/wiki/maintenance/trim-quotes`. Review the affected count and up to five before/after examples. Submit `{confirm:true,expected_revision:N}` with the preview revision. A 409 requires another preview. Only paired outer quotes on unlocked English names are removed, never quotes in other fields.

Full-table maintenance is separate from ordinary editing and editor-authorized: `POST /editor/wiki/maintenance/{merge-alternates|deduplicate|split-names} {confirm:true}`. Clear unlocked entries only using `POST /admin/wiki/clearing {confirm:true}`. Show an action-specific confirmation first. These operations run transactionally; a lost answer is unknown, not permission to resubmit. All maintenance skips locked entries. Deletion requires unlocking first, using a separate revision-checked save without changing text. Deduplication keeps locked entries first, then the richer row, then the lower ID. Splitting copies entry fields to each new name. Route-level role checks remain authoritative.

## Translation services

Use `/admin?tab=text-translation` for both services. Text uses the existing Azure configuration and POST /translations. Tests use saved settings, not draft values. Only the server handles provider credentials. Text requests allow 30 seconds at the provider, 35 at Rust, 40 at the proxy and 45 in the browser.

- GET/PUT /admin/translation reads or replaces Lens settings. Send translate_enabled, timeout_ms (5000–60000), cache_mib (16–2048), expected_revision, api_key (empty to keep), clear_key and an idempotency key. A 409 requires review. The loopback address is not user-editable.
- GET /admin/translation/health is a liveness probe only. Confirm before POST /admin/translation/test, which sends a fixed test image using the saved key. Allow up to 75 seconds on the frontend proxy. A successful response confirms that the JPEG decoded.
- POST /translation/requests with the canonical HTTPS gallery image URL in `image`. Repeated requests for the same image share one translation. Poll GET /translation/requests?image=… only while translating; stop on completed, failed or not_found. A completed result references a same-origin JPEG under /api/v1/translation/files/. A different picture while busy returns 429. No plugin fallback, claim, submission or queue administration endpoints remain.
- Run PostgreSQL migration 0073 before deploying. The switch defaults off. The server needs its secret keyring and a Lens worker reachable on loopback that returns JPEG. Do not put internal keys in public environment variables or browser storage.

## Image auto-tagging

- After an image is selected, `GET /me/auto-tags/status` reports `{available}`. Selection alone must not send the image.
- The explicit `自动打标` action sends one original image as multipart `file` to `POST /me/auto-tags`. It is separate from staging and publication. After the upload finishes, the proxy uses the [model response budget](#model-bindings).
- The response is `{tags, cached, image_sha256, first_frame_only?}`. A first-frame result (GIF, animated WebP or APNG) must not set a rating. The server keeps confidence scores in `[0.90, 1]` and shares the first successful result, even `[]`, for 30 minutes by file content. Apply it once per selected image without replacing manual choices.
- The backend rechecks the session and bound model before sending the image. A disabled or unbound model also blocks cached responses. Requests waiting on an identical image can return 429; leave retries to the user.
- Stopping the wait discards the result locally. The server may still complete an accepted request. `重新检查` refreshes availability only; neither action automatically sends the image again.

## Model bindings

Use `/admin?tab=ai-assistant` for providers, credentials, models and bindings. `GET /admin/assistant/providers` returns providers, models and the harness on one revision. The `auto_tag_*` and `semantic_search_*` harness fields report the bound model ID, display name, provider name, model, readiness and status. Offer ready models, including those outside chat routing. Keep an unavailable selection visible for replacement or removal. Test a saved model with `POST /admin/assistant/models/{id}/benchmarks`. The proxy allows up to 215 seconds for model benchmarks, semantic parsing and auto-tagging. Benchmark polling keeps the original request ID for up to 220 seconds. Catalogue discovery keeps its separate 30-second proxy and 90-second polling limits.

Model edits use seconds and K (1 K = 1024 tokens). Fractional input must represent a whole millisecond or token. Renaming or disabling a model must preserve its exact stored limits.

| PUT endpoint | Required body | Response |
| --- | --- | --- |
| `/admin/assistant/auto-tag-config` | `{revision, auto_tag_model_id}` | Harness |
| `/admin/assistant/semantic-search-config` | `{revision, semantic_search_model_id}` | Harness |
| `/admin/assistant/chat-routing-config` | `{revision, primary_model_id, fallback_model_ids}` | Full configuration |

Send a model UUID to bind, explicit `null` to unbind and `[]` for no fallbacks. Merge a returned harness and its revision into the shared snapshot. Model edits omit routing and binding fields. Disabling a model or its provider leaves the binding unavailable; deleting the model clears its bindings.

The admin harness returns the effective `auto_tag_prompt` and `semantic_search_prompt` and the server defaults `auto_tag_default_prompt` and `semantic_search_default_prompt`. Use these texts directly. Older snapshots without them still support model-only edits.

Each feature PUT accepts its own optional prompt string alongside the required revision and model ID. For a prompt-only edit, repeat the saved ID, even when it is `null` or the model is unavailable. Omit an unchanged prompt. Restoring the default changes only the draft until confirmation, then sends `""`. Blank input also restores the default. Custom prompts are trimmed, limited to 12,000 Unicode code points and must not contain control characters other than tabs and line breaks (CR, LF).

- Auto-tagging uses the system prompt. The server supplies the image, first-frame rules and fixed JSON contract (`tags` entries with `name` and `confidence`) separately.
- A custom search template must contain exactly one literal `{query}`. It is replaced in place once with the search text.

Search mode and feedback stay under `/admin?tab=semantic`. `GET` and `PUT /admin/semantic-search` manage `semantic_search_mode` independently. Only `qwen` can use the cloud. Removing the binding does not disable search or change the mode: `qwen` falls back to local parsing and `legacy` stays local. See [Search queries](data-requests.md#search-queries) for timing and cache invalidation.

After building, run `node tests/browser/run.mjs --auto-tags` against local fixtures to verify independent bindings, prompt edits and resets, and the search settings link.

## Assistant turns

The [session](../lib/assistant/session.ts) follows one active turn through the [turn monitor](../lib/assistant/turnMonitor.ts). `GET /me/assistant/conversations/{cid}/turns/{tid}` owns the state, confirmation and persisted messages. `GET /me/assistant/tasks/{tid}/events` provides a live preview.

- `sync` replaces the preview before replay. `reset` drops the failed attempt, preserving completed tool rounds. Both discard queued characters.
- `paused`, `done` and `failed` close the stream and request a fresh projection. A signal during a read queues one check after it. Unexpected disconnects use bounded reconnects while polling continues.
- Reload restores a confirmation card from the projection. Issued browser calls wait for explicit review (`核对任务`); loading history must never dispatch them. The last receipt starts a new streaming round.
- A stop request can race with a terminal projection. Only the current turn can settle, and only persisted message IDs enter the conversation from server replies.
- `GET /me/assistant/conversations/{cid}/messages` includes `turn_id` on every message, and turn projections include `user_message_id` and per-message `turn_id` so newly sent turns carry persisted IDs before reload.
- `DELETE /me/assistant/conversations/{cid}/messages/{mid}` deletes the entire turn containing `mid` (user prompt, assistant replies and hidden tool rows) and returns `{ conversation_id, revision, removed, deleted_turn_id, deleted_message_ids, cleared_compactions, cancelled_turns }`. The panel exposes the delete action on user messages only (while the API accepts any visible message ID in the turn), blocks deletion while a turn or unconfirmed send is active, revokes local `blob:` attachment URLs on every removed message, and resyncs conversation state on `409 HISTORY_CONFLICT`.
- A deletion receipt must contain a valid revision and the exact list of removed messages. A missing target returns `removed: 0`, `deleted_turn_id: null` and an empty list. Never infer a successful deletion from a revision alone.

## Browser and server paths

All same-origin BFF handlers live under `/api/` (`/api/v1/*`, `/api/relay`, `/api/search/*`, `/api/media/*`). Together with `/s/*` short links, they share `SANDBOX_HEADERS` (`Cache-Control: private, no-store`, `X-Content-Type-Options: nosniff`, `Content-Security-Policy: sandbox; default-src 'none'; frame-ancestors 'none'`, `X-Robots-Tag: noindex, nofollow`) from [lib/routeResponse.server.ts](../lib/routeResponse.server.ts) so API answers, local errors and rate-limit responses are never framed, sniffed or indexed. See [Relay and response boundaries](request-lines.md#relay-and-response-boundaries) for the anonymous hops and `next.config.ts` exclusion rules.

The browser reaches the Rust backend through the same-origin [API proxy](../app/api/v1/[...path]/route.ts). It:

- Removes application preference cookies. The device cookie is only sent to the challenge and login POSTs; the challenge cookie also reaches registration, resend, reset and search feedback. Neither accompanies anonymous media reads.
- Preserves multiple `Set-Cookie` headers. On plain HTTP it strips `Secure` and replaces `SameSite=None` with `Lax` for local testing; use HTTPS in production.
- Ordinary bodyless requests have a 30-second deadline. For the two dictionary download GETs (`/editor/dictionary/exports/translated` and `/editor/dictionary/exports/{id}/download`), allow 30 seconds for headers and 60 seconds of inactivity between chunks, not a fixed deadline for the whole file. Upload bodies use `BODY_IDLE_MS` pacing.
- Passes `Accept: text/event-stream` through unbuffered and without the total deadline, so the AI turn's live reply may outlast the ordinary read bound; `X-Accel-Buffering: no` keeps a front proxy from collecting it.
- Forwards conditional validators (`If-None-Match`, `If-Modified-Since`) and passes `ETag`, `Last-Modified`, and null-body `204`/`205`/`304` answers through cleanly.
- Sets `X-Content-Type-Options: nosniff`, `SANDBOX_CSP` and `X-Robots-Tag: noindex, nofollow` on every upstream and local-error (`400`, `408`, `413`, `499`, `502`) response.
- Forwards upstream `Cache-Control` (with `Vary: Authorization, Cookie`) only for `GET`/`HEAD` `200`/`304` responses without `Authorization` or `Set-Cookie` whose upstream `Cache-Control` carries `public` without `private` or `no-store`: anonymous requests keep `public`, while cookie-only browser reads (such as signed-in same-origin `<img>` tags carrying `auth_bind`) downgrade `public` to `private` and strip `s-maxage` so the browser caches public assets without allowing shared caches to store credentialed responses; every other response stays `private, no-store`.
- Expires public filter, blacklist and site-status caches (including the SSR bootstrap snapshot) after accepted admin writes.
- Adds only the effective media pin to the public policy when forced. The [admin policy extension](request-lines.md#site-wide-acceleration-and-traffic) reads usage only after a successful administrator response. Rewritten policy responses are private and omit upstream validators.

Server readers and route handlers use `upstreamOrigin()` from [lib/upstream.server.ts](../lib/upstream.server.ts) and append `/api/v1/...`; they do not fetch the relative browser proxy URL. Backend-hosted media resolves under `/api/v1/` (`/api/v1/media/...`, `/api/v1/mascots/images/...`, `/api/v1/ponies/assets/...`, `/api/v1/translation/files/...`). `SITE_ORIGIN` is the canonical site origin for relay headers, own-host link matching and status probes, not a static asset host.

## Verification

Run `bun run check` after transport or adapter changes. The focused suites are `tests/unit/apiTransport.test.mjs`, `tests/unit/apiErrors.test.mjs` and `tests/unit/sessionAndTags.test.mjs`. If reads change, also run `bun run net:audit`.

### Upstream source snapshots

Deploy backend migrations 0071 and 0072 before enabling source updates. Administrators use 词库编辑 → 工具 → Derpibooru 数据更新, separate from create-only text or JSON import. The active dataset determines the rating sample. A preview does not change live results.
GET /admin/dictionary/imports returns the latest jobs and active/previous image dataset identifiers.
POST creates a tags (.ppsync) or images (.ppdata) job. PUT /admin/dictionary/imports/{id}/chunks
carries ordered 512 KiB binary slices encoded as base64 JSON. For explicit resume, the uploader requests
`GET /admin/dictionary/imports/{id}/chunks?from_part=N` for up to 32 ordered `{part,sha256}` entries per page.
Check the job kind, size and received bytes on every page and compare each prefix slice with Web Crypto.
Upload only the remaining bytes; stop on any mismatch or missing part. Refresh after an uncertain response; never automatically replay a decision.
POST /admin/dictionary/imports/{id}/decision requests publish, cancel or rollback. Publishing the
dictionary replaces source counts and categories only; rollback applies to versioned image indexes
only. GET /editor/dictionary/restriction-stats is an on-demand suggestion, never a flag write.

## Tag glossary cache

Apply PostgreSQL migration `0074` and deploy the Rust API before enabling `词库编辑` → `查译缓存设置`.
The public `GET /dictionary/cache-policy` and administrator `GET /admin/dictionary/cache-policy` return
`hit_seconds` (0–7,776,000; default 30 days), `miss_seconds` (0–604,800; default one day) and `revision`.
Zero disables reuse for that class of answer, not its display in the current request.
`POST /dictionary/translations` includes `cache_policy` from the same read-only snapshot as the names and
categories, so a cold lookup does not need a parallel policy request.

Send both durations and `expected_revision` with `PUT /admin/dictionary/cache-policy` and an `Idempotency-Key`.
Every accepted write increments the revision. Sending the saved durations explicitly refreshes the glossary.
On `409 GLOSSARY_CACHE_CONFLICT`, preserve the draft and load the latest configuration for review. After an
unknown outcome, compare the version and settings before another write. Never automatically replay the PUT.

See [Picture tags](data-requests.md#picture-tags) for client invalidation and SSR behaviour. After a production
build, run `node tests/browser/run.mjs --glossary-cache` with the local fixtures.
