# Scrolling

Scroll ownership, paging and image delivery. Transition mechanics are in [Transitions](transitions.md); flight details are in [Hero engine](hero.md).

## Scroll containers

The body is `overflow: hidden`. The page scroller is `<main class="app-scroller">` in `AppLayout`, reached through `getAppScroller()`.

Use `scrollAppToTop` / `scrollAppToElement`, not `window.scrollTo`. Scroller children use `min-h-full`, not `min-h-dvh`.

By default, `scrollAppToElement` aligns the target 8 px below the scroller's `scroll-padding-top`. Set that padding to the height of a sticky header so native focus and programmatic jumps both clear it. An explicit `offset` replaces the entire inset. The outer detail host clips the hidden home bar without taking part in scrolling.

Visible scrollbars use `OverlayScrollbars` (`components/ScrollArea.tsx` and `lib/overlayScrollbar.ts`) with the `.os-theme-picpony` Material 3 theme. Native scrollbars are hidden from first paint so tracks float over content without reserving layout gutters or shifting width when overflow changes.

Thumb and hover-rail ink derive from the owned `--md-sys-color-on-surface-rgb` channels so contrast scales cleanly across every surface container elevation and palette. Desktop fine pointers use tiered capsule thumbs (5→8 px on primary page/detail scrollers, 4→7 px on compact overlays and panels, 4→6 px inside multiline fields) with `(hover: hover)` rail reveal, crisp `fastEffects` arrival and gentler `defaultEffects` auto-hide fade-out; touch devices render a 4 px scroll indicator with no hover track. Rounded shells, focus outlines, safe areas and inset popovers apply matching track clearances, and `clickScroll` reads `motionTier('scroll')` and `scaledMs(..., 'scroll')` live on every track click.

| Container | Mechanism |
| --- | --- |
| Page-level scroller and image-detail overlay | `ScrollArea` (`.main-scrollbar`, `.os-slot-page` / `.os-detail-slot`), floating pseudo-scrollbar, no gutter |
| Overlays, drawers, popovers, panels and tables | `ScrollArea` (`.popover-scrollbar`), floating pseudo-scrollbar with `overscroll-contain`, no gutter |
| Attached choice and suggestion lists | Let native anchors follow the scroller. Where unsupported, write measured coordinates in the ancestor scroll event. A drag follows the trigger; a completed outside tap dismisses the list. |
| Multiline fields (`Textarea`, `ChatComposer`) | `useOverlayScrollbar` mounted onto the enclosing `.m3-field` slot |
| HTML-injected rich text tables and `<pre>` blocks | `useRichTextScrollbars` (wrapper mode) |
| Horizontal chips or tabs | `.scrollbar-hide` with `scroll-fade-x` |

`ScrollArea` binds OverlayScrollbars with `elements.viewport = viewport` and mounts `.os-scrollbar` inside a non-scrolling sibling `.os-slot`, keeping React refs, `scrollTop`, `ScrollTimeline` sources and `data-app-scroll-container` on the real scrolling element. Structural viewport overflow rules live in `app/globals.css` as direct non-inherited declarations rather than stock `overlayscrollbars.css`, avoiding whole-subtree style invalidations on `<main>`.

- Direct-child `ResizeObserver` updates (deduplicated by border-box size on reconnect), input refreshes and scrollbar pointer interactions sync live viewport geometry through `syncScrollbarGeometry()` so `--os-viewport-percent` and drag travel stay proportional across route, tab and async updates without invoking `update(true)` or `sleep()`.
- `FollowHeight` and the grid transition of `Collapse` share a ref-counted `data-follow-height-running="true"` on their nearest viewport. The footer follows normal flow and the child `ResizeObserver` pauses until the last transition finishes or is cancelled. Sync the scrollbar once at idle. Active detail pull and step transitions pause only the detail scroller.
- When a container transition holds the outgoing snapshot over a route fallback, `.os-slot-page[data-route-hold]` hides the temporary track through handoff. Keep measuring it and restore it on completion or cancellation.
- Covered galleries and active Hero flights hide only sibling `.os-scrollbar` tracks without toggling inherited properties on `<main>`, and `.os-slot-page[data-image-hero-closing] > .os-scrollbar` suppresses opacity transitions as the gallery returns.
- Default tracks sit at local `z-index: 5` (below sticky `z-index: 10` headers such as `ColorPicker`'s preview dock), while page, detail and multiline-field tracks sit at `15` (below `--z-route-crossfade`).

## Scroll ownership

`lib/scrollMemory.ts` mounts once as `RouteScrollMemory`. Every router push/replace passes `scroll: false`; every Link passes `scroll={false}`.

| Change | Owner and result |
| --- | --- |
| New pathname | Cancel the previous page’s glide when saving its position; route memory starts at zero |
| Back / Forward | Restore that history entry's offset |
| Explicit page turn | Pagination scrolls to its anchor using the distance-based law |
| Sidebar content filter | Reset the visible gallery to the top before replacing its grid |
| Back / Forward within a paged list | Cancel the glide and restore the visited entry's offset |
| Tab switch | `startTabTransition` / `TabPanesDriver` |
| Back / Forward between search queries | Search restores after the matching results render |
| Image detail | Hero owns the detail and its background handoff |

`ChatJump` uses the same scroll controller in both direct messages and assistant threads. Its control follows `feedback`; its movement through content follows `scroll`. Follow the live bottom as content or the viewport changes during the glide. A user scroll cancels the jump.

Query changes alone do not reset the scroller. The route owner recognizes traversal within a sequence of manual page turns. Search handles its own traversal from the rendered entry, after the matching results arrive.

An overlay closes onto the background node's current offset, including deliberate sequence repositioning. A remounted page still restores its entry offset. Direct comment/reply hash landings (`#reply-*`, `#comment-*`) align comfortably around the upper third of the viewport (`align: 'comfortable'`) rather than pinning to the top edge unless constrained by available scroll room.

On Back/Forward, `RouteScrollMemory` keeps the saved offset while `[data-route-fallback]` or `[data-page-loading]` is pending. Restore only as far as the page content permits, excluding the temporary footer. A whole-route placeholder stays at the top, but a long post can restore before its replies arrive. Finish restoring when the content settles and cancel deferred restoration on user input.

Offsets use `window.navigation.currentEntry.key`, then the pager’s opaque entry identifier, then the URL. Do not merge private scroll keys into App Router's `history.state`. Next may retain an earlier scroll target even after a later `scroll: false`; its handler is not the app's restoration owner.

## Paging

One explicit page turn creates one native history entry, including jumps and turns to page 1. Back and Forward follow the pages actually visited, not consecutive page numbers. Submitting the current page leaves history and scroll position unchanged.

- Addressable lists use `lib/pageHistory.ts` to push the new URL, omitting `page` on page 1. Leave other parameters intact. A manual reply turn drops the fragment; Back restores the original reply link.
- Session-only lists use `useScreenPage` from `lib/screenState.ts`. Pass `turnPage` to the pager and `setPage` to internal updates. Use `usePageState` for accompanying fields such as the date or forum filters, or `usePageSnapshot` when a fresh visit must recompute a default such as the unread inbox tab. Same-URL entries keep these snapshots in memory, scoped to their owner and cleared on sign-out. Without the Navigation API, history holds only an opaque slot identifier.
- Filter resets, bounds corrections, reply lookup and image-sequence reveals update in place. Do not push from an effect that follows a page number. Selection and modal layers keep their own Back priority; pagers inside dialogs and embedded tools remain local.
- After deleting a thread, skip its reply pages back to a known in-app origin. If the origin cannot be verified, replace with the forum instead.
- `Pagination` finds `[data-pagination-anchor]` through `closest()`; the marker must be an ancestor, not a sibling.
- An overlay's scrolling body also carries `data-app-scroll-container`. Modal and Sheet already supply it.
- Several pagers can share an enclosing anchor.
- With a known total above one, activate the current number to replace the pager row with a page field. Enter or the check button requests a guarded page turn. If the guard declines, keep the draft. Escape cancels editing. Cursor lists without a total never offer arbitrary jumps.
- The home feed and its picture sequence share the displayed page’s total and the `DERPI_MAX_PAGE` limit, even when the last page is full.
- A waiting pager blocks repeat activation without disabling the focused button. Retained rows must be inert for both keyboard and pointer for the duration of the paging dim.
- Retain rows during a page read with scoped `keepPrevious`; see [Data requests](data-requests.md#resource-snapshots).
- Home gallery turns and jumps start the read immediately. Hold the displayed rows of the same list during the glide. Release them on arrival, cancellation or a page-level tab switch. Measure the anchor after the banner changes. If an empty recommendation removes its slot mid-glide, shift both ends by that displacement. Retry a clamped short-page landing only while the reader remains at its limit.

Programmatic scrolling follows the square root of travel over the shared 360–1100 ms range, using the tab-strip response. Do not add a fixed-duration argument to `runScroll`. The off tier still positions immediately.

## Grid continuity

`StaggerGrid` is a sibling after its target grid and latches once per mount. Page turns and breakpoint reflows do not replay the entrance.

A cold load must not hide already painted SSR cards when the motion engine arrives. Decide engine availability once at mount and skip cascade when the route already owns entrance.

`FadeInImage` keeps its M3E loading placeholder (`MediaLoadingPlaceholder`) below the incoming pixels until the image has loaded. Its morph clock pauses off-screen or during dismissal. No visible card may become blank during a page turn.

## Tab offsets

Tab memory is keyed by pathname, tab-group position and tab name. Traversal retains it, a push clears that pathname, and a session change clears all tab offsets.

- Move the scroller only when the panel is effectively the page.
- Bounded `[data-tab-window-smooth-top]` consoles such as `/admin` do not snap or restore per-tab offsets; top-level section switches glide smoothly to `0` through `scrollAppToTop` (instant under the off tier and `applyInstantTabScroll`), while nested sub-tabs inside a pane keep the current offset.
- If shared chrome above the panel exceeds `TAB_SHARED_CHROME_PX` (64 dp), keep the offset except for the settled-height clamp.
- When switching between `全部` and `本站讨论`, preserve the tab row’s screen position, not the numeric offset. Compensate the featured slot before paint. If a cold read removes the slot, correct its displacement only while the reader remains at the original anchor. At scroll zero, close only the remaining visible gap. Do not apply the tab correction during [paging](#paging), history restoration or image reveals.
- A panel-page tab with no remembered offset uses zero; it must not inherit the previous tab's bottom.
- Record the outgoing offset before React commits, including reactive switches reached through navigation.
- The off tier uses the same positioning rules. `applyInstantTabScroll` is only the pre-engine fallback.
- A press alone must not change the scroll range. During a switch below shared chrome, a departing list must not add scrollable space to the destination. See [Height and footer](transitions.md#height-and-footer) for bounded panels and other exceptions.

## Image delivery and SSR

`COOKIE_KEYS.galleryImageSize`, `COOKIE_KEYS.detailImageSize`, `COOKIE_KEYS.slideshowImageSize` and `COOKIE_KEYS.detailVideoSize` mirror the device-local media size preferences, and `MediaSizeProvider` (`components/SsrMediaProviders.tsx`) makes server markup and the client's first attempt agree. Browser requests use the selected [media line](request-lines.md#media-delivery); shared records always keep canonical URLs.

`lib/mediaSize.ts` owns the Derpibooru rendition selection rules, `IMAGE_QUALITY` (`82`) and semantic `MEDIA_SIZES` presets. Philomena (`ImageView.thumb_urls/2`) populates all eight standard `representations` keys on every visible record (automatically pointing ungenerated smaller slots to `full.<ext>`), so initial selection reads the target slot directly (`full` also accepts `view_url`). `lib/mediaSizeStore.ts` owns the device-local gallery (`small` / `medium` default), detail image and slideshow image (independent `medium` / `large` default) and detail video (`follow` default / `medium` / `large` / `full`) preferences exposed under `性能与加速`.

| Image | Delivery |
| --- | --- |
| Still gallery card (`small` / `medium`) | Canonical `derpicdn.net` rendition through `/_next/image` once (`q=82`), then direct CDN |
| Animated gallery card | Direct CDN; `pickRendition` uses card width at up to 1.5× density, capped by `galleryImageSize` |
| History and message previews | Use `thumb` and `small` respectively for stills. For video use a canonical `thumb*.gif` poster without optimization, or a placeholder if none exists. |
| Detail final (`medium` / `large`) | Selected media line for the rendition (`DetailImage` renders `unoptimized`), never re-encoded through `/_next/image` |
| Slideshow images (`幻灯片图片大小`) | Request `medium` (`标准（800px）`) or `large` (`高清（1280px）`, default) for both displayed and preloaded slides, without the oversized detail downgrade. A preview with only `view_url` uses that URL. |

`MasonryGrid` mounts the visible band first and fills in the current page in batches of 12. On ordinary connections, a shared observer starts new still thumbnails and video posters one scroller height ahead and 600 px behind. Keep the initial server-rendered images and decoded cache hits in place. Save-Data and 2G retain native lazy loading. Scrolling does not request another API page.

Let the browser paint incoming image data on gallery cards, in detail and in the lightbox. Do not start a second image fetch. Keep the preview underneath the detail image after the opening handoff.

For a [parallel still image](request-lines.md#original-image-connection), `OriginalPreview` draws partial frames on a temporary canvas. Append only new contiguous bytes and keep at most one decode pending. If the prefix grows but the decoder stops returning frames, keep the last pixels and replay the prefix locally without another request. When the range reader resets the assembly, clear the canvas and discard the decoder. Only the verified result replaces the preview. Partial painting depends on the format, decoder and buffering along the route. A partial frame is never a decoded cache hit or a signal to advance a slideshow. Animated images wait for the verified file without a canvas decode.

`lib/imageLoader.ts` allows one optional optimizer or accelerator request and at most two direct CDN requests per load. A reused URL counts toward its route’s limit. `FadeInImage` checks for missed errors at hydration without reissuing the request. A failed proxy switches to the CDN immediately. A repeat of the same direct request uses `?retry=` after 500 ms (±25% jitter). Offline failures pause the current attempt. After all attempts fail, manual retry or reconnect starts a new load.

For stills in `ImageCard`, a confirmed `404` on `medium` uses the next available direct attempt for the same picture’s published `small` thumbnail, without waiting. A `404` on `small` or a missing fallback ends the current load. Read the status from Resource Timing, not a separate probe. Other failures, including unavailable status, use the normal retry policy on the current size.

Do not allow open `?url=` proxy hosts in Next's optimizer. `next.config.ts` restricts `localPatterns` to `/api/v1/media/**` (empty query) and `remotePatterns` to `derpicdn.net/img/**`, disables redirects (`maximumRedirects: 0`), caps `maximumResponseBody` at 15 MB, uses a single quality (`qualities: [82]`), and narrows widths to `imageSizes: [64, 128, 256, 384]` and `deviceSizes: [640, 960, 1280, 1920]`. `MASONRY_CARD_SIZES` comes from the actual drawer, gutters and column cap. Development bypasses optimization, so verify production too.

## Video cards

Idle cards show a single direct `thumb*.gif` poster and a play badge. A missing or failed poster leaves the badge; it must not trigger a video request, an image retry ladder or a metadata probe.

A fine pointer must move over a card and stay for 180 ms without scrolling before `ImageCardVideo` mounts a muted player. Use the supported direct format once per hover. Keep the poster until playback starts. Leaving, losing visibility, reduced motion, Save-Data or a failed preview stops playback and releases the source. A fresh hover may try again.

Card and banner previews bypass both accelerators even when a small rendition aliases a full file. Detail playback has a separate budget: an accelerator failure tries the same file directly before a codec fallback.

On open, the captured card frame can hand off immediately. For the [detail loading indicator](design/primitives.md#loading-and-failure), use the first frame of the poster rather than requesting the hover video again. Only a posterless video preview needs its own paused source.

## Flight sharpness

The flight paints the card's decoded bitmap into a canvas. The underlying detail image is not the flight's resolution.

- Capture decoded pixels using `getMediaPixelSize`, not density-corrected `naturalWidth`.
- Launch from the available card frame. Do not wait for a sharper preflight source.
- A decoded still-image final may repaint the flyer upward in resolution through `repaintHeroFrame`; geometry remains based on `flight.base`.
- Do not upgrade an animated source to frame zero.
- `warmImageHeroSource` / `warmedDetailFrames` are for previous/next steps only. Skip previews that alias the original.
- A slow final can leave the opening flight on the card bitmap until landing. Do not enlarge every gallery download to eliminate that short-lived limit.

## Verification

| Command | Checks |
| --- | --- |
| `bun run test:browser --actions-only` | Page history, query and reply restoration, and the home tab stack |
| `bun run test:favorites`, `bun run test:profile-gallery` | Folder and profile pagination across Back, Forward and picture visits |
| `bun run net:scroll` | No empty grid frame during paging |
| `bun run net:tabs` | Tab height, remembered offsets and first-visit zero |
| `bun run net:tabnav` | Tab → detail → Back |
| `bun run perf:pageturn` | No blank in-view card or late hiding of painted cards |
| `bun run perf:sharpness:assert` | Controlled-CDN flyer upgrade before landing |
| `bun run test:card-video` | Idle video search, thumbnail lookahead, deliberate hover, failed previews, offline, Save-Data, detail first frames, blocked autoplay, retry and rendition switches |
| `node tests/browser/run.mjs --script=tests/browser/galleryThumbnails.py` | Home thumbnail request limits, 404 fallback, manual retry and reconnect |
| `node tests/browser/run.mjs --script=tests/browser/partialImage.py` | A split JPEG visibly paints before the second half arrives, once per rendition |
| `node tests/browser/run.mjs --script=tests/browser/mediaParts.py` | Parallel PNG and sequential JPEG previews, animated GIF without `ImageDecoder`, [verified original reuse](request-lines.md#original-reuse) across tabs and modes, and session cleanup on a cold settings page. |

Measure image work at DPR 2. The sharpness probe must sample `.image-hero-flyer-image`, not the underlying detail layer.

`--fake-cdn` intercepts browser CDN requests; the optimizer still fetches on the server. Throttled fixture responses must delay fulfilment by payload size: CDP network emulation does not throttle a fulfilled response. Uncontrolled real-network sharpness runs report measurements without asserting the upgrade.
