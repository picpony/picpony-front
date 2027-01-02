# Companions

Runtime rules for the mascot and desktop ponies. Source and licensing details belong to [asset provenance](../public/companions/ORIGIN.md).

## Loading and visibility

`CompanionHost` mounts after useful page paint. Companion code must not enter a route's initial document.

`CompanionRuntime` reads the account's selection; `PoniesRuntime`, its frame, stylesheet and catalogue wait for a non-empty selection. Latch loading per account so clearing the selection can fade out and undo can reuse the frame.

In `/settings`, `MascotSettings`, `PoniesSettings` and `AssistantSettings` render only once the backend reports the corresponding feature enabled (`GET /mascots` `enabled`, `GET /ponies` `enabled`, and `GET /me/assistant/runtime` `model_configured && quota.enabled`). When disabled in the admin console, each section stays hidden rather than showing a placeholder or unavailable banner.

`useCompanionPresence` owns visibility:

- `present`: the document is visible.
- `away`: a modal layer, open picture, lightbox, on-screen keyboard, standalone picture page, `/messages` or admin console covers the companions.
- Ordinary navigation and Hero flight are not reasons to recreate the companions.
- Away pauses ponies in place and fades the mascot. `isScreenQuiet` is for interruptions such as announcements, not companion chrome.

Shared bottom chrome (`TabNavBar` when the desktop drawer is hidden or not docked, `CartBar` and `SelectionBar`) publishes `--app-bottom-chrome` and `data-bottom-chrome` through the ref-counted `lib/bottomChrome.ts` registry. The mascot follows bottom-chrome arrival with the layout spring after the page handoff and leaves on FastEffects, using the page clock gated by the ambient setting. The pony layer always ends above the full band.

Keep the mascot at least 16 px above the visible [persistent footer](transitions.md#height-and-footer). `Mascot` uses `lib/mascot/footerFloor.ts` to measure overlap at the layout destination inside `#app-main`, not the moving footer transform. The local `--mascot-footer-floor` on `.lift` tracks scrolling 1:1 (`data-footer-tracking`), transitions on layout changes and persists through away fades.

Clip the hidden stage’s 16 px slide-down at the foot of `.lift` so it cannot lengthen the scroller. Leave the visible stage open for the bubble and collapse control. During docked sidebar resize, `[data-mascot-dock]` counter-translates on the drawer clock to follow the visible right edge while `useSidebarResize` holds `<main>` at the wider width.

## Mascot geometry and input

- Keep one stage box in both states. Animate the figure and collapse control inside it. Default desktop size is `medium` (`160 px`).
- Collapsed: centre the 44 px figure in a transparent 56 px target. Use the same silhouette shadow, hover lift, press and keyboard focus ring as the expanded figure. Do not draw a plate or ripple behind it.
- On the home route, place the collapsed target beside the live tab list (including unread badges) when there is room for a 4 px gap. Centre it vertically on the tabs, but from `md` keep at least the normal bottom inset so hiding the docked sidebar never lowers it. Otherwise, and whenever expanded, stay above the navigation. Cart and selection bars always reserve their full height.
- When expanding beside the tabs, lift immediately and let the figure grow after the shared handoff on the ambient clock. When collapsing, shrink before descending.
- Keep the collapse control (`IconButton variant="quiet" size="sm"`) mounted, fading and inert while collapsed. Expansion greetings wait for the figure's transition, bounded by the motion watchdog. Cancel the greeting if the mascot collapses or leaves before the transition finishes.
- Expanded hit testing follows `clip-path: path()` on the character outline. Transparent margins belong to the page.
- Outline expansion is 3 px for a mouse and 8 px for touch; use an ellipse while unavailable.
- Keep the collapse control's touch target 4 px clear of the character using `shapeLift`; the hit box has priority where they overlap.
- Hover exit uses `HOVER_GRACE_MS` so gaps within the outline do not restart the greeting.
- The collapse control remains visible for touch and steps aside while the bubble supplies its own close action.

`GET /api/v1/mascots` returns a precomputed run-length `shape` (`{ w, h, rows }`, 96-cell grid, alpha ≥ 48, EXIF-oriented, first animation frame) for backend-hosted mascot uploads. `lib/api/mascot.ts` validates it with `parseMascotShape`, `shapePath` builds the `clip-path` outline, and `shapeHead` supplies the bubble anchor. When a mascot omits `shape`, `Mascot` falls back to the default ellipse outline.

## Mascot motion and speech

Each transform owns a block box: `.pose`, `.squash`, `.react`. Inline spans do not visibly transform.

The press squashes about the feet on FastSpatial and grounds the hover lift. Use pointer events; touch waits for the tap timeout and quick taps retain `MIN_PRESS_MS`. The hop follows release. Turning ambient motion off cancels an in-flight hop and suppresses the transformed hover and press poses without hiding the hold countdown. Do not add an idle breathing loop.

Speech rules:

- One utterance at a time; the outgoing bubble leaves on FastEffects before the next arrives.
- Hover greets once per visit and cannot replace an open tip. Tap requests another tip.
- Position over the head, within the scroller: 16 px clear of its left edge, no farther right than the art, bubble foot 14 px above the head.
- Avoid the collapse control while keeping the tail on the head.
- Hold for 1.5 s, or Space, to open `彩彩 AI`. Show the countdown after 350 ms.
- Releasing after the countdown appears cancels the hold; it must not become a tip or hop. The meter retains its value while fading.

Use the elevation filter tokens for alpha-shaped silhouettes and bubble tails. Do not apply a box shadow to transparent art margins.

## Desktop pony frame

The original Browser Ponies engine runs in the sandboxed opaque-origin `/companions/ponies-frame` document (`app/companions/ponies-frame/route.ts` and `public/companions/ponies-frame.js`).

Use the exact `path` from `GET /ponies` for preview and featured-order lookups. A catalogue path is a single directory name of at most 64 ASCII letters, digits, underscores, hyphens or dots. No leading dot or consecutive dots are allowed.

| Concern | Contract |
| --- | --- |
| Sandbox and CSP | Keep `sandbox="allow-scripts"` without `allow-same-origin`; deliver CSP through an HTTP response header naming the explicit request origin rather than a `<meta>` `'self'` policy, which Firefox 115+ and Safari 16.4+ reject on opaque origins |
| Frame scheme | Keep `color-scheme: light` on the iframe so its canvas stays transparent |
| Layer geometry | Follow the content-area box; `z-companions` stays below page chrome |
| Frame geometry | Keep the frame window-sized; send a stage resize after two stable frames |
| Selection | Apply a configuration diff; retained ponies continue where they are |
| Pause | Keep independent `away` and keyboard-focus reasons; queue changes while held |
| Teardown | Hidden document, leaving the standard tier, or account change |
| Empty selection | Keep the frame for `EMPTY_GRACE_MS` so clear and undo retain continuity |
| Return | A pony returning within one minute reuses its saved position |

Do not resize the iframe on each drawer-animation frame. Ponies move with the content area's leading edge; out-of-stage ponies return into bounds.

### Input and feedback

`usePonyControls` hit-tests untransformed sprite bounds for fine pointers. Where sprites overlap, the lowest feet take precedence, matching the engine’s stacking order. A pointer press anchors the engine’s relative movement. Travel beyond 8 px starts a drag; release after a drag or cancellation must not request speech. Coarse pointers leave the page interactive. Keyboard focus pauses the engine; the arrow keys move the focused pony, Enter or Space requests speech, and Escape releases focus.

Keep one bubble per speaker. Announce requested speech in the host, not spontaneous lines. Bubbles follow their sprite after rect reads, stay 8 px inside the stage, reflow on stage changes and retain their side while it fits.

The `theme` message supplies the container, ink, corner, silhouette and bubble shadows, explicit font longhands (`fontStyle`, `fontWeight`, `fontSize`, `lineHeight`, `fontFamily`) and the resolved fast `ambient` spatial and effects springs. Application CSS does not reach the frame. Do not use the computed `font` shorthand: Firefox returns an empty string on hidden probes.

### Settings

`暂时隐藏桌面小马` pauses the frame in place without changing the selection. Release this temporary hold on `显示桌面小马`, leaving the `个性化` tab, account change or section teardown. Other holds remain independent. After applying queued edits, report sprite bounds once even for stationary ponies so restored controls can take input immediately.

Debounce a sequence of edits and keep the draft until the resource publishes the saved selection. Keep save feedback separate from the current ambient-motion or lineup hint. Each filled slot removes its pony directly. `只看已选` follows lineup order, including during search. `PresenceList` owns placement, removal and focus transfer for both grids; changing the filter or page replaces the results without animating a batch removal.

The chooser pages in place. Reserve a full grid for multi-page results at each column count, including the last page. Keep a short last grid in view without scrolling the settings screen. Single-page results use their natural row count. The shared tooltip reveals the full name on hover, keyboard focus or a touch hold without changing the selection.

## Verification

Run `bun run check`. Focused coverage includes `tests/unit/mascotFooterFloor.test.mjs`, `tests/unit/mascotPreferences.test.mjs`, `tests/unit/mascotShape.test.mjs`, `tests/unit/poniesStage.test.mjs` and `tests/unit/ponyChooser.test.mjs`.

After `bun run build`, run `node tests/browser/run.mjs --script=tests/browser/desktopPonies.py` to check mouse, keyboard, touch and motion tiers with local fixtures. Use the [motion system](motion-system.md) for spring roles and watchdogs.
