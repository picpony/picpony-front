# Data requests

Resource reads, caching, SSR seeds, prefetch and settings synchronization. Transport rules are in [Backend API](backend-api.md).

## State ownership

| State | Owner | Key |
| --- | --- | --- |
| Server answers | `lib/resource.ts` | Read arguments |
| Screen state | `lib/screenState.ts` | Screen identity |
| Resource catalogue | `lib/resources.ts` or domain `queries.ts` | Domain-defined arguments |

Screens use `useResource`; they do not fetch directly. Use `useScreenStateFor` when the same screen component can represent different records.

Both stores are in memory. Reloading reloads data. The week-long tag-count and tag-translation caches are separate concerns.

## Resource snapshots

`useResource` returns `{ data, error, isLoading, isStale, isPrevious, refresh }`.

- Show a placeholder when `data === undefined`, not whenever `isLoading` is true.
- Keep existing data visible during refresh.
- Pass `SKIP` for an unselected tab, signed-out visitor or unresolved ID.
- Use `isNotFound`, `isRetryable` and `apiErrorMessage` from `lib/api/errors.ts`. Do not show raw engine errors.
- Paged lists pass `keepPrevious`. If `isPrevious` and `error` are both set, report the failed page turn.
- Scope retained pages by owner and content filter. `SKIP`, a new owner or a changed browsing fingerprint must discard the retained answer.
- Put a filter snapshot in both the resource key and the actual request; policy waits must not change what that key means.

### Refresh and sessions

`refetchInterval` refreshes mounted data quietly, with ±10% jitter. It skips hidden/offline periods and catches up on return. Current message intervals are ten seconds for an open conversation's newest page, 30 seconds for visible contacts and 60 seconds for the shell badge. Reading messages updates `unreadCounts` immediately.

Transport owns session expiry. A token-bearing 401 is confirmed by one `GET /me` per token unless that failing request already was `GET /me`. Token-checked cleanup cannot sign out a newer login. Report session expiry once.

PicPony reads default to a 15-second deadline, overridable by `timeoutMs`. Writes have no default deadline: aborting a client request does not establish that the server rejected it.

## SSR seeds

| Route | Server data |
| --- | --- |
| `/` | Addressed `全部` page up to page 20 and, only on page 1 of `全部`, the anonymous featured image; layout startup reads `GET /api/v1/bootstrap` once and shares policy, maintenance, filter definitions, blacklist and `seasonal_themes` across the request (when bootstrap fails, `SettingsSync` falls back once to `GET /api/v1/seasonal-themes` on mount; admin writes under `/admin/seasonal-themes*` expire `SITE_STATUS_CACHE_TAG`) |
| `/?tab=forum` | Initial default forum list (`summary=1`) |
| `/about` | Team roster with its public revision. Accepted roster mutations advance a process-wide generation. The one-minute memo reads with `no-store` and rejects mixed revisions and late pre-edit results. The editing tab invalidates its resource and shares only the committed revision via `LS_KEYS.teamRevision`; older prefetched seeds cannot overwrite the edit. |
| `/stats` | Default seven-day statistics; other date windows read on the client |
| `/user/[id]` | Profile header; missing users call `notFound()` |
| Direct `/pic/[id]` | Publicly visible picture and glossary, or a media-free [access requirement](#picture-detail-access) |

The image overlay performs no server read. It starts from its list row. Personal data and search results are requested after hydration. All visitors share the public featured-image seed for their content filter. Private Derpibooru lists are keyed by session and credential revision, apply device and site exclusions, and clear the detail sequence on departure or account change. A thread is never read on the server, including for metadata, because its read counts a view; it sets its title with `useDocumentTitle`.

### Seed and write contracts

Use `resource.seed(args, value, fetchedAt)` through `initial`; image detail uses `seedImageDetail`.

- Build resolved entries directly. A cold seed or write must not enqueue a fetch.
- Seed synchronously, including the first snapshot and `args`; rAF publication is too late for hydration.
- Preserve `Math.min(generatedAt, Date.now())`. Never relabel old RSC data as fresh.
- Seeding is a no-op on the server, where module state is shared across requests.
- Writes replace and cancel older work, preserve the existing entry's age and publish on the normal paint boundary.
- Imperative `read()` returns the current value, not an obsolete settled promise.
- First entry insertion registers lifecycle cleanup; subscriber placeholders remain distinct from real queued reads.

Keys are pure and identical on server and client. `lib/feedKeys.ts` supplies shared feed keys; `COOKIE_KEYS.browsing` mirrors the fingerprint. Hydration starts with the server fingerprint and adopts the device's after mount. A changed fingerprint shows a new placeholder instead of retaining differently filtered rows. An absent cookie means `DEFAULT_BROWSING_FINGERPRINT`.

### Picture tags

The featured banner reserves each badge during SSR and hydration. After mounting, display the cached or fetched translation. Show the original tag when translation is disabled, unavailable or past the label wait limit.

Keep the translation and category from the same `/dictionary/translations` batch and cache entry. A missing translation does not imply a missing category. The language preference controls labels, not classification. Keep `artist:` and `oc:` prefixes in the key.

Seed before requesting missing keys. Preserve the original acquisition time: an old direct-page answer must not replace a newer client answer or undo invalidation. Confirm cold negative seeds in the browser. An exact lookup may contradict a cached miss, but its display name must not replace a batch result with different alias rules. Network failures are not negative cache entries.

Use the [glossary policy](backend-api.md#tag-glossary-cache) returned with a cold batch. Check immediately when reusing cached answers. Visible readers share one check every 15 seconds and on focus, visibility or connectivity recovery. A confirmed save takes effect immediately in the current document. Offline, frozen and old clients may take longer. A failed policy read leaves the last known policy or defaults intact.

A new revision or local dictionary edit clears the glossary and notifies other tabs through `LS_KEYS.tagGlossaryChanged`. Drop their in-memory translations, invalidate lookup and suggestion resources, and ignore responses started before that change. Receiving tabs must not rebroadcast. Cache entries carry the invalidation stamp; a stale tab cannot publish them under a newer revision.

Keep the artist and OC sections separate. Rank the full regular list by [tag category](design/colour.md#tag-categories) before applying the visible limit, preserving source order within each category. Fetch counts only for the visible slice. Late colours can paint immediately. After the 1,500 ms layout window, order, label and count changes wait until the list is off screen.

Every image-detail tag chip opens the same glossary dialog with the full tag name, including any `artist:` or `oc:` prefix. Use `搜索此标签` in the dialog to start a search.

### Upload tags

The optional artist field accepts names with or without `artist:`. Show credits as removable names in that field only. Route artist tags from either field, suggestions and automatic tagging to the same row. An explicit namespace such as `oc:` wins over a namesake. The regular list and its count exclude credits.

Colour and rank the chips by [tag category](design/colour.md#tag-categories), preserving insertion order within a category. Use explicit namespaces, ratings and picked categories immediately. Batch the remaining tags through the shared glossary, including pasted, restored and automatic tags. Keep the original draft keys for undo.

Commit both fields before validation. Count and submit each resolved `artist:name` only once, including it in the minimum and the `tag_input` length limit. Do not wait for a lookup or let a late answer change the snapshot being confirmed.

### Home cache and filtering

If a cold page turn in `全部` fails, keep the previous rows and retry once before showing a retryable error. Do not retry automatically when offline, rate-limited, paused or no longer on that feed page.

For pages eligible for [SSR seeds](#ssr-seeds), refresh the current route without reloading the document or adding history. Accept only a matching page, sort and browsing fingerprint. If no matching seed arrives, only a manual `重试` may fall back to the browser, and only while the same failure is still visible. Other pages retry in the browser directly.

The home feed uses a 120-second process memo with an inner `no-store` fetch. [Anonymous gallery reads](../lib/derpi.server.ts) for the feed, featured image and direct picture page share a process-local backoff. Their 2.5-second request budget includes checking [gallery protection](request-lines.md#gallery-scheduler). Reuse only a shared bootstrap deadline less than five seconds old; otherwise coalesce concurrent anonymous status checks without caching the result. Never share an address-specific answer. A `500` or `501` uses the gallery protection deadline. A `429` or other 5xx pauses new upstream reads for at least 15 seconds, respecting a longer `Retry-After`. A late response cannot shorten the pause.

Do not seed random sorting, `本站讨论` or an unmirrorable browsing fingerprint. A forum deep link leaves the hidden gallery to its idle read. Seeded rows trim unused upstream fields before entering the memo and keep canonical `derpicdn.net` URLs.

Public image searches, including `developer` mode, wait for the [bounded policy and rules read](request-lines.md#line-mapping) before building their queries. `buildSearchQuery` excludes the newest hundred blocked IDs; `searchImagesByIds` skips all blocked IDs. Recheck results against the full current list, including changes during the request. The list participates in the browsing fingerprint.

`本站讨论` and later `全部` pages neither request the featured image nor reserve a placeholder. The banner and a directly opened picture are not searches. The banner still applies the device's content settings and spoiler cover. Picture comment reads (`derpiComments`) pass Derpibooru's Everything filter (`filter_id=56027`) for `image_id:<id>` so restricted pictures keep their comments under every browsing mode and cache key.

### Picture detail access

Check the current public content rules outside the anonymous detail memo. Direct links, including `/s/` destinations, must not serialize restricted pictures into HTML or RSC props. Send only the ID and required filter; a browsing cookie can withhold a picture but cannot grant access. Missing or unrecognised ratings do not establish safety.

Wait for the current token’s `sessionUser` result before admitting restricted media. Respect the selected filter, saved age for `spoilers` and active developer access for `developer`. At a maintenance expiry, stop relying on an earlier grant and revalidate the account. Local profile changes must preserve the verification time.

Recheck returned and cached records, including device exclusions, on changes to the session, settings or rules. Do not warm, display, offer actions for or log visits to withheld media. New message shares omit restricted thumbnails. This governs the PicPony viewer, not access to a third-party CDN.

History and chat cards cannot prove a rating from a stored URL. Resolve IDs through the filtered cover resource in batches of up to 50 and derive thumbnails only from matching, permitted records. Show a placeholder while unresolved or denied. New history writes omit restricted thumbnail URLs.

## Search queries

`parseSearchFilters` / `composeQuery` in `lib/searchQuery.ts` read and update the committed query. Advanced conditions are not a second snippet appended blindly to it; removing an active chip updates the same query.

When site status enables semantic search and the user's `semanticSearch` preference is on (the setting is hidden while site status disables it), Chinese text without query syntax uses `semanticQuery` and `isSemanticText`. Keep the original words in `q`; after parsing, replace the URL with the resolved `tags=` only when the parse changed the query (`!isUnchangedSemanticTags`) so reloads and shared links reuse converted results without pinning passthrough queries such as `oc:` or `artist:`. Unchanged passthrough results keep the single-row `SemanticLine` in its `unchanged` state (`无需转换，已按原文搜索`) without showing `已转换为`. `raw=1` searches the original text.

Each item in `tags` is a [Derpibooru query expression](https://trixiebooru.org/pages/search_syntax), not necessarily a tag. Pin and restore items with `splitQueryTerms`: only unescaped top-level commas outside quotes separate chips. Look up names for plain tags only. When the panel adds filters, group the resolved query so each `OR` or `||` branch satisfies those conditions. Keep the original expressions in the URL and in feedback.

Timeout/unavailable results fall back to the typed query with an explanation. Model-result feedback is offered only when the model produced the tags and uses the sign-in captcha flow. The pending/result row's geometry belongs to [Primitives](design/primitives.md#search-toolbar).

The search and settings pages share the server read of `GET /semantic-searches/settings`. Only a ready [cloud model binding](backend-api.md#model-bindings) in `qwen` mode adds the configured `semantic_cloud_timeout_ms` (up to 180,000 ms; zero when unbound). `semantic_cloud_configured` reports readiness, not whether search is enabled. Treat `semantic_search_estimate_ms` as a display estimate, not a deadline. Allow 30 seconds for recall, queuing and local fallback plus five seconds per network hop. `POST /semantic-searches` uses the shared model response budget. The browser allows 40 seconds plus the effective model timeout, or 220 seconds if settings are unavailable.

Accepted mode, binding, provider and model writes expire `SITE_STATUS_CACHE_TAG`. In the editing document, invalidate `semanticQuery` after a mode or binding change or an edit affecting the bound model. At render time and when dispatching a new or refreshed parse, merge only the saved mode and effective cloud timeout into the public state so cached navigations use both without reading private configuration or issuing another request.

Tag suggestions wait for a 240 ms typing pause. Beginning an IME composition cancels any pending lookup; only committed text schedules a new one. Forum list searches wait 350 ms, while submit and clear are immediate.

`SearchShortcuts` mounts on the search start screen and on the first explicit expansion for each committed text or image result. Folding the same result retains the draft and collection. It reads `tagGroups` only when showing account pins or editing a signed-in collection. Resolve pins against the current groups, never a stored copy of their names or tags. `shortcutSelection` follows the editable draft, not the URL. A pick appends missing top-level terms using `tagTerm`. Undo a picked group without removing prior terms or terms still required by another picked group. Neither action submits, triggers suggestions, changes the URL or writes history.

## Prefetch and scheduling

Speculation may move a read earlier; it must not add unused reads.

- Gallery cards defer detail reads to [selection](hero.md#opening). An intentional [video preview](scrolling.md#video-cards) does not prefetch the detail. History and profile image-comment links fetch the record on activation, not on hover or focus.
- Navigation and paging use `useIntentPrefetch`: hover for 200 ms, keyboard focus for 250 ms, mouse/pen press immediately, touch after 100 ms. Cancel on leave, pointer cancellation or scroll intent.
- Keep route-to-read mapping in `prefetchRoute`. On `/`, the drawer’s gallery control resumes the mounted view and page; do not prefetch the first feed page or its featured image for a local tab change.
- Forum detail data warms on press only. Hover/focus and its pager must not count views.
- Container-transform destinations may warm their complete route payload through `prefetchRoutePayload`; their server render does not read the record.
- Next Link prefetch warms code/RSC, not a client component's domain reads.
- Do not fetch page n+1 when page n settles. Pager intent may prefetch it.
- Exceptions: the home route mounts its hidden pane on idle; the image viewer reads ahead within `PAGE_READ_AHEAD` pictures of the list's end in the travel direction.
- `saveData` and the two slowest connection types disable speculation.

Each `picpony` and `derpi` lane has four slots, at most two for background work. Image detail uses the same Derpibooru lane. Abandon obsolete first reads so visible content gets the slot.

## Refresh, invalidation and private data

| Operation | Contract |
| --- | --- |
| `expire` | Keep data and start a background read |
| `invalidate` | Keep mounted subscribers; schedule reread in a microtask |
| `write` | Replace the answer and cancel stale work |
| `clearAllResources` | Abort and drop entries without fetching for the old account |

A same-tick invalidate followed by an authoritative write should send no redundant request. Failed or dropped refreshes leave the original timestamp stale.

`bindResourceRefresh` refreshes visible resources after a minute away or on network reconnection. Every new server reader uses `createServerMemo`; visible Link prefetch can invoke it before navigation. In-flight coalescing remains active even with TTL zero.

While a signed-in visitor is on settings, uploads, favourites, block groups or their own profile, the shell rechecks the session about once per minute while visible and online. A credential conflict expires that session immediately. Only a fresh session can move the view to a new credential revision; never replay a write.

Private favourites and their image sequence are memory-only and cleared on lock, expiry or session change. Presence runs every five seconds only while visible; leaving sends inactive with keepalive. Shared private answers hide on leave and are rechecked on return. Never persist passwords.

Image detail stays in `lib/detail.ts` because publication is gated by `isDetailDataPublishable`. It shares the lane scheduler and preserves errors for `peekImageDetailError`; do not fold it into ordinary resources without retaining the publication gate.

## Request ledger

`bun run net:audit` uses stubbed upstreams and Edge over CDP. `--live` checks real payloads and must not write a baseline.

- Assert browser and combined browser/server request ceilings.
- Keep a content floor: a screen must still produce its expected read.
- Assert the content request's round; `r0` means server-seeded content.
- Report timings and maximum rounds without asserting wall-clock speed.
- Wait for document load (`Page.loadEventFired` on full navigations), documents, RSC payloads and server activity as well as counted APIs. A step that never settles fails at its deadline.
- Clear server tallies per step. Use `PICPONY_SERVER_MEMO_TTL_MS=0` to disable both the process memo and any Next cache revalidation for deterministic runs; retain in-flight coalescing.
- Chrome reads remain counted but are outside the content-round chain. Maintenance and public-blacklist server reads are excluded from `srv`.
- Visitor tracking is excluded on both layers and disabled in development, automation/headless browsers and signed-in sessions.

`scripts/lib/netAuditActivity.mjs` owns the quiet-window boundary. CDP only observes browser requests, so the fixture server must also tally SSR requests.

## Settings synchronization

`lib/settingsSync.ts` owns `SYNCED_SETTINGS`. `SettingsSync` starts it after mounting; do not start it during module evaluation.

Each entry declares storage keys, cloud keys, fallback and scope. Account reads adopt cloud settings; local changes debounce for 600 ms.

- Send the whole settings object: the backend replaces rather than merges it. Preserve unmanaged cloud keys and refresh a cloud copy older than one minute.
- Persist pending changes per account in `LS_KEYS.settingsSyncPending`. Older cloud responses must not overwrite newer local edits.
- A failed write retains the local setting, reports once and offers a retry action. Retry on reconnect, tab return or the next change, backing off to five minutes.
- `device` scope survives logout and can fill a missing cloud key. `account` scope resets on logout and never takes its initial value from another account's device state.
- `tagGroupOrder` orders `/tag-groups` independently. `searchGroupIds` and `searchQuickTags` order the pinned groups and up to 50 individual search tags. The optional `searchQuickLayout.groupOffsets` records the number of tags before each pinned group. Missing offsets keep the legacy groups-first layout. Reordering a subset preserves hidden slots. Remove deleted IDs from both lists after acknowledgement.
- `searchQuickLayout` also holds panel placement and up to 12 named folders. A folder stores `tags` and optional `groupIds`, restricted to pinned IDs. Each shortcut belongs to at most one folder. Unpinning drops its reference; deleting a folder leaves its shortcuts unfiled. Signed-out shortcuts use separate device keys `LS_KEYS.guestQuickTags` and `LS_KEYS.guestQuickLayout` and are not imported on sign-in.
- `searchQuickLayout.categories` maps picked tag names to known dictionary category IDs, not theme colours. Keep only current tags and restore their IDs on undo. Keys longer than 128 UTF-8 bytes, control characters and reserved object keys would invalidate the entire settings write. Keep those tags without the optional category. For uncached plain tags, use the shared glossary batch even when Chinese labels are off. Skip ratings, known namespaces and natural-language queries.
- Wait for the current account’s first preferences snapshot before enabling shortcut edits, pins or reordering. Apply each edit against the latest local snapshot. Restore earlier values on a failed storage write before queuing any cloud fields or reporting success.
- Scheme, motion tier, speed, custom motion maps and media preferences stay device-only. `lib/mediaSizeStore.ts` mirrors `mediaAcceleration`, `mediaMethod`, `galleryImageSize`, `detailImageSize`, `slideshowImageSize` and `detailVideoSize` into cookies for SSR. `parallelMedia` needs no cookie. A [site override](request-lines.md#site-wide-acceleration-and-traffic) changes the effective route, not these stored choices.
- Palette sync uses `theme`, `themeCustomSeed`, `themeCustomAccent`, `themeBeforeLimited`, `themeSeasonalSeen`, `themeHues` and `themeFestiveEffects`. `paletteSetting` keeps `cloudKeys: ['theme']` so accounts without seasonal metadata do not send redundant palette writes on unrelated toggles. Write `null` for an automatic custom accent, and `null` to clear an existing `themeBeforeLimited`. `themeSeasonalSeen` stores compact ASCII tokens (`id=<autoStart>|<applyEpoch>|<restoreEpoch>`, `~`-delimited across multiple themes so unescaped cookies never truncate on `;`, tolerating legacy 2-part tokens). `fromCloud()` runs `resolveEffectivePalette` against the installed seasonal snapshot so automatic holiday entry, bulk apply and expiry match SSR and `prePaint` with zero spontaneous `PUT /me/preferences`. `COOKIE_KEYS.paletteBeforeLimited` and `COOKIE_KEYS.seasonalSeen` mirror the storage keys for byte-1 SSR restoration (including `sky` and `custom`). `themeFestiveEffects` defaults to `true`, uses `device` scope, and mirrors into `COOKIE_KEYS.festiveEffects` and `html[data-festive='off']` (reconciled in the pre-paint script and cross-tab `storage` listener) so seasonal decorations and snowfall stay consistent from first paint.
- Entrance mode also syncs, through `introAnimationEnabled` and `introAnimationBlocking`. Its `device` scope controls logout retention, not whether it synchronizes.
- Image detail layout (`detailLayout`: `stacked` / `split`) uses `device` scope, mirrors into `COOKIE_KEYS.detailLayout` and `html[data-detail-layout]` (reconciled in the pre-paint script and cross-tab `storage` listener) so direct `/pic/[id]` SSR and overlays render the active geometry on first paint.
- Image detail touch-gesture and narrow-screen button toggles (`detailMobilePullDismiss`, `detailMobileSwipeStep`, `detailMobileStepButtons`, all defaulting to `true`) use `device` scope under `个性化` → `图片详情页`. `detailMobileStepButtons` mirrors into `COOKIE_KEYS.detailMobileStepButtons` and `html[data-detail-mobile-step='off']` (reconciled in the pre-paint script and cross-tab `storage` listener) so `HeroStage` and the routed overlay share identical narrow-screen geometry from first paint.
- `showSidebarContentFilter` defaults to `true` and uses `device` scope. It only controls the [sidebar slider](design/layout.md#navigation-geometry); toggling it preserves `contentFilter` and does not change the browsing fingerprint.
- The `spoilers` filter requires a saved age of at least 16 on the Beijing calendar; the `developer` filter requires developer mode. Recheck on logout, account reads and profile saves.

Add a setting through one registry entry. Mirror SSR-visible values into cookies on installation and sync startup.

## Verification

Run `bun run check`. Read or prefetch changes also need `bun run net:audit`; paging changes need `bun run net:scroll`.

After a production build, run `node tests/browser/run.mjs --script=tests/browser/galleryPaging.py` to check one automatic retry per turn, manual recovery, refusals and history.

After `bun run build`, run `node tests/browser/run.mjs --detail-access` to check restricted direct visits, delayed account verification, filter changes and logout with synthetic images.

Focused tests include `tests/unit/resources.test.mjs`, `tests/unit/netAuditActivity.test.mjs`, `tests/unit/settingsSync.test.mjs`, `tests/unit/palette.test.mjs` and `tests/unit/seasonalThemes.test.mjs`.
