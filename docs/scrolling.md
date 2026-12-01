# Scrolling

Scroll ownership, paging and image delivery. Transition mechanics are in [Transitions](transitions.md); flight details are in [Hero engine](hero.md).

## Scroll containers

The body is `overflow: hidden`. The page scroller is `<main class="app-scroller">` in `AppLayout`, reached through `getAppScroller()`.

Use `scrollAppToTop` / `scrollAppToElement`, not `window.scrollTo`. Scroller children use `min-h-full`, not `min-h-dvh`.

Visible scrollbars use `OverlayScrollbars` (`components/ScrollArea.tsx` and `lib/overlayScrollbar.ts`) with the `.os-theme-picpony` Material 3 theme. Native scrollbars are hidden from first paint so tracks float over content without reserving layout gutters or shifting width when overflow changes.

Thumb and hover-rail ink derive from the owned `--md-sys-color-on-surface-rgb` channels so contrast scales cleanly across every surface container elevation and palette. Desktop fine pointers use tiered capsule thumbs (5→8 px on primary page/detail scrollers, 4→7 px on compact overlays and panels, 4→6 px inside multiline fields) with `(hover: hover)` rail reveal, crisp `fastEffects` arrival and gentler `defaultEffects` auto-hide fade-out; touch devices render a 4 px scroll indicator with no hover track. Rounded shells, focus outlines, safe areas and inset popovers apply matching track clearances, and `clickScroll` reads `motionTier('scroll')` and `scaledMs(..., 'scroll')` live on every track click.

| Container | Mechanism |
| --- | --- |
| Page-level scroller and image-detail overlay | `ScrollArea` (`.main-scrollbar`, `.os-slot-page` / `.os-detail-slot`), floating pseudo-scrollbar, no gutter |
| Overlays, drawers, popovers, panels and tables | `ScrollArea` (`.popover-scrollbar`), floating pseudo-scrollbar with `overscroll-contain`, no gutter |
| Multiline fields (`Textarea`, `ChatComposer`) | `useOverlayScrollbar` mounted onto the enclosing `.m3-field` slot |
| HTML-injected rich text tables and `<pre>` blocks | `useRichTextScrollbars` (wrapper mode) |
| Horizontal chips or tabs | `.scrollbar-hide` with `scroll-fade-x` |

`ScrollArea` binds OverlayScrollbars with `elements.viewport = viewport` and mounts `.os-scrollbar` inside a non-scrolling sibling `.os-slot`, keeping React refs, `scrollTop`, `ScrollTimeline` sources and `data-app-scroll-container` selectors on the real scrolling element. Structural viewport overflow rules live in `app/globals.css` as direct non-inherited declarations rather than importing stock `overlayscrollbars.css` (whose inherited custom properties and `noContent` rule trigger whole-subtree style invalidations on `<main>`). Direct-child `ResizeObserver` updates, input refreshes and scrollbar pointer entry/press sync live viewport dimensions into OverlayScrollbars through `syncScrollbarGeometry()` so `--os-viewport-percent` and drag travel stay strictly proportional to the current total height across route changes, tab switches and async loads without invoking `update(true)`'s auto-hide resets. Covered galleries and active Hero transitions hide only the sibling `.os-scrollbar` tracks without toggling inherited properties on `<main>`. Default tracks sit at local `z-index: 5` (below sticky `z-10` headers such as `ColorPicker`'s preview dock), while page, detail and multiline-field tracks sit at `15` (strictly below `--z-route-crossfade`).

## Scroll ownership

`lib/scrollMemory.ts` mounts once as `RouteScrollMemory`. Every router push/replace passes `scroll: false`; every Link passes `scroll={false}`.

| Change | Owner and result |
| --- | --- |
| New pathname | Route memory starts at zero |
| Back / Forward | Restore that history entry's offset |
| Page turn | Pagination scrolls to its anchor using the distance-based law |
| Tab switch | `startTabTransition` / `TabPanesDriver` |
| Back / Forward between search queries | Search restores after the matching results render |
| Image detail | Hero owns the detail and its background handoff |

The route owner depends on pathname, not query changes. Search traversal is detected from the rendered entry rather than a racing `popstate` listener.

An overlay closes onto the background node's current offset, including deliberate sequence repositioning. A remounted page still restores its entry offset. When Back/Forward lands on a dynamic server route through `[data-route-fallback]` or `[data-page-loading]`, `RouteScrollMemory` suppresses saving the fallback's clamped zero offset and finishes restoring the saved offset as soon as the real content replaces the fallback (cancelling immediately on any user input). Direct comment/reply hash landings (`#reply-*`, `#comment-*`) align comfortably around the upper third of the viewport (`align: 'comfortable'`) rather than pinning to the top edge unless constrained by available scroll room.

Offsets use `window.navigation.currentEntry.key`, with the documented URL fallback. Do not merge private scroll keys into App Router's `history.state`. Next may retain an earlier scroll target even after a later `scroll: false`; its handler is not the app's restoration owner.

## Paging

- `Pagination` finds `[data-pagination-anchor]` through `closest()`; the marker must be an ancestor, not a sibling.
- An overlay's scrolling body also carries `data-app-scroll-container`. Modal and Sheet already supply it.
- Several pagers can share an enclosing anchor.
- Without `totalPages`, show only the current page and a possible next page.
- Retain rows during a page read with scoped `keepPrevious`; see [Data requests](data-requests.md#resource-snapshots).

Programmatic scrolling follows the square root of travel over the shared 360–1100 ms range, using the tab-strip response. Do not add a fixed-duration argument to `runScroll`. The off tier still positions immediately.

## Grid continuity

`StaggerGrid` is a sibling after its target grid and latches once per mount. Page turns and breakpoint reflows do not replay the entrance.

A cold load must not hide already painted SSR cards when the motion engine arrives. Decide engine availability once at mount and skip cascade when the route already owns entrance.

`FadeInImage` cross-fades its M3E loading placeholder (`MediaLoadingPlaceholder`) on the image's clock and removes it only after the slowest-speed watchdog, pausing its morph clock while off-screen or fading out. No visible card may become blank during a page turn.

## Tab offsets

Tab memory is keyed by pathname, tab-group position and tab name. Traversal retains it, a push clears that pathname, and a session change clears all tab offsets.

- Move the scroller only when the panel is effectively the page.
- Bounded `[data-tab-window-smooth-top]` consoles such as `/admin` do not snap or restore per-tab offsets; top-level section switches glide smoothly to `0` through `scrollAppToTop` (instant under the off tier and `applyInstantTabScroll`), while nested sub-tabs inside a pane keep the current offset.
- If shared chrome above the panel exceeds `TAB_SHARED_CHROME_PX` (64 dp), keep the offset except for the settled-height clamp.
- A panel-page tab with no remembered offset uses zero; it must not inherit the previous tab's bottom.
- Record the outgoing offset before React commits, including reactive switches reached through navigation.
- The off tier uses the same positioning rules. `applyInstantTabScroll` is only the pre-engine fallback.
- During transit the panel keeps `max(H_out, H_in)`; clamp against the settled height and hide the footer until the run settles.

## Image delivery and SSR

`COOKIE_KEYS.imageLine` mirrors the resolved image line, and `COOKIE_KEYS.galleryImageSize` / `COOKIE_KEYS.detailImageSize` mirror the device-local image size preferences. `ImageLineProvider` and `MediaSizeProvider` make server markup and the client's first attempt agree. Later retries read live policy; a stale cookie may cost one corrected attempt.

`lib/mediaSize.ts` owns the Derpibooru rendition selection rules, `IMAGE_QUALITY` (`82`) and semantic `MEDIA_SIZES` presets; `lib/mediaSizeStore.ts` owns the device-local gallery (`small` / `medium` default / `large`) and detail (`medium` / `large` default / `full`) size preferences exposed under `性能与加速`.

| Image | Delivery |
| --- | --- |
| Still gallery card (`small` / `medium`) | Raw Derpibooru rendition through the optimizer once (`q=82`), then the visitor's browser-direct line with backoff |
| Still gallery card (`large`) | Bypass optimizer and `_thumb=1`; direct `large` CDN rendition on the visitor's line |
| Animated gallery card | Bypass optimizer; `pickRendition` uses card width at up to 1.5× density, capped by `galleryImageSize` |
| Detail final (`medium` / `large` / `full`) | Original CDN rendition or original file (`shouldBypassImageOptimization()` returns `true`), never re-encoded through `/_next/image` |

Do not send line-wrapped open proxy URLs into Next's optimizer. `next.config.ts` restricts `localPatterns` to `/api/v1/media/**` (empty query), disables redirects (`maximumRedirects: 0`), caps `maximumResponseBody` at 15 MB, uses a single quality (`qualities: [82]`), and narrows widths to `imageSizes: [64, 128, 256, 384]` and `deviceSizes: [640, 960, 1280, 1920]`. `MASONRY_CARD_SIZES` comes from the actual drawer, gutters and column cap. Development bypasses optimization, so verify production too.

## Video cards

`ImageCardVideo` attaches its source near the viewport and keeps `preload="metadata"` with a `#t=0.1` still frame and Derpicdn `.gif` poster (`derpiVideoPosterUrl`). On coarse pointers, reduced/off motion tiers or Save-Data, `ImageCard` renders that `.gif` poster through `FadeInImage` with a play badge (falling back to `ImageCardVideo` only when no `thumb*.gif` derivative exists); fine pointers keep hover playback through `startCardVideoPreview`.

Video media (`.webm` / `.mp4`) uses the browser-direct attempts in `lib/imageLoader.ts`, skipping the image-only `cdn` (`wsrv.nl`) tier and stepping directly to `derpicdn.net` even under a forced `cdn` policy. Browsers without full WebM codec support (`supportsWebmVideo()` in `lib/videoFormat.ts`) or encountering codec decode/source errors fall back to Derpicdn's `.mp4` twin. Video elements never enter Next's image optimizer. Each retry mounts a fresh video element to clear its media error. A source change starts a new ladder; an offline failure holds its attempt until connectivity returns. The online listener also checks current connectivity so a quick reconnect cannot be missed. Only an exhausted ladder shows the card's retry control.

Frame readiness requires `readyState >= 2` without a media error, or a decoded poster when playback loading is deferred (for example iOS Low Power Mode). Load, can-play and seek events can reveal the frame; the load watchdog also checks the element before declaring a timeout. Metadata alone is not a decoded frame. Retrying clears the previous frame's readiness and shimmer state.

## Flight sharpness

The flight paints the card's decoded bitmap into a canvas. The underlying detail image is not the flight's resolution.

- Capture decoded pixels using `getMediaPixelSize`, not density-corrected `naturalWidth`.
- Launch from the available card frame. Do not wait for a sharper preflight source.
- A decoded still-image final may repaint the flyer upward in resolution through `repaintHeroFrame`; geometry remains based on `flight.base`.
- Do not upgrade an animated source to frame zero.
- `warmImageHeroSource` / `warmedDetailFrames` are for previous/next steps only.
- A slow final can leave the opening flight on the card bitmap until landing. Do not enlarge every gallery download to eliminate that short-lived limit.

## Verification

| Command | Checks |
| --- | --- |
| `bun run net:scroll` | No empty grid frame during paging |
| `bun run net:tabs` | Tab height, remembered offsets and first-visit zero |
| `bun run net:tabnav` | Tab → detail → Back |
| `bun run perf:pageturn` | No blank in-view card or late hiding of painted cards |
| `bun run perf:sharpness:assert` | Controlled-CDN flyer upgrade before landing |
| `bun run test:card-video` | Video frame readiness, media retries, offline recovery and hover playback |

Measure image work at DPR 2. The sharpness probe must sample `.image-hero-flyer-image`, not the underlying detail layer.

`--fake-cdn` intercepts browser CDN requests; the optimizer still fetches on the server. Throttled fixture responses must delay fulfilment by payload size: CDP network emulation does not throttle a fulfilled response. Uncontrolled real-network sharpness runs report measurements without asserting the upgrade.
