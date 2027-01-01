# Hero image-detail engine

Current contracts for `lib/hero/`. Read [Transitions](transitions.md) for route ownership, flightless containers and previous/next behaviour.

## Opening

`useHero` keeps `@/lib/hero` and `HeroStageActive` out of initial gallery `<script>` tags and warms their shared code after the gallery’s first painted frame (`afterFirstFrame`). Hover and focus do not read a card’s detail route, data or final media. A mouse press may start route and data reads; touch waits for a confirmed tap. Only a confirmed opening flight may start the reusable detail image. The Stage can still prepare a local frame on press. An ultra-early activation before the engine arrives falls through to normal `<Link>` navigation.

1. `HeroController.armOpen` mounts `HeroStageActive` with the future session ID and `stage.phase === 'armed'`, and primes the background transform layer until launch, disarm, expiry or teardown.
2. Keep the Stage, its back copy and its scroller pre-rasterized and non-interactive (`opacity: 0.001`, `pointer-events: none`) until `data-image-hero-stage-ready` is set. Arming or entering `opening` alone must not reveal them.
3. `prepareArmedFlight` builds the plane, flyer and tracks in `holdHeroMotion`. Armed opens precompute container keyframes, defer overlay/container WAAPI attachment until `release()` and keep `[data-image-detail-crossfade]` opacity-promoted.
4. Activation adopts that ID, validates geometry through `takePreparedFlight`, marks the Stage ready and releases motion. Concurrent flights share an in-flight request via `watchDetailFinalProbe`. No-store relays, originals, animations and constrained connections wait for the mounted image. Fresh opens defer `router.push` until landing (bounded by `HERO_LANDED_ROUTE_DEFER_MAX_MS` within `HERO_HANDOFF_FOLLOW_MAX_MS`), seal the route without `inert` until reveal and defer home-tab `<nav inert>` until `galleryInert` settles.
5. Cancellation, another armed card or `HERO_ARM_TTL_MS` disposes the preparation.

Do not reread the landing box while held tracks already transform it. Flight preparation does not fetch or decode a sharper bitmap.

Mid-flight remeasurement uses `getHeroRestingDetailRect` to remove the window/counter-transform pair. Their sampled tracks can drift between keyframes; that drift is not a new layout destination. Real viewport and media-box changes still re-aim the flight.

In the [split layout](design/layout.md#image-detail), the media pane and overlay header stay pinned. Determine step clearance from the armed snapshot source, not the previous live sequence: `featured:` has no arrows, while a gallery card or a historical step keeps the reservation. When `isHeroTargetSticky` is true, opening flights mount and replant on the non-scrolling `fixedAnchor` inside `[data-image-detail-unclip]`. During adoption, `followHeroScroll` translates only `[data-image-detail-reveal="body"]`. Stage and route share the media width calculation, `--image-detail-media-max-height` and a constant `--image-detail-body-min-height` reservation so wheel and touch input can continue through `FollowHeight` expansion.

Keep scroll anchoring disabled on the split overlay scroller. Expanding tags and comments under the sticky header can otherwise cause a corrective scroll that interrupts the wheel stream inherited from the Stage.

The Stage subscribes only to the Hero runtime. `AppLayout` observes route commits; router suspension must not replace an in-flight Stage. Clear readiness before cancelling a departing Stage's tracks, and keep it hidden (`opacity: 0.001`, `pointer-events: none`) until React removes it. Seal a returning route before resetting its window or pull styles.

### Input

- Touch preparation runs in a microtask; browser gesture arbitration can hold timers and frames. Mouse preparation uses the existing deferred task.
- A valid armed touch opens on pointerup within the 15 px tap tolerance and a hold shorter than 450 ms; `DetailBack` uses the same touch-tap tolerance. Consume the trailing compatibility click, but never keyboard activation.
- Route activation work through `onActivate` so pointerup and click update the image sequence identically.
- During opening/landing/handoff, ignore requests for another image. Reopening the same image during a return turns the current flight forward; another image uses the existing retirement path.
- Keep click protection for each registered route, across opening, reversal and handoff. A press that starts during flight cannot activate detail content when released after landing; match its pointer within `HERO_PRESS_TAIL_MS`. A fresh settled press and keyboard activation remain available.
- Guard only the detail scroller. The floating Back control must work during every reopening turn.
- With directional `touch-action: pan-down`, prime pull layers via `HeroPullSurface.prime` on eligible touch `pointerdown` after geometry reads. Release on non-drag exits, or via `HeroPullSurface.reset()` once dragging starts.
- Without directional pan, keep scroll ancestors stable until a downward pull reaches `TOUCH_AXIS_LOCK_PX` at the top. Do not cancel small movements or promote pull layers on contact: [WebKit can lose a native pan when an ancestor becomes composited](https://bugs.webkit.org/show_bug.cgi?id=334054).
- Switch `data-image-hero-dismiss-gesture` to `'dismissing'` only after `onCommit` runs.

Opening and closing share the native input lease in `returnInput.ts`. A wheel's active flag clears after 160 ms, while its stream identity remains valid through the 320 ms quiet window. Promotion during that gap must retain the stream. DOM hit testing alone does not prove that the compositor changed scroll owners.

The lease survives Stage removal and visual handoff, without holding detail data or controls. A close immediately after handoff inherits the original receiver and its line/page units, even when that receiver is detached. A new open or navigation cancels the old lease. Confirm native takeover from a destination offset not written by the relay, and drain the final scheduled delta before ending an idle lease.

### Track construction

Scalar tracks use two keyframes plus `linear()` where supported, falling back to sampled keyframes on Chrome 109 and Safari 16.4; arc and container tracks keep their samples. Flight clip and window tracks animate `transform` and `opacity` only, keeping `.image-detail-clip` square during flight: forward flights hold `.image-hero-flyer-clip` at the detail's circular radius, while return flights run at most one mid-flight switch toward the card's scaled radius (circular when aspects match, elliptical via `formatHeroClipRadius` for cropped cards), cleared on interruption or teardown. Start shared tracks with the flyer; see [Motion system](motion-system.md#browser-compatibility).

The canvas scales around the thumbnail’s crop anchor. Tall still cards mark `data-image-hero-crop="top"` to match `object-top`; other cards and the featured banner stay centred. Use the same scale for sampled tracks and directly applied poses so the pixels and the clip land together.

Read initial offsets and dimensions before inserting flight DOM and pass `HeroMotionOptions.preread`. Later rebuilds read current geometry. Sample each rectangle arc once through `sampleHeroRectArc` and reuse it across bow solving.

## Closing and pull

A close launches in the requesting task, reading geometry before the shell's microtask commit. `routes.freeze({deferInert})` installs the pointer shield; `exposeGallery` flushes via `afterFirstFrame` (ahead of early input), blurs focus, sets `aria-hidden="true"` and keeps the shield active through the return flight, with a bounded direct `pointer-events: none` fallback.

- After `detail-idle` settles, an idle slice caches an in-memory `PreparedClosePlan` (`prepareReturnClosePlan`) without touching flight DOM, then sets `data-image-hero-close-ready` on the overlay and floating Back to pre-promote closing layers (released on `gallery-idle` or unmount). Scroll, resize, step swap, route/media changes, pull activity, non-closing navigation (preserving same-record `guard` → `base`) or motion changes invalidate the plan and fall back live.
- On Close Frame 1, `AppLayout` holds `detail-idle` until gallery exposure, `PicDetail` latches opening session IDs only, and `followHeroWindowScroll` attaches `ScrollTimeline` lazily on the first gallery scroll.
- `leaseHeroClosingFlightChrome` hides route-only chrome (`[data-image-detail-zoom]`, `[data-image-detail-step-arrow]` and the detail scrollbar) during closing flights; see [Scrolling](scrolling.md#scroll-containers) for gallery scrollbars.
- On container returns from the top of detail, `PicDetail` prunes the lower body and step arrows via `startTransition` once return fades finish (hiding `[data-image-detail-crossfade]`, restored on reversal, skipped for pull-to-dismiss). Teardown yields a paint frame before `gallery-idle` so unmount and teardown stay on separate frames.
- Replay a tap caught by the closing shield once the gallery accepts input.
- Place the closing shield inside `.image-hero-gallery-anchor` in the gallery scroller's premeasured scroll space, outside its covered content, so inserting and removing the shield avoids gallery layout. Keep it absolute and allow native vertical panning; a fixed shield can latch a gesture to the non-scrolling document even when it is a DOM child of the gallery. Removing the shield must leave the gesture's native scroll owner intact.
- Freeze the departing detail before it reclaims focus. `useOverlayLayer` defers close focus restoration until idle after `gallery-idle` (flushing on early keyboard input, standing down for new Hero/detail), and `AppLayout` skips route focus landing on intercepted detail transitions.
- Same-record, same-URL `guard ↔ base` `popstate` traversals stop propagation ahead of Next.js's `onPopState` so `close-back` and step `retarget` never trigger a redundant restore; gallery collapses (`base`/`guard` → `background`) propagate `popstate` so `RouteScrollMemory` preserves gallery scroll.
- Input availability and off-screen content coverage are separate. Only `coverGallery` / `uncoverGallery` own `data-gallery-covered`.
- Defer `data-gallery-covered` updates in `coverGallery` / `uncoverGallery` past `SETTLE_DEFER_FRAMES` in idle batches so `content-visibility: auto` stays off settle frames.
- Preserve newly chosen gallery focus and fresh wheel/touch streams; a continuing stream must not indefinitely block handoff.
- Keep the [input lease](#input) for a stream that began on the leaving route or Stage. Do not hold visual or history completion for it.
- Baseline each relay write after browser clamping. Fresh pointer/touch input and Ctrl-wheel release the old lease. Detached touch targets still report moves and endings to the shared input monitor.
- Cancelling movement does not end a held touch. The shared input monitor keeps the original target's state listener until its real end/cancel, window reset or existing touch-safety timeout. The ending retains any other active touches and leaves no listener or pending relay frame behind.
- Quiet, expiry and abort are distinct outcomes. A still-owned transfer can finish on budget expiry.

Pull uses the existing `DRAG_RESISTANCE_PX` rubber band and subtracts axis-lock slop at claim time; both opening and settled pull-to-dismiss bindings are gated by `detailMobilePullDismiss`. Horizontal picture stepping uses the same slop rule and is gated by `detailMobileSwipeStep`.

`HeroVelocityTracker` uses a 100 ms horizon, a 40 ms stop rule and a least-squares quadratic fit. A pointerup at the same position updates stopping, not velocity. A release reversing by at least 0.25 px/ms cancels dismissal/stepping regardless of distance.

Dismissal projects release velocity toward the card (launching from rest otherwise). Pulling fades `[data-image-detail-reveal]` over `SURFACE_FADE_DISTANCE_PX` and `[data-image-detail-surface]` over `BACKGROUND_REVEAL_DISTANCE_PX` with the gallery reveal, springing back to `1` on cancel. Commit fades both to `0` at the dragged pose under full host bounds; reopening fades them back to `1` toward the resting media slot.

## Window, content and interruption

The window reveals a stationary page. Its content counter-transform is the exact inverse of the window transform.

- Header and body can cross-fade but do not travel within the window.
- The floating back control stays outside the window and fades in place.
- On return, a transparent image carries `--md-sys-color-surface` behind its alpha.
- Container flights keep `[data-image-detail-surface]` opaque inside the shrinking or growing window; container-return content uses `HERO_RETURN_FADE` while the window exposes the gallery. Pull dismissal instead holds full host bounds and fades `[data-image-detail-surface]` smoothly through drag and commit.
- While returning, the window follows the gallery's native scroll with the flyer. Its content receives the inverse scroll translation and stays stationary. Reversals, remounted route mirrors and viewport rebuilds preserve that position; all scroll tracks leave with their motion owner.
- A superseded flyer fades immediately on `fastEffects`. Keep its card lease until its lifecycle releases it.

Interruptions use the rendered WAAPI clock and pose. An unresolved first frame has zero elapsed travel; setup time must not advance it. Rebuild the flyer and container together on viewport changes, toward a freshly measured untransformed host. Keep the remaining clock unless a pull owns it; real host/card destinations survive a rebase.

The gallery recedes to `HERO_BACKGROUND_SINK_SCALE` over the full flight spring. Do not compress its motion into an early progress window or apply another acceleration curve. Maintain its viewport-centred pivot while it is below one. Coalesce pointer samples once; the surface must not queue a second frame.

A gallery card's ancestors must finish with no residual transform. Inverse projection supports the Hero background scale and a detail's pull translation. Avoid backdrop blur on moving gallery content.

### Repeated interruption of one image

- Keep one flyer, canvas lease, session ID and history record through repeated open/Back turns. A new turn gets a new async owner; older continuations must not finish, navigate or release its pixels.
- Back always requests the gallery. Repeated Back during a return is consumed; Back during a reopening turn reverses it immediately. Never queue a page-level Back for a later settled state.
- Restore the history guard alongside a reopening close. Installing an already-current guard is idempotent. Queued collapses and guard restores must check that their turn still owns the intent before navigating or writing.
- `HeroHistoryRecord` captures immutable `backgroundKey` and `provisionalKey` at claim time. Prefer `window.navigation.traverseTo` exact-key traversal over relative `history.go` to prevent Back overshoot, falling back to `lib/historyLayers.ts` marker preservation, claim gating and overshoot recovery.
- Parallel close-to-open and retarget launches reuse the provisional entry via `collapseToProvisional` alongside `opening.flight`; resumed and settled launches claim synchronously on tap.
- A native traversal can unmount the detail route. Keep its resting media box, attach a remounted route to the running motion, and wait for paintable media before releasing the flyer.

## Data and handoff

`completeDetailRow` / `primeImageDetailFromRow` provide provisional first paint. The confirmed open revalidates the record.

`lib/detail.ts` keeps its two-minute TTL and 30-minute stale window so reopening does not replace usable data with skeletons. Comments prefetch after body publication and display immediately when cached.

The Stage, loading view and routed detail share `DetailActions` and the regular tag frame from first paint: Stage uses a static placeholder, while routed landing and step frames render `<DetailTagSkeleton />` (pausing shimmer during `[data-image-hero-flight]`). Stage and loading copies are inert without tooltips. Hero-seeded overlays render `<DetailActions passive>` until `detail-idle`, then hydrate live controls via `startTransition` without resetting on step; direct pages and non-Hero overlays mount live controls immediately and keep them mounted.

Tag values and rich content wait for `isDetailBodyPublishable` and `!isImageHeroStepAnimating()`, publishing after `detail-idle` on opens and after `playStepEnter` on steps. Late in step exit, `onPrepareSwap` prunes `<DetailBodyTail>` concurrently (restored on cancel/revert); the swap renders via `startTransition` outside the WAAPI finish microtask (keeping `flushSync` for instant closes, `off`-tier cuts and mid-exit swipe takeovers) before post-commit `playStepEnter`.

Optional sections (artists, OCs, description and sources) render only with data, never empty placeholders. On overlay publication, `<DetailBodyTail>` bootstraps `<TagList pending />` before publishing tags, then description, sources and comments (allowing hidden React `Activity` prerender). Cached direct-page content publishes immediately.

`FollowHeight` follows optional sections and tag-row height changes on the layout spring in the `list` category, ignoring sub-`1 px` rounding noise across initial overlay tag/info publication, late metadata, `显示更多` and `展开简介`. Empty section wrappers have zero height and no gap; section spacing belongs inside the expanding content. One-row chip placeholders include the coarse-pointer margins; vote placeholders use the real row's type-role line height. Filling values must not move the media or actions. Tag visibility observers and settling timers wait until values are publishable. Arriving tag blocks, optional description/sources and late comment blocks fade in via `playDetailArrival` on `defaultEffects` at their final position (skipped on direct-page initial paint and while stepping).

When a preview fails, switch the media’s DOM layer flag before publishing a decoded final as paintable. After the opening handoff, still images can [paint partial scans](scrolling.md#image-delivery-and-ssr) above the preview. Only full decode can retire the preview or supply a final frame for the return flight.

Keep published body content normally painted, without containment or skipped-content rules that can reveal blank space on the first scroll.

`scheduleDetailCodeWarm` warms the shared detail module, deferred detail code and font glyphs in separate idle slices. It must not request an arbitrary card’s route or backend record.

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
- Use concrete class/attribute selectors in `app/globals.css`; forbid universal descendant and general-sibling (`~ *`) rules that invalidate the whole document on DOM removal.
- Scope overlay containment to `[data-image-detail-overlay]` (`container: image-detail-chrome / size; contain: layout style;`, leaving `.image-detail-body` uncontained) and limit `.image-hero-gallery-anchor` to `contain: style`.
- Promote `[data-image-detail-background-visual]` (`will-change: transform`) while armed, primed for pull, in flight or at `detail-idle`. Clear `transform` at `detail-idle` (retaining `transformOrigin` and realigning drifted idle pivots before close); clear both at `gallery-idle` and defer releasing `will-change` past settle frames (or immediately on teardown).
- Suppress Next.js's `ViewportBoundary` viewport meta (`viewport = { width: undefined, initialScale: undefined }`) and render static root `<head>` metadata once in `app/layout.tsx` so client navigations avoid whole-document stylesheet updates.
- Defer description measurements until after commit and idle.
- Pass a known `initialScrollTop` when binding pull during adoption; avoid a fresh layout read in the reveal frame.
- Measure both scrollers' offsets and ranges before adoption. Align the hidden route before installing mirror tracks, skip unchanged scroll writes, and pass the measured baseline to scroll continuity and following. Scroll setters can force layout after style changes too.
- ResizeObserver may measure after layout; window invalidation follows the scheduler's read phase.
- Drawer cleanup restores panel styles only when its gesture actually touched the panel.

## Sharpness

Render Hero flyers on `<canvas>` rather than an `<img>` layer so high-DPR flights stay on one un-tiled texture without mid-flight tile rasterization.

Keep smoothing enabled for `srcset` captures even when the frame budget does not require downscaling. Reversing density correction on rounded dimensions can miss the decoded height by a pixel. Nearest-neighbour sampling would skip or repeat a row across the centre of the flyer.

Capture decoded pixels via `getMediaPixelSize`, not density-corrected `naturalWidth`, and repaint in flight from `watchDetailFinalProbe` or the routed final `<img>`. `heroFrameCache` aliases non-volatile thumbnail and final keys to one `FrameAsset` within `HERO_FRAME_CACHE_LIMIT` and `HERO_FRAME_CACHE_MAX_PIXELS` (dropping aliases on context loss or volatile upgrade); `warmImageHeroFrame` and `warmHeroDetailFinalFrame` keep textures warm while idle.

Do not warm a sharper opening source; neighbour warming is for steps. Production and development use different image delivery. Detailed rules and probes are in [Scrolling / Flight sharpness](scrolling.md#flight-sharpness).

## Verification

Run `bun run check`, `bun run test:hero` and `bun run test:overlays` after engine or detail changes. `bun run hero:path` verifies path and container geometry, including stationary content composition.

Hero browser fixtures block Service Workers before interception, so cached navigation cannot bypass their network answers. Use `bun run test:hero --profile=mobile` (or `desktop`, `wide`) to rerun one viewport profile; `--case=` further selects a scenario.

Useful scenarios:

- Native wheel/touch at return boundaries and delayed-data close.
- `bun run test:compat --engine=webkit` checks the settled search → detail scroll range, stable scroll parent on first contact and pull direction. On an iPhone, also swipe up after loading and during opening, then pull down at the top to close.
- `shield-wheel` and `shield-touch` hold the first-frame shield long enough for the first native input to hit it, then continue the same gesture after removal. `shield-tap` verifies one replay and cleanup through reopening. A continuous wheel test uses a single CDP scroll gesture so a fresh stream cannot hide a bad initial latch.
- `continued-wheel`, `continued-opening-wheel` and `continued-touch` start one native stream before requesting Back, then assert movement after both animation completion and removal of the original scroller. `continued-wheel-reopen` verifies that a new Hero stops the old gallery relay.
- `opening-native-wheel` keeps one browser-generated wheel stream moving through opening handoff, checking full travel without a rebound and a fresh reopen at zero. `opening-native-wheel-close` also closes after handoff while the same stream continues, checking movement after both original surfaces leave.
- Rapid reopen/reversal, pull-follow, pull-retreat, pull-frame and pull-loading.
- `detail-content`, `detail-content-reduced` and `detail-content-off` hold the record through handoff, verify fixed controls and the regular tag heading, then fill optional sections and multiple tag rows. Assert retained nodes, stationary media/actions and the correct layout interpolation for each tier. `detail-content-empty` verifies that absent optional sections never appear.
- `landing-content-resize` repeatedly changes content below the media during flight. The final flyer must still match the resting media box within half a pixel.
- `preview-rows` checks the centre rows of a prepared desktop flyer before any final image can replace the card bitmap.
- `tall-landing` checks a synthetic 17:40 still on mobile and desktop. Match both the outer card rectangle and the top of the canvas to within 0.5 CSS px.
- `repeat-open` covers prepared and unprepared launches of the same card; `return-surface` samples surface opacity, stationary content and header geometry through the return. `pull-reopen` verifies the resting landing slot after reversing a dismissal.
- `return-scroll-surface`, `return-scroll-fallback` and `return-scroll-reopen` keep a return unfinished while scrolling. The window and flyer must move together, content must stay stationary, and reopening must preserve the scrolled pose with or without `ScrollTimeline`.
- The `same-image-*` cases alternate eight or nine directions before either leg settles, using the Back button, Escape and browser Back from both opening and closing. Fast variants run sixteen turns near the first presented frame. Cover both final directions; assert one flyer and history token, then the exact original gallery history entry.
- The mobile `opening-back-*` cases enter `/user/1` via SPA navigation (`index >= 1`) and assert that Back during flight, reversal, post-push handoff, parallel collapse, resume and retarget always lands on the exact gallery entry with no leftover markers.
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

The mobile recovery suite covers open A → Back → resume A → tap B during the resumed flight. Treat the last tap as a second tap, not a retarget. One Back must restore the original gallery history index and key.

First Stage layout and bitmap capture remain press-time costs. Confirm their impact on a real device before assigning a frame-rate cause.
