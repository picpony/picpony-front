# Hero image-detail engine

Current contracts for `lib/hero/`. Read [Transitions](transitions.md) for route ownership, flightless containers and previous/next behaviour.

## Opening

`useHero` keeps `@/lib/hero` and `HeroStageActive` out of initial gallery `<script>` tags and warms both immediately after the gallery's first painted frame (`afterFirstFrame`) and on card hover/focus/press intent. Once resident, arming through `armImageHeroOpen` on card pointerdown (except while scrolling) and activation execute synchronously; an ultra-early press before the engine arrives falls through cleanly to normal `<Link>` navigation.

1. `HeroController.armOpen` mounts `HeroStageActive` (synchronously once warmed) with the future session ID and `stage.phase === 'armed'`, and leases `will-change: transform` on `[data-image-detail-background-visual]` during finger-down dwell (handed off synchronously to `HeroMotion` at launch and released on disarm, TTL expiry or teardown).
2. Keep the Stage, its back copy and its scroller pre-rasterized and non-interactive (`opacity: 0.001`, `pointer-events: none`) until `data-image-hero-stage-ready` is set. Arming or entering `opening` alone must not reveal them.
3. `prepareArmedFlight` creates the plane, flyer and tracks in `holdHeroMotion`, paused at the first frame. For armed forward container opens, container keyframes are precomputed while Stage overlay and container WAAPI attachment wait until `release()`, and `[data-image-hero-stage][data-image-hero-flight] [data-image-detail-crossfade]` stays promoted with `will-change: opacity` so `TileManager` pre-rasterizes Stage tiles during finger-down dwell.
4. Activation adopts that ID, validates card/viewport geometry through `takePreparedFlight`, installs the tracks and leases, marks the Stage ready and releases motion. Immediate press or keyboard activation prefetches the `/pic/[id]` route payload off-DOM (`prefetchRoutePayload`) and starts the full-size image probe (`warmDetailFinal`). For fresh opens, `router.push` waits until `opening.flight` lands (plus up to `HERO_LANDED_ROUTE_DEFER_MAX_MS` while the reader is actively scrolling the Stage, subtracting that wait from `HERO_HANDOFF_FOLLOW_MAX_MS`), and the newly mounted route seals with `{ omitInert: true }` (`leaseHeroRouteSealedLight`: `visibility: hidden`, `pointer-events: none`, `aria-hidden="true"`, without an `inert` subtree restyle at reveal). `AppLayout` likewise defers `<nav inert>` on the home tab pill during opening flights until `galleryInert` settles.
5. Cancellation, another armed card or `HERO_ARM_TTL_MS` disposes the preparation.

Do not reread the landing box while held tracks already transform it. Flight preparation does not fetch or decode a sharper bitmap.

Mid-flight remeasurement uses `getHeroRestingDetailRect` to remove the window/counter-transform pair. Their sampled tracks can drift between keyframes; that drift is not a new layout destination. Real viewport and media-box changes still re-aim the flight.

In the split image-detail layout, the left media pane is `position: sticky` while the right info feed scrolls. `HeroStage` and routed overlays provide a non-scrolling `fixedAnchor` inside `[data-image-detail-unclip]` beside the scroller; when `isHeroTargetSticky` is true, opening flights mount and replant on `fixedAnchor`, `followHeroScroll` translates only the scrolling `[data-image-detail-reveal]` blocks, and both surfaces share `--image-detail-media-max-height` and a constant `--image-detail-body-min-height` reservation so Stage and route land on identical boxes and carry mid-flight wheel/touch streams smoothly through `FollowHeight` expansion.

The Stage subscribes only to the Hero runtime. `AppLayout` observes route commits; router suspension must not replace an in-flight Stage. Clear readiness before cancelling a departing Stage's tracks, and keep it hidden (`opacity: 0.001`, `pointer-events: none`) until React removes it. Seal a returning route before resetting its window or pull styles.

### Input

- Touch preparation runs in a microtask; browser gesture arbitration can hold timers and frames. Mouse preparation uses the existing deferred task.
- A valid armed touch opens on pointerup within the 15 px tap tolerance and a hold shorter than 450 ms; `DetailBack` uses the same touch-tap tolerance. Consume the trailing compatibility click, but never keyboard activation.
- Route activation work through `onActivate` so pointerup and click update the image sequence identically.
- During opening/landing/handoff, ignore requests for another image. Reopening the same image during a return turns the current flight forward; another image uses the existing retirement path.
- Keep click protection for each registered route, across opening, reversal and handoff. A press that starts during flight cannot activate detail content when released after landing; match its pointer within `HERO_PRESS_TAIL_MS`. A fresh settled press and keyboard activation remain available.
- Guard only the detail scroller. The floating Back control must work during every reopening turn.
- Prime pull layers (and promote the gallery background visual when idle) through `HeroPullSurface.prime` on eligible touch `pointerdown` (`scrollTop <= 0.5` and `canStart()`, after geometry reads) so fast or synthetic pulls crossing `TOUCH_AXIS_LOCK_PX` on the first move already drive promoted layers. Release immediately on tap, scroll, horizontal swipe or pre-drag cancel; once dragging starts, `HeroPullSurface.reset()` owns clearing `pull-ready`, `applyImmediate()` / `commit()` skip writes when the release pose matches `latest`, and `data-image-hero-dismiss-gesture` defers switching to `'dismissing'` until `onCommit` has run synchronously.

Opening and closing share the native input lease in `returnInput.ts`. A wheel's active flag clears after 160 ms, while its stream identity remains valid through the 320 ms quiet window. Promotion during that gap must retain the stream. DOM hit testing alone does not prove that the compositor changed scroll owners.

The lease survives Stage removal and visual handoff, without holding detail data or controls. A close immediately after handoff inherits the original receiver and its line/page units, even when that receiver is detached. A new open or navigation cancels the old lease. Confirm native takeover from a destination offset not written by the relay, and drain the final scheduled delta before ending an idle lease.

### Track construction

Scalar tracks use two keyframes plus `linear()` where supported, and the same progress samples as keyframes when `linear()` is absent (Chrome 109 and Safari 16.4). Arc and container tracks retain their samples. Flight clip and container-transform window tracks animate compositor properties only (`transform` and `opacity`), with `.image-detail-clip` kept at `0 px` corners during flight so flights avoid per-frame `border-radius` tile rasterization. Forward flights hold `.image-hero-flyer-clip` at the detail's static circular radius; return (`back`) flights start at `fromRadius` and, when the scaled landing radius differs from the card's `toRadius` by at least `1.5 px`, run one peak-velocity mid-flight `border-radius` switch at `Math.round(duration * 0.18)` to circular `toRadius / min(endSx, endSy)` when aspect mismatch is `<= 15%` (preserving Skia's zero-RenderPass shader mask) or elliptical `rx / ry` (`formatHeroClipRadius`) for strongly cropped thumbnails. `release()`, `reverse()`, `rebuild()`, `finish()`, `cancelVisual()` and `dispose()` keep the switch timer and state consistent, and `data-perf-no-corner` suppresses it. Start shared tracks with the flyer, not a frame later. The shared representation is documented in [Motion system](motion-system.md#browser-compatibility).

Read initial offsets and dimensions before inserting flight DOM and pass `HeroMotionOptions.preread`. Later rebuilds read current geometry. Sample each rectangle arc once through `sampleHeroRectArc` and reuse it across bow solving.

## Closing and pull

A close launches in the requesting task, with rect reads before the shell's microtask commit. Once `detail-idle` settles, a post-idle slice (`4` rAFs plus `requestIdleCallback({ timeout: 200 })`) first builds and caches an in-memory `PreparedClosePlan` through `prepareReturnClosePlan` (without inserting flight/shield DOM or calling `.animate()`, ordered ahead of attribute writes so it never flushes its own mutation), snapshotting settled geometry, `opacities`, cached overlay/scroller refs, solved `HeroLeg`, precomputed `ContainerKeyframeSet` (`2×48`), `FlightKeyframes` (`2×48`) and — only for complete, non-volatile `img[data-image-detail-layer="final"]` — the `visualMedia` reference and alive `FrameAsset`. The plan invalidates on scroller scroll, window or `visualViewport` resize, step swap, route/target/preview updates, `observeRoute`, pull movement or commit, non-closing history navigation (preserving the plan across same-record `guard` → `base` Back), phase exit and teardown, re-validating connectivity, record metadata and `currentHeroMotionKey()` on consume (falling back live on active pull, `dismiss`, `releaseVelocity` or invalidated state). The same idle slice then marks the routed overlay and floating Back with `data-image-hero-close-ready=""` to pre-promote `.image-detail-clip`, `.image-detail-unclip`, `[data-image-detail-crossfade]`, `[data-image-hero-role="detail"]` (isolating `sealTarget`'s `opacity: 0` from `[data-image-detail-crossfade]`'s backing store) and floating Back ahead of Esc, Back or horizontal step (released on `gallery-idle` or route unmount). On Close Frame 1 (`!galleryExposed`), `AppLayout`'s shell view holds `detail-idle` and `PicDetail` latches only opening session IDs so neither tree runs a synchronous launch re-render; container returns keep `followHeroWindowScroll`'s `ScrollTimeline` strictly lazy until the gallery scroller actually scrolls during `closing.flight`, and seed `HeroScrollContinuity` with the pre-read `{ left: plane.scrollLeft, top: plane.scrollTop }` baseline. `routes.freeze({deferInert})` installs the temporary pointer shield; `exposeGallery` runs via `afterFirstFrame` once the flyer is ready (releasing the gallery without colliding with Frame 2's `BeginMainFrame` while still flushing ahead of `pointerdown`/`keydown`), blurs focus inside the leaving route, applies `aria-hidden="true"` (plus inline `pointer-events: none` on `floatingBack`), and keeps the gallery-anchored close-shield active through the return flight rather than toggling inherited `pointer-events: none` on `route.overlay` on Close Frame 2. A bounded fallback timer (`Math.max(360, legDuration + 60)` ms) still falls back to direct `pointer-events: none` leases on `route.overlay` and its concrete pointer-taking descendants if a close is paused or outlives its flight. `closing.flight` marks only `.os-slot-page` (not `#app-main`) with `data-image-hero-closing="true"` so lifting `data-scroll-hidden` does not animate the gallery scrollbar's opacity mid-flight, and suppresses `[data-image-detail-zoom]`, `[data-image-detail-step-arrow]` and `.os-detail-slot > .os-scrollbar` directly via `leaseHeroClosingFlightChrome` on the closing overlay and any remounted closing mirror (canonicalizing `transition` on restore), while `[data-image-detail-overlay][data-image-hero-opening]` covers opening flights. While closing from the top of the detail (`scrollTop <= 0.5`), `PicDetail` prunes the lower detail body (`<DetailActionsBar>`, `<DetailBodyTail>`, tag placeholder) and floating step arrows via `startTransition` at `140 ms` (past `HERO_RETURN_FADE`'s `opacity: 0` finish, hiding `[data-image-detail-crossfade]` via `visibility: hidden` so the prune skips invisible mid-flight tile rasterization while keeping `<DetailHeader>` and `route.target` boxes unshifted and restoring immediately on reversal) so `ensureBackground`'s synchronous unmount stays lightweight, and `waitForRouterCommit` yields through a paint frame plus post-paint macrotask (`waitForPaint`) so the unmount paints separately from `teardownSession` and `gallery-idle`.

- Replay a tap caught by the closing shield once the gallery accepts input.
- Place the closing shield inside `.image-hero-gallery-anchor` in the gallery scroller's premeasured scroll space (falling back to `#app-main` only if absent), outside its covered content, so inserting and removing the shield avoids gallery layout. Keep it absolute and allow native vertical panning; a fixed shield can latch a gesture to the non-scrolling document even when it is a DOM child of the gallery. Removing the shield must leave the gesture's native scroll owner intact.
- Freeze the departing detail before it can reclaim gallery focus. `useOverlayLayer` defers detail-overlay close focus restoration past `gallery-idle` plus two settle frames into an idle slice, flushing synchronously on early `Tab`/`Enter`/`Space` and standing down if a new Hero flight or detail overlay takes over. `AppLayout` skips its route-change focus-landing rAF when opening an intercepted detail overlay or returning from one to its own `backgroundPathname`.
- Same-record, same-URL `guard ↔ base` `popstate` traversals stop event propagation ahead of Next.js's `onPopState` (mirroring `lib/historyLayers.ts`) so `close-back` and in-place step `retarget` never run a redundant `ACTION_RESTORE` on Frame 1; gallery collapses (`base`/`guard` → `background`) must propagate `popstate` normally so `RouteScrollMemory` records `traversedKey` and preserves gallery `scrollTop`.
- Input availability and off-screen content coverage are separate. Only `coverGallery` / `uncoverGallery` own `data-gallery-covered`.
- Both `coverGallery` and `uncoverGallery` defer mutating `data-gallery-covered` by `SETTLE_DEFER_FRAMES` (4 rAFs past `detail-idle` / `gallery-idle`, with a 100 ms fallback ceiling on `coverGallery`) before applying coverage or uncovering slots in idle batches, keeping `content-visibility: auto` transitions off settle frames.
- Preserve newly chosen gallery focus and fresh wheel/touch streams; a continuing stream must not indefinitely block handoff.
- Keep the [input lease](#input) for a stream that began on the leaving route or Stage. Do not hold visual or history completion for it.
- Baseline each relay write after browser clamping. Fresh pointer/touch input and Ctrl-wheel release the old lease. Detached touch targets still report moves and endings to the shared input monitor.
- Cancelling movement does not end a held touch. The shared input monitor keeps the original target's state listener until its real end/cancel, window reset or existing touch-safety timeout. The ending retains any other active touches and leaves no listener or pending relay frame behind.
- Quiet, expiry and abort are distinct outcomes. A still-owned transfer can finish on budget expiry.

Pull uses the existing `DRAG_RESISTANCE_PX` rubber band and subtracts axis-lock slop at claim time; both opening and settled pull-to-dismiss bindings are gated by `detailMobilePullDismiss`. Horizontal picture stepping uses the same slop rule and is gated by `detailMobileSwipeStep`.

`HeroVelocityTracker` uses a 100 ms horizon, a 40 ms stop rule and a least-squares quadratic fit. A pointerup at the same position updates stopping, not velocity. A release reversing by at least 0.25 px/ms cancels dismissal/stepping regardless of distance.

Dismissal uses release velocity projected toward the card; away from it, launch from rest. Pulling fades `[data-image-detail-reveal]` chrome over `SURFACE_FADE_DISTANCE_PX` while smoothly fading `[data-image-detail-surface]` (`surfaceOpacity`, compositor-promoted on `[data-image-hero-pull-ready]` and `[data-image-hero-pulling]`) over `BACKGROUND_REVEAL_DISTANCE_PX` in lockstep with the gallery reveal; cancelling the drag settles both back to `1` on the spring. On commit, `buildDismissAnimations` hands off the live surface and content opacities smoothly to `0` over the return leg while the window holds full host bounds and content stays at its dragged pose. Reopening during dismissal holds full-screen host bounds (never synthesizing a mid-screen clip), aims at the resting media slot, removes the pull translation and fades the captured surface and reveal opacities back to `1`.

## Window, content and interruption

The window reveals a stationary page. Its content counter-transform is the exact inverse of the window transform.

- Header and body can cross-fade but do not travel within the window.
- The floating back control stays outside the window and fades in place.
- On return, a transparent image carries `--md-sys-color-surface` behind its alpha.
- Container flights keep `[data-image-detail-surface]` opaque inside the shrinking or growing window; container-return content uses `HERO_RETURN_FADE` while the window exposes the gallery. Pull dismissal instead holds full host bounds and fades `[data-image-detail-surface]` smoothly through drag and commit.
- While returning, the window follows the gallery's native scroll with the flyer. Its content receives the inverse scroll translation and stays stationary. Reversals, remounted route mirrors and viewport rebuilds preserve that position; all scroll tracks leave with their motion owner.
- A superseded flyer fades immediately on FastEffects. Keep its card lease until its lifecycle releases it.

Interruptions use the rendered WAAPI clock and pose. An unresolved first frame has zero elapsed travel; setup time must not advance it. Rebuild the flyer and container together on viewport changes, toward a freshly measured untransformed host. Keep the remaining clock unless a pull owns it; real host/card destinations survive a rebase.

The gallery recedes to `HERO_BACKGROUND_SINK_SCALE` over the full flight spring. Do not compress its motion into an early progress window or apply another acceleration curve. Maintain its viewport-centred pivot while it is below one. Coalesce pointer samples once; the surface must not queue a second frame.

A gallery card's ancestors must finish with no residual transform. Inverse projection supports the Hero background scale and a detail's pull translation. Avoid backdrop blur on moving gallery content.

### Repeated interruption of one image

- Keep one flyer, canvas lease, session ID and history record through repeated open/Back turns. A new turn gets a new async owner; older continuations must not finish, navigate or release its pixels.
- Back always requests the gallery. Repeated Back during a return is consumed; Back during a reopening turn reverses it immediately. Never queue a page-level Back for a later settled state.
- Restore the history guard alongside a reopening close. Installing an already-current guard is idempotent. Queued collapses and guard restores must check that their turn still owns the intent before navigating or writing.
- `HeroHistoryRecord` captures the immutable gallery `backgroundKey` and `provisionalKey` at claim time. Where `window.navigation.traverseTo` is available, `ensureBackground`, `recoverSkippedBackground`, `collapseOrphanMarker` and `collapseToProvisional` target the exact entry key rather than relative `history.go` offsets so concurrent Back gestures cannot overshoot past the gallery; without the Navigation API, `lib/historyLayers.ts` preserves `__picponyImageHero` across same-URL router `replaceState` calls, `isHistoryLayersIdle` gates provisional claims, and `overshotBackground` / `goAndConfirmAt` detect and recover overshoot (including same-URL predecessors). Parallel close-to-open and retarget launches run `collapseToProvisional` in parallel with `opening.flight` (reusing the provisional entry in place without exposing the gallery) while `resumeOpening` and already-settled launches claim synchronously inside the tap handler.
- A native traversal can unmount the detail route. Keep its resting media box, attach a remounted route to the running motion, and wait for paintable media before releasing the flyer.

## Data and handoff

`completeDetailRow` / `primeImageDetailFromRow` provide provisional first paint. The confirmed open revalidates the record.

`lib/detail.ts` keeps its two-minute TTL and 30-minute stale window so reopening does not replace usable data with skeletons. Comments prefetch after body publication and display immediately when cached.

The Stage, loading view and routed detail share `DetailActions` and the regular tag section frame. Show the controls and the `标签` heading from the first paint: Stage uses a static non-shimmer placeholder (`StageTagPlaceholder`), while initial routed landing (`opening.landed`) and in-place step frames render `<DetailTagSkeleton />` (its shimmer pauses automatically during `[data-image-hero-flight]` and resumes on `detail-idle`). Stage and loading copies are inert and have no tooltips. For Hero-seeded overlay opens (`presentation === 'overlay'` with `heroSeed`), `PicDetail` renders a passive, zero-hook `<DetailActions passive>` copy (and defers empty `<ImageTranslationStatus />`) until one `rAF` after `detail-idle`, then mounts interactive controls via `startTransition` independently of record arrival (without resetting on in-place step); direct `/pic/[id]` pages and non-Hero overlays mount live controls immediately. Keep routed controls mounted once hydrated as values arrive, including after a metadata failure.

Tag values and rich content wait for `isDetailBodyPublishable` and `!isImageHeroStepAnimating()`, publishing in a post-`detail-idle` idle slice on initial opens and after `playStepEnter` settles on in-place steps. During an in-place step's outgoing fade (`75%` of `fastEffects`, once opacity is under `0.01`), `useDetailStep` notifies `onPrepareSwap` so `PicDetail` prunes `<DetailBodyTail>` concurrently ahead of the swap (restored if a step cancels or reverts). When `playStepExit` finishes, `useDetailStep` leaves `fill: 'forwards'` holding `opacity: 0`, schedules the swap outside WAAPI's `serviceScriptedAnimations` microtask via a post-frame `MessageChannel` macrotask (`schedulePostFrameTask`), renders the incoming picture concurrently via `startTransition` (retaining synchronous `flushSync` for instant close flushes, `motionTier === 'off'` cuts and mid-exit swipe takeovers), settles scroll/focus/engine state in `useLayoutEffect` at `holdStepEnterStart`, and launches `playStepEnter` on the frame after the swap's `UpdateLifecycle` completes. Artists, OCs, description and sources arrive with their headings only when data exists; do not reserve empty placeholders for these optional sections. On overlay publication, `<DetailBodyTail>` bootstraps `<TagList pending />` for one frame before flipping `tagsPublishedId` via `startTransition` so all three tag sections expand in place, then publishes `bodyTailId` two frames later for optional description/sources and comments (which can prerender inside hidden React `Activity`). Cached direct-page content needs no publication delay.

`FollowHeight` follows optional sections and tag-row height changes on the layout spring in the `list` category, ignoring sub-`1 px` rounding noise across initial overlay tag/info publication, late metadata, `显示更多` and `展开简介`. Empty section wrappers have zero height and no gap; section spacing belongs inside the expanding content. One-row chip placeholders include the coarse-pointer margins; vote placeholders use the real row's type-role line height. Filling values must not move the media or actions. Tag visibility observers and settling timers wait until values are publishable. Arriving tag blocks (`[data-image-detail-tag-arrival]`), optional description/sources and late comment blocks fade in via `playDetailArrival` on `defaultEffects` at their final position (skipped on direct-page initial paint and while stepping).

When a preview fails, switch the media's DOM layer flag before publishing a decoded final as paintable. The parent React state may commit later; that must not expose a transparent target at handoff.

Keep published body content normally painted, without containment or skipped-content rules that can reveal blank space on the first scroll.

`scheduleDetailCodeWarm` warms, in separate idle slices, the detail module, the first card's route payload, deferred detail code and needed font glyphs. Code warmup must not introduce a backend record read or view count.

### Settled states and recovery

- `detail-idle` with no active session reveals the route for `runtime.imageId`, releases its freeze and seals other surfaces through `settleDetailSurface`.
- `recovering` without a session schedules recovery once history is quiet, then drains a queued tap.
- An opening scroll stream may retain the Stage within the existing handoff/quiet bounds.
- A terminal route without media sets `resolvedWithoutMedia`; missing targets must not hold an error screen behind a timeout.
- A failed reopening releases its motion and scroll owner before collapsing history. Seal the route before cancelling its window; a late fallback must not reset a newer flight.
- Back copies use `passive` and visibility-based handoff. They never add a second focusable control or restart opacity at landing.
- Chrome drawn only by the routed detail, such as zoom and step controls, stays hidden during flight unless the Stage has a matching copy.

Viewer stepping, orphan ladders and close-to-sequence focus belong to [Transitions](transitions.md#previous-and-next-picture).

## Rendering constraints

- Do not toggle inherited properties over the whole gallery during a flight. Keep the app scroller's inherited scrollbar values pinned at its child boundary.
- Hero-state and global CSS selectors identify concrete classes/attributes; forbid universal descendants and universal general-sibling (`~ *`) rules in `app/globals.css` that trigger whole-document invalidation on DOM removal.
- Scope overlay containment to `[data-image-detail-overlay]` (`container: image-detail-chrome / size; contain: layout style;`, overlay shells only, leaving inner `.image-detail-body` uncontained) and give `.image-hero-gallery-anchor` `contain: style` only (never `layout`, `paint` or `size`).
- Promote `[data-image-detail-background-visual]` (`will-change: transform`) while armed, primed for pull, in flight, or settled at `detail-idle` (clearing `transform` immediately at `detail-idle` while retaining `transformOrigin` when `keepWillChange: true`, and realigning drifted idle pivots while untransformed via `syncIdleHeroBackgroundOrigin` inside `prepareReturnClosePlan`), then clear both `transform` and `transformOrigin` on `gallery-idle` while deferring `will-change` release by 4 rAFs plus an idle slice (or immediately on teardown) so settle frames stay free of stacking-context subtree restyles and idle galleries keep no lingering layer.
- Suppress Next.js's default `ViewportBoundary` `<meta name="viewport">` (`viewport = { width: undefined, initialScale: undefined }`) and render static root `<head>` tags (`viewport`, `application-name`, icons, Apple web-app tags) once in `app/layout.tsx` so client navigations never trigger whole-document stylesheet updates.
- Defer description measurements until after commit and idle.
- Pass a known `initialScrollTop` when binding pull during adoption; avoid a fresh layout read in the reveal frame.
- Measure both scrollers' offsets and ranges before adoption. Align the hidden route before installing mirror tracks, skip unchanged scroll writes, and pass the measured baseline to scroll continuity and following. Scroll setters can force layout after style changes too.
- ResizeObserver may measure after layout; window invalidation follows the scheduler's read phase.
- Drawer cleanup restores panel styles only when its gesture actually touched the panel.

## Sharpness

Hero flyers must stay on `<canvas>` (a single un-tiled compositor `TextureLayer`) rather than a `<div><img></div>` wrapper, which Chromium rasterizes as a tiled `PictureLayer` at high mobile DPR and triggers mid-flight `SharedImage` tile bursts and GPU `WaitSyncToken` stalls.

Capture decoded pixels through `getMediaPixelSize`, not density-corrected `naturalWidth`. Start from the card bitmap and repaint the canvas during flight directly from the decoded off-DOM `warmDetailFinal` probe (`watchDetailFinalProbe`) or the routed final `<img>` fallback. `repaintHeroFrame` retains earlier non-volatile cache keys (such as the card thumbnail URL) aliased alongside the upgraded final image's key in `heroFrameCache` — deduplicated in LRU accounting and exposed via live `FrameAsset` getters, with all aliases dropped via `deleteHeroFrameAsset` on context loss or volatile upgrade — within `HERO_FRAME_CACHE_LIMIT` (`6`) and `HERO_FRAME_CACHE_MAX_PIXELS` (`1152² × 6`, `7,962,624` px) so both Close Frame 1 and repeat opens reuse warm GPU textures. `warmImageHeroFrame` warms non-volatile gallery canvases ahead of taps, and `settleDetailSurface` / `completeOpeningHandoff` schedule `warmHeroDetailFinalFrame` (4 rAFs plus `requestIdleCallback({ timeout: 200 })`) after opening handoff and in-place steps so Close Frame 1 hits warm cache without synchronous GPU upload.

Do not warm a sharper opening source; neighbour warming is for steps. Production and development use different image delivery. Detailed rules and probes are in [Scrolling / Flight sharpness](scrolling.md#flight-sharpness).

## Verification

Run `bun run check`, `bun run test:hero` and `bun run test:overlays` after engine or detail changes. `bun run hero:path` verifies path and container geometry, including stationary content composition.

Hero browser fixtures block Service Workers before interception, so cached navigation cannot bypass their network answers. Use `bun run test:hero --profile=mobile` (or `desktop`, `wide`) to rerun one viewport profile; `--case=` further selects a scenario.

Useful scenarios:

- Native wheel/touch at return boundaries and delayed-data close.
- `shield-wheel` and `shield-touch` hold the first-frame shield long enough for the first native input to hit it, then continue the same gesture after removal. `shield-tap` verifies one replay and cleanup through reopening. A continuous wheel test uses a single CDP scroll gesture so a fresh stream cannot hide a bad initial latch.
- `continued-wheel`, `continued-opening-wheel` and `continued-touch` start one native stream before requesting Back, then assert movement after both animation completion and removal of the original scroller. `continued-wheel-reopen` verifies that a new Hero stops the old gallery relay.
- `opening-native-wheel` keeps one browser-generated wheel stream moving through opening handoff, checking full travel without a rebound and a fresh reopen at zero. `opening-native-wheel-close` also closes after handoff while the same stream continues, checking movement after both original surfaces leave.
- Rapid reopen/reversal, pull-follow, pull-retreat, pull-frame and pull-loading.
- `detail-content`, `detail-content-reduced` and `detail-content-off` hold the record through handoff, verify fixed controls and the regular tag heading, then fill optional sections and multiple tag rows. Assert retained nodes, stationary media/actions and the correct layout interpolation for each tier. `detail-content-empty` verifies that absent optional sections never appear.
- `landing-content-resize` repeatedly changes content below the media during flight. The final flyer must still match the resting media box within half a pixel.
- `repeat-open` covers prepared and unprepared launches of the same card; `return-surface` samples surface opacity, stationary content and header geometry through the return. `pull-reopen` verifies the resting landing slot after reversing a dismissal.
- `return-scroll-surface`, `return-scroll-fallback` and `return-scroll-reopen` keep a return unfinished while scrolling. The window and flyer must move together, content must stay stationary, and reopening must preserve the scrolled pose with or without `ScrollTimeline`.
- The `same-image-*` cases alternate eight or nine directions before either leg settles, using the Back button, Escape and browser Back from both opening and closing. Fast variants run sixteen turns near the first presented frame. Cover both final directions; assert one flyer and history token, then the exact original gallery history entry.
- The mobile `opening-back-*` cases (`opening-back-flight`, `opening-double-back-reversing`, `opening-back-routed-and-handoff`, `opening-back-parallel-collapse` and `opening-back-resume-and-retarget`) navigate `/` → `/user/1` via `<Link>` so `/user/1` sits at `index >= 1` above a `sameDocument` `/` entry, asserting Back during flight, reversing, post-`router.push`, `opening.handoff`, concurrent `ensureBackground`, parallel close-to-open collapse, resume and retarget always lands on the exact original gallery entry with zero leftover markers.
- `same-image-press-tail` holds a mouse or touch press through a reopening handoff. Assert that it cannot open a lightbox or cover the app bar, that a fresh click can, and that closing returns to the original gallery entry.
- Missing media, terminal errors, failed preview and late final decode.
- Keyboard focus, scrollbar continuity and transparency.
- Stepping by button, key and swipe, including pending pages and video controls.
- `bun run test:hero-stress` for burst recovery, `bun run test:hero-visuals` for motion contact sheets, and `bun run test:hero-matrix` for the acceptance matrix (`tests/browser/heroMatrix.py`).
- `bun run perf:hero-cost`, `bun run perf:hero-open` and `bun run perf:hero-scroll` for targeted Hero main-thread, opening-scroll and compositor-scroll probes.

For a custom probe in PowerShell (or pass `--script=<path>` to `bun run test:browser`):

```powershell
$env:HERO_SCRIPT = 'scripts/probes/probeHeroCost.py'
bun run test:browser --mobile --pull
$env:HERO_SCRIPT = $null
```

All Python hero suites and probes share `tests/browser/lib/runtime.py`: `PICPONY_ENGINE` selects the Playwright engine (`chromium` default, `firefox` or `webkit`), `PICPONY_BROWSER` sets an explicit executable, `HERO_BROWSER_CHANNEL=chromium` selects bundled Chromium (default `msedge`), and `PYTHON` overrides the interpreter.

Use input timestamps and renderer draw/presented-frame evidence. Main-thread rAF gaps alone do not measure compositor smoothness; see [Performance](performance.md#measurement-rules).

## Device diagnostics

Open `/perf` from the diagnostics section in Settings. The runner loads on demand, exercises the gallery with synthetic input and returns a Markdown/JSON report.

- Default gallery: `/`; `/perf?gallery=/user/1` selects another same-origin path.
- Scenarios cover idle baseline, scroll, open, step and closing by Escape, pull and Back.
- Thresholds and arithmetic live in `lib/perf/stats.ts`.
- Reports use main-thread frames and omit the OS touch pipeline; they do not prove real-tap latency or compositor frame rate.
- A valid flightless settle is reported as such, not as a failure.
- Missing latency does not discard completed frame data; a timeout still fails.
- Keep the latest report in memory as well as `LS_KEYS.perfReport`, so denied storage cannot lose it.

## Known limitations

A rapid open A → Back → open A → open B can retain an extra detail entry, requiring another Back. Keep this case in recovery checks.

First Stage layout and bitmap capture remain press-time costs. Confirm their impact on a real device before assigning a frame-rate cause.
