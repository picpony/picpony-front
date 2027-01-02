# Screen transitions

Navigation, tabs, container transforms and picture stepping. Spring selection belongs to [Motion system](motion-system.md); image-flight mechanics belong to [Hero engine](hero.md).

## Transition selection

| Change | Mechanism | Owner |
| --- | --- | --- |
| Open/close an image from a card | Shared-element flight | `lib/hero/` |
| Open/close a forum thread | Row ↔ post container transform | `forumContainer.ts`, `forumTransition.ts`, `forumTransitionPlay.ts` |
| Open/close a folder | Card ↔ visible page-column container transform | `folderTransit.ts`, `folderTransitPlay.ts` |
| Open an image from a history or comment row | Row ↔ overlay container transform | `detailTransit.ts`, `detailTransitPlay.ts` |
| Image with no usable origin | Surface arrival/fade | Detail transit |
| Previous/next picture | Shared axis X in the existing viewer | `hero/useDetailStep.ts`, `hero/step.ts` |
| Tabs and mapped top-level routes | Shared axis X | `playSharedAxis`, `TabPanesDriver`, `tabStrip.ts` |
| Other routes | Fade through over an inert clone | `routeCrossFade.ts` |

Paths in the owner column are under `lib/`. Heavy playback code stays behind the existing [lazy boundaries](module-boundaries.md#initial-document-and-lazy-boundaries).

## Container transforms

Forum, folder and flightless detail share `containerTransformPlay.ts`; route containers use `routeContainerPlay.ts`.

- Use `FLIGHT_SPRING` both ways. Copies remain unscaled, anchored to the container; translated clipping boxes keep circular corners.
- Mount route container flights beside `[data-route-crossfade-window]`, never inside the moving crop. Mirror the live page’s query container and content-box inline size so `@container page` rules such as `.page-back-room-*` also match inside clones.
- Use the shared content-fade windows sequentially, so outgoing and incoming text do not double.
- Start the route's compositor fade with the container through `playUnderContainer`.
- `expectRouteContainer` holds the old page past `data-route-fallback` while the destination arrives, within its existing bound.
- Forum thread opening always morphs into a complete post rather than a loading card: `rememberForumOrigin` never caches truncated `summary` list rows into `previews` (protecting `/edit` and card geometry), yet still arms `expectRouteContainer` alongside an immediate deduplicated `forumThread.read` on click and playback-chunk warmup on list idle/`pointerdown`. `<ThreadLoading />` carries `data-route-fallback` so `playUnderContainer` holds the originating list's still frame past both `app/loading.tsx` and the client thread read (up to `CONTAINER_HOLD_MS`); when the full thread lands in time, above-the-fold post-body BBCode images load eagerly (`eagerImages`), `BBCodeRenderer` settles cached images synchronously in `useLayoutEffect` and reuses session-remembered dimensions (`lib/loadedImages.ts`), and `ForumThreadContent` briefly holds `data-route-fallback` (bounded strictly before `CONTAINER_HOLD_MS` expires via `containerHoldRemainingMs`) while cold above-the-fold `img[data-loading]` pictures decode so the row morphs straight into the finished card's true height and full-size images without a 16rem placeholder box or post-handoff layout shift. `revealCloneImage` clears `data-loading` on decoded clone images while `captureVisualClone({ keepImages: true })` leaves still-unloaded intrinsic-size `img[data-loading]` pictures disarmed inside fixed-height clones so slow external images fade in cleanly on the live card instead of snapping or clipping mid-flight. If a slow network crosses `CONTAINER_HOLD_MS`, `playUnderContainer` marks the leaving clone `data-container-hold-expired` and fades calmly into `<ThreadLoading />`, `playForumContainerTransform` stands down instead of launching a headless transform over the loading fade, and the arrived post fades in cleanly outside `data-route-transit`. Forum lists and profile `帖子` / `评论` lists share this transform through `rememberForumOrigin` and `useForumReturn`, recording the source pathname and `data-forum-row` key (per comment in profile comments) so returns shrink back into the pressed row and restore focus. Profile post comments link directly to `#reply-{id}`: when page 1 holds the reply (warm or cold within `CONTAINER_HOLD_MS`), `RouteScrollMemory` / `ForumThreadContent` aligns to the hash anchor before paint so the container transform opens straight into and returns from `[data-forum-reply="{id}"]` (falling back to the post card if scrolled away); replies on later pages are located via comment-only binary search (`findForumReplyPage`) without re-reading the post.
- Warm a client page's complete route payload through `prefetchRoutePayload`. Domain-data prefetch still follows [Data requests](data-requests.md#prefetch-and-scheduling).
- Start each leg pending, so the first presented frame shows its first pose rather than elapsed pre-paint work.
- A return uses the visible portion of its source. An off-screen or concealed destination falls back to the route fade.
- Finish on scroll or press when required by the owning interaction. Reduced motion uses the route fade; off cuts.

A flight can survive its departing owner long enough for the arriving page to claim and turn it. Preserve the display-clock pose and the existing reversal rule; unclaimed layers fade in place. StrictMode remounts adopt the running layer instead of restarting it.

### Folder and history origins

A folder's target is the visible page column, not just its header. Keep the header stable at mount using the cached own-folder list or public-profile seed. Batch-selection presses do not record an opening origin. `handoffFade` reveals changes that arrived beneath the copy. When the folder card carries a decoded `data-folder-cover` picture and its matching grid card, cold-open seeded cover (`data-folder-seed-cover`) or fallback first placeholder is visible, morph that shared picture above the cross-fading text with circular corners and isotropic `object-cover` framing on the same clock, turning it with the flight on reversal. Keep the outgoing and incoming contents aligned to the flying shared slot (`sharedContentShift`) so the header unfolds cleanly above the picture and neighbouring cards travel in lockstep, hide the cloned slot via opacity so revealed descendants never double it, keep grid card badge overlays hidden during the opening flight so they fade in together at handoff, align `FolderCard`'s image parameters with `ImageCard` so the cached bitmap hands off without reloading, and retain visible arriving images (`keepImages`) so cached grids and returning card covers stay painted instead of blank placeholders. `FadeInImage` remembers decoded variants in-session (`lib/loadedImages.ts`) so returning folder cards, warm folder grids and `seedCover` → `ImageCard` handoffs paint synchronously without replaying loading indicators or opacity fades; folder transits also capture live decoded cover metadata before unmount, sync-decode the shared flyer and bounded clones, align animated cover renditions with `ImageCard`, and bound handoff briefly when the destination cover is still decoding.

History rows and profile image-comment rows use `data-detail-origin` and `rememberDetailOrigin` (passing the pressed row when multiple rows can reference the same picture). Warm the record and still preview alongside the route; retain loading images in the visual clone so they can complete. Profile image comments link directly to `#comment-{id}`, warm `siteComments` on press, prioritize site comments on arrival and scroll to and highlight the targeted comment once any opening container transform hands off.

- Capture the picture and header first; defer the detail body.
- A copy stacks locally at zero and includes its back affordance.
- Play exit when closing starts, not only at unmount. Clear the seal's hidden state on the copy.
- A same-overlay remount adopts its existing entrance.

`useHistorySequence` follows displayed day-group order and excludes undo-held rows. Reveal through the history page's own state and find the new `data-detail-origin` before close geometry is measured.

## Tab state and history

Use `Tabs`, `TabPanes` and `TabPane`. Keep pane order identical to tab order.

- Panes stay mounted in one grid cell, selected through `data-tab-pane-active`. `TabPane` makes every inactive panel inert and hidden from assistive technology at commit, even while the strip paints its departure.
- Do not use conditional unmounting, `hidden` or a changing key on the panel.
- Conceal inactive panes with `content-visibility: hidden`; the stylesheet supplies the unsupported-browser fallback.
- Inspect concealed state through attributes, including all enclosing panes, not geometry.
- Only an active pane with no focusable contents needs `tabIndex=0`.
- Prerender a concealed pane once on idle and after relevant font changes.
- `TabPanesDriver` snapshots pane flags and offsets before React mutates them. Keep reads before writes.

In-page tabs use local state. Addressable settings/admin tabs replace their query in place so Back leaves the screen. Omitted account-only tabs resolve to an available tab and correct the address.

The home gallery/forum pill is the exception:

1. Gallery → forum pushes one native history entry.
2. Browser Back walks [manual page turns](scrolling.md#paging) first. Selecting gallery directly goes back over the forum visit if the entry below it is this route's gallery, otherwise it replaces.
3. A cold forum entry establishes a gallery entry beneath it.
4. Drawer entries on the home route use `requestHomeTab`.
5. Call `startTabTransition` before `writeHomeTab`; do not use `router.push` or a delayed navigation queue.
6. Wait for overlay history to settle. Write the URL after the first shown frame, flush on new input and cancel on traversal.

### Priming and interruption

`primeTabTransition` prepares the held first pose on press and marks the panel `data-tab-primed` until playback or cancellation so an enclosing `FollowHeight track` holds the outgoing height without bouncing on press. Release starts playback; scroll cancellation, long presses and window blur release the prime. Mouse priming follows its ripple frame. Pointer focus on an edge tab does not scroll the tab list before click; keyboard focus reveals immediately and selection reveals once `value` commits.

The selection commit follows the first presented frame through `afterFirstFrame`, or flushes on the next input. The indicator uses cached geometry from ResizeObserver.

The home pill reverses from the latest request, even when two taps arrive before React renders. It adopts a switch started on touch release even if it finishes before the click or fallback selection. With motion off or the engine still loading, save the offset only for the active pane, not a pending selection that never appeared.

Once playback starts, native touch scrolling must leave the strip running, just like wheel scrolling. A touch tap inside a pane settles the strip on release, before a card can open from a moving position. Mouse and pen presses still settle it on pointerdown.

`turnStrip` starts from the displayed pose with the existing launch-speed and remaining-distance rule. Do not replace it with `Animation.reverse()`. A switch to a third tab settles the current run before starting another.

### Window and lean

Standard shared-axis movement uses `PAGER_SPRING`. On wide screens, `columnWindow` includes the column and faded margin; where masking is unavailable or space is narrow, use the scroller window. A bounded region such as the admin content area declares `data-tab-window`.

`TabPanes lean` applies only on the existing home, policy, messages, settings, favourites, tasks and profile panels. Admin panels do not lean.

- Derive visible blocks from structure, not call-site markers.
- Use `lagSampler` / `leanDepth` and the shared `LEAN_LAG_MS`; the panel's visible top is the depth origin.
- Limit work to visible blocks, at most 32 per pane.
- Each block uses one compositor transform and shared parsed keyframes; no per-frame layout or style loop.
- Reversals continue from the strip's recorded history.
- If either visible pane contains first-load `data-page-loading`, slide it as one plane.
- Reduced motion drops lean and uses the shared 8 px travel. Off still applies the correct pane and scroll state.

### Height and footer

Do not animate panel height. Cap a primed press at the resting group height, including grid minima, gaps and following controls. Release the cap on cancellation or before restoring scroll, including inside bounded consoles.

In the main scroller `data-tab-sizing` takes the departing pane out of flow at playback. Bounded windows and panels with following controls keep both boxes throughout.

A reversal changes direction, but the scroller still holds the initial destination’s offset. Never save that offset for the vertically compensated pane, even on repeated reversals. When reversing a restore to a deeper offset, keep both boxes until the original offset and the vertical compensation are restored together.

On wide strips the horizontal mask must still cover the taller pane while it leaves. When both panes share an offset, extend the mask with bottom padding and an equal negative margin. Keep the footer and scroll floor at the destination, and restore the box before measuring the settled floor.

Use `TabPanes following` for shared controls that belong below bounded panes of different heights, as on `/stats`. The controls translate between the panes' natural bottom edges on the shared tab clock; do not stretch the cards or animate height. A press holds the old position until playback starts. Standard motion retargets from the painted position on interruption, reduced motion changes position during a fade, and off cuts. Apply the scroll floor after the controls rather than between the controls and the selected pane. `TabPanes following` does not introduce a `data-tab-window` boundary; panes keep the surrounding window (`columnWindow` on wide screens, or the scroller) while the following controls extend their surface backdrop across that horizontal margin for the run.

Shared-chrome screens retain `holdFloor` while needed to keep the current offset reachable. Release it when scrolling no longer needs it. Other screens clamp against the settled height; see [tab offsets](scrolling.md#tab-offsets).

Clip the run vertically with `overflow-y: clip`, leaving horizontal movement to the scroller or marked window. When restoring a shallower offset, extend the clip through the top gutter without moving either pane or the footer. Restore scroll anchoring at settle. Late content changes use normal reflow.

`SiteFooter` stays in flow after the route plane, including during a cold load. A placeholder owns its own page end. No response, hydration gate or tab settlement controls footer visibility. Never clone the footer, fade it or attach it to a moving pane.

`pageEndMotion.ts` follows the visible edge immediately. Use the `layout` spring in the owning category (`tabs` or `page`) for standard motion. Start and end at the viewport edge for out-of-view positions. A new destination interrupts from the painted position; loading more content below the fold must not replay the exit. Equal positions, reduced motion and off require no travel. The route snapshot window and its contents counter-translate on the same clock, so old content cannot paint across the edge. The image overlay remains a full-window exit.

Read the plane’s layout size the same way at commit and in the resize observer. A scroll event can precede the resize that caused it. Never combine the adjusted scroll offset with the old plane height.

`pageLoadingHold.ts` and scroll restoration share the pending markers `data-page-loading` and `data-route-fallback`. Ignore concealed panes and a destination that is only primed. Avoid page-wide `:has()` selectors.

- On a route change, give pending content a minimum height up to the outgoing painted footer edge, capped at the scroller viewport. A short fallback must not crop the held snapshot or inherit a long list’s scroll range. Keep this floor across successive loading states.
- A cold tab keeps that edge from the empty entering pane through the first read. If the placeholder has room to scroll down, hold the edge in paint until the user scrolls, focuses the footer or the read settles. Otherwise reserve space in flow from the current offset so the footer remains reachable.
- Only a refresh of the same list can reserve its full measured height.
- Release the floor when content settles or the route or tab changes, not on wheel or touch. On resize, refit a full viewport floor and release fixed measurements.

## Admin panes and inline editors

`components/admin/registry.tsx` owns the ordered section groups, access rules and lazy imports. Both the manual-activation rail and the narrow `全部分区` picker use the same allowed entries. The picker releases its dialog history entry before selecting a destination. Unvisited panels do not read; visited panels retain drafts. Use plain client `import()` for panels so React’s Suspense fallback throttle does not delay a ready panel.

Keep `TabPanes` directly inside `[data-tab-window]`. Admin tab switches use the shared horizontal transition without lean or a `FollowHeight` wrapper. Let the content determine height in normal flow, including when a lazy panel resolves. `[data-tab-window-smooth-top]` returns the page scroller to the top for section switches; nested tabs keep their offset. Do not preserve the outgoing scroll floor. If input interrupts the return, keep the user’s position unless it is past the entire new pane. Retained panels must defer opening portals until active.

`sections.ts` owns section names and icons; `SectionHeader` consumes them. Shared reads use `sharedQueries.ts` and `useAdminSelect`, preserving derived-view identity.

Inline editors use `InlineEditorPanel`. Capture with `captureInlineEditorLayout` before opening and retain through `onExitComplete`. The translated clip and surface share layout motion with `DataTable`; do not animate `clip-path` or restart on a StrictMode remount. `DataTable`, `InlineEditorPanel` and `PresenceList` mark `data-layout-owned` while running FLIP moves so an enclosing `FollowHeight track` updates its settled height without competing, and `tableMotion` stops at `[data-app-scroll-container]` so modal tables stay inside the dialog body. Pass `surface="dialog"` on `DataTable` and `InlineEditorPanel` inside modals.

`tableMotion` keeps the handle for a move with a forwards fill even after its `finished` promise resolves. The editor drops that fill in the same task that removes the editor. Dropping the handle first leaves translated rows on top of their new layout. Test with `node tests/browser/run.mjs --admin-editors` against a production build.

`useRowEditor` protects unsaved row edits when switching records, closing, changing result filters or paging. Pass `guardPageChange` to `Pagination` or `AdminPager` so declining to discard also cancels the scroll. Do not wrap a tab switch in this check: the destination switch retains the draft. Restore the surviving row trigger after a confirmed discard. Bind a draft to the version it opened with; do not submit its old fields against a newer list revision.

## Back and focus

Show a back affordance on routes without a permanent sidebar entry, including loading and error states. Check redirects before treating a route as deep.

`PageBack` portals into `data-page-back-slot`, before the scroller in tab order. It and `useEscapeBack` share `useBackOrParent(parent)`: return to an in-app entry, otherwise replace with the parent.

While Hero is active, Escape requests the gallery through the current Hero turn. Do not defer the page's own Back callback until Hero settles; a newer open can supersede that intent. See [repeated interruption](hero.md#repeated-interruption-of-one-image).

Reserve space with the appropriate `page-back-room*` utility. Do not add independent page padding or an entrance on every remount. When only one route has the control, it fades with that route.

When navigation removes focus, focus the incoming heading or main after it is visible. Do not steal focus on initial hydration or while Hero/modal layers own it.

Return origins use `data-return-focus` and take precedence over the heading. Wait for a temporarily hidden origin, focus without scrolling and preserve any newer user focus.

## Route ownership

`RouteCrossFade` captures in `getSnapshotBeforeUpdate` and sets `data-route-transit` before child layout effects. `Reveal` and gallery cascade stand down for that entrance. Finish finite entry animations without stopping progress indicators.

Plain routes fade the outgoing clone on FastEffects and the incoming page on SlowEffects after `HANDOFF_MS`. Start playback after the commit's first frame; do not add incoming translation that corrupts Hero geometry. Keep query-container behaviour in visual clones. Skip concealed and pruned subtrees when cloning. An interrupted entrance hands its painted visibility and opacity to the next exit.

Other transitions stand down while Hero owns the pixels. Use the runtime gate and `setHeroBusyCheck` seam, without importing the engine into general motion.

When navigation replaces a [history layer](design/primitives.md#overlays-and-history), the router may commit before the browser URL changes. Replay deferred writes in order, even across nested layers. Use `afterHistoryWrites` to record the detail background and notify Hero only after those writes land. A newer navigation cancels stale reads.

## Previous and next picture

A sequence records activation through `openFromSequence`; the viewer reads `useImageNeighbours`. A viewer with no sequence has no invented neighbours.

- Step in one existing tree; never call the router or remount the detail for a step.
- `useDetailStep` owns the shown image. Reset per-image state at the swap, not from a lagging URL.
- The shared axis fades out, performs one swap, then arrives. Reset the overlay scroller at the swap.
- Horizontal swipe follows the finger, rubber-bands at an end and uses release velocity (gated by `detailMobileSwipeStep`). A video accepts paging outside its controls band.
- If the next page is pending, join that read and advance once when it arrives. Once accepted, the step takes over the current pose; the previous drag can no longer move or cancel it.
- Arrow keys ignore modifiers, IME, fields and controls that own those keys.
- A second press or flick takes over the current step. Teardown must never leave a pinned pose after the finger is gone.
- Step buttons remain pinned as dialog chrome (hidden below `md` when `detailMobileStepButtons` is disabled), unavailable at a true end and busy while the next page loads.

`imageHeroHistory.retarget` replaces the detail base URL and restores its guard without growing history. Wait for the swap and idle, or flush for close. A traversal that overtakes the rewrite cancels it; never write the detail URL onto the list's entry.

Closing calls `revealInImageSequence` before measuring the return. After `STEP_REVEAL_TIMEOUT_MS`, use a flightless close. Focus the revealed card without scrolling only if focus is still lost.

Reloaded orphan ladders collapse to their original list. A cold detail without a ladder returns within the app or replaces with `/`. Browser-coalesced Forward during a close may never reach the page; Forward after settlement reopens normally.

## Fullscreen image viewer

`PicLightbox` owns the same entrance for image detail, embedded pictures and folder slideshows.

- Only a confirmed single-image open starts the [original request](request-lines.md#original-image-connection) alongside the lazy viewer. Do not request an original on hover, for visible translations, for videos or for slideshows. A parallel still image shows the [streaming preview](scrolling.md#image-delivery-and-ssr) until the shared file is ready. Show an error on terminal failure without starting a separate image request.
- The complete viewer rises from below the viewport on SlowSpatial and fades in on SlowEffects. A media-stage edge skirt covers spatial overshoot.
- The complete `data-app-root`, including the app bar, drawer and current detail, recedes to 92% around the viewport centre. Scale uses SlowSpatial. Corners start at zero and gradually reach the existing 28 dp surface shape, using the monotone effects curve over the full depth clock so they do not round ahead of the retreat. Both return on DefaultEffects.
- Shell opacity eases from 100% to 80% on SlowEffects during arrival and returns to 100% on DefaultEffects during close. `body[data-lightbox-backdrop]` holds `media-stage` behind the receding shell through exit so light mode never flashes pale margins. Reduced and off tiers retain `opacity: 1` without shell scaling.
- The top-right toolbar uses one continuous `media-plate` background with `on-media` ink. Buttons inside it are transparent. Navigation arrows keep their anchors and each has its own `media-plate`, since a wide photograph can reach either edge. All viewer buttons retain the shared hover, focus and press state layer, including a static press with feedback off. The [toast host](design/primitives.md#tooltips-and-action-feedback) moves inside the active viewer.
- Closing returns the shell while the viewer moves down and fades on DefaultEffects. Transitions continue from their displayed pose when interrupted.
- Reduced motion keeps an 8 px arrival and fade, without shell scaling. Keep direct manipulation, but cut programmatic, keyboard and button slide changes and discrete zooms. Off applies state immediately. Both use the image motion category, including custom settings.
- Shell depth is leased from portal entry until departure starts, with cleanup on external close or unmount. Overlapping viewers retain depth until the last lease leaves.
- The portal remains mounted through its actual departure even when the library skips its timer for system reduced motion. Back releases its history layer when departure starts; zoom, paging and focus remain owned by the viewer library.
- `useLightboxZoom` recognizes two completed taps of the same pointer type near the same point on one image. A drag, pinch, cancellation or slide change breaks the pair. Double-click and double-tap zoom around that point by one 1.5× step, independent of image resolution, and return to fit at maximum zoom. Toolbar and keyboard zoom use the same step. The viewer library handles zoom limits, panning, wheel zoom and pinch zoom.

### Slideshows

Opening the detail media shows only that item. The secondary action `播放幻灯片` opens `DetailLightbox` on the displayed picture, including a visible translation. Disable it without a playable source or an adjacent picture or page. The slideshow follows the active [image sequence](#previous-and-next-picture) without changing the underlying detail, URL or return card.

- Detail and folder slideshows use the same [slideshow image size](scrolling.md#image-delivery-and-ssr). Keep visible translations, video sources, single-picture viewing and downloads independent of that choice.
- Use the list’s previews, resolving ID-only history entries through the detail cache on demand. Keep the current image by ID as the loaded window grows. Omit unavailable media and skip other pictures covered by spoiler tags.
  The carousel keeps the preceding slide and prepares up to two upcoming images. On Save-Data or 2G connections, keep only the immediate neighbours. Never mount a video two slides ahead.
  Automatic steps wait for both the selected interval and the next image’s decode. Reuse the mounted image, and cancel the pending step on manual navigation, pause, interval changes, hiding or close. Manual steps never wait for decoding.
- Allow manual navigation in either direction. Continue across page boundaries only if playback was running. Stop on the last picture without wrapping or dismissing the viewer.
- Start at 5 seconds per picture. The `切换间隔` slider sets 1–30 seconds in 1-second steps and restarts the interval without unpausing a paused show. Its arrow keys adjust the interval, not the picture.
- Pause while the document is hidden. Slideshow video slides offer native controls without autoplay or looping.

## Verification

Run the relevant `bun run test:hero`, `bun run test:overlays`, `bun run test:tab-press`, `bun run net:tabs` and `bun run net:tabnav`.

`bun run test:motion` checks visibility before a cold response, scroll range through the first scroll back, intermediate edge positions in both directions and clipping across a route round trip.

`bun run test:hero --case=lightbox-depth --case=lightbox-back` covers fullscreen arrival geometry, shell depth, motion tiers, rapid close and layered Back on desktop, mobile and wide viewports.

`bun run test:hero --case=lightbox-zoom` checks the focal point on a large original, verifies that consecutive mouse and touch drags pan without changing scale, and compares double-tap, toolbar and keyboard zoom steps.

`bun run test:hero --case=detail-slideshow --case=slideshow-preload --case=history-slideshow --case=direct-back` covers image size selection, playback, read-ahead, delayed images and pages, manual steps, interval changes, missing history items, the final stop, dismissal and a standalone detail without a sequence.

Measure presented frames and release-to-response latency using [Performance](performance.md#measurement-rules). Cover real input, rapid reversal, missing data, shared chrome, reload and focus.
