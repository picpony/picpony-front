# Surfaces

Shape, elevation, stacking and interaction layers. Colour-role assignments are in [Colour](colour.md); component APIs are in [Primitives](primitives.md).

## Shape

Use the role's token. The radius scale is 0 / 4 / 8 / 12 / 16 / 20 / 28 / 32 / 48 dp.

| Role | Utility | Radius |
| --- | --- | --- |
| Button, FAB, avatar, circular icon control | `rounded-full` | Capsule/circle |
| Count badge, search field | `rounded-full` | Capsule |
| Card, section, palette tile, hovered square icon control | `rounded-md` | 12 dp |
| Chip, form field, compact setting, code slot, editor | `rounded-sm` | 8 dp on all four corners |
| Tab state shape, top corners | `rounded-t-md` | 12 dp |
| Badge, inline code, grouped seam | `rounded-xs` | 4 dp |
| Snackbar and plain tooltip | `rounded-xs` | 4 dp |
| Command menu and detached popover | `rounded-lg` | 16 dp |
| Attached list | `rounded-md` or trigger cap | 12 dp (pill: half the trigger height) outside, flush against the control |
| Modal drawer, trailing corners | `rounded-r-lg` | 16 dp |
| Dialog, sheet, large media | `rounded-2xl` | 28 dp |
| Gallery tile and chat row | `rounded-lg` | 16 dp |
| Profile banner outside [compact columns](layout.md#page-rhythm) | `rounded-3xl` | 32 dp |

A docked drawer has no rounded docking edge. Use explicit steps rather than bare `rounded`. Skeletons inherit the replaced object's radius. Keep the Hero target radius consistent with `HERO_TARGET_RADIUS_PX`.

A grouped run takes `rounded-lg` on its outer ends and `rounded-xs` on every internal seam. Lists use `.m3-row` and [drawer navigation](layout.md#navigation-geometry) uses `.sidebar-run`. A later live row takes a seam even across any number of pinned leavers. A hidden table header does not count. Chrome 111+ matches the last end with a positional `of` selector. An `@supports not selector(:nth-child(1 of .a))` fallback in `app/globals.css` preserves those corners on Chrome 109–110.

`/about`'s plate is a large media block that opens such a run, and takes the run's `rounded-lg` instead of the media corner above — the column reads as one block. A card inside a run takes `radius="row"` and drops its own 12 dp corner; the run supplies the rest.

### Nested surfaces

For nearby nested corners, use `inner = outer - gap`; do not give an inset object the outer radius again. This applies to tight insets, not unrelated corners separated by broad content spacing.

A centred pill within a pill is concentric at any size. Give the resting pill a real half-height radius (20 / 24 / 28 dp), not an oversized radius. When the contact corners narrow, CSS would otherwise rescale the opposite arc. Keep the free arc exactly as it was and mirror it on the free end of the list.

`Popover` relates a list to its trigger through placement, movement and the adjoining corners. Keep the keyboard ring on the control.

| Part | Commands | Form or toolbar options | Standalone search |
| --- | --- | --- | --- |
| Variant | `menu` | `field` | `search` |
| Gap to trigger | 8 dp | 0 dp | 0 dp |
| Panel radius | 16 dp | 12 dp outside (pill: 20 dp), flush contact | 24 / 28 dp outside, flush contact |
| Panel inset | 8 dp | 6 dp all around for `Select` | 8 dp |
| Row minimum | 40 dp | 40 dp compact, 44 dp regular | 56 dp |

Apply the [touch target floor](layout.md#touch-targets) to commands and triggers. Listbox rows use [content-based minima](layout.md#dense-rows-and-chat-composer) for all pointers. Anchor to the visible control, not its description. Match the width and leading edge. Tighten the trigger’s contact corners to 4 dp. The list meets them with a straight edge and backs their two cut-outs with its own fill so the page cannot show through. Mirror the arrangement when flipping above. Use the same [opaque surface tone](colour.md#surface-and-media-roles) for the moving fill and the joint. Keep the clip transparent and the far-end radii constant. The focus ring stays inside the combobox even after the menu closes.

While open, the trigger and attached list cast one continuous shadow. Match the trigger’s exposed corners and keep the shadow off the joint, the field face and the focus ring. Paint the first 4 dp of the list on the stationary panel. Meet the moving backing and split both shadows halfway inside this band so rounding cannot move the edge over the trigger. Opening above changes the contact edge, not the light direction. A list clamped out of alignment casts on all four sides without elevating the trigger. Commands may use `matchAnchorWidth={false}`.

Keep the inset outside the scroller. The distance from the last highlight to the outer edge equals its two side gutters. Use 6–8 dp inside the row, separately from this inset. All option corners are 4 dp except the two facing the free end of the panel: the last row’s bottom corners below the field, the first row’s top corners above it. Those two match the viewport cap (8 dp for a field, or the capsule radius minus its inset for a pill). Apply the same rule to a single option. Hover, ripple, selection and the keyboard cursor share the row’s outline.

Measure wrapped rows at their final width. A list with hidden options keeps an overlay thumb visible, including on touch. In a pill list, end the track where the exposed corner starts to curve. Leave room for the thumb to travel even when only one row fits. Reveal it with the rows, never by scaling the labels or changing the scroll position. Clip at the fixed seam and the moving free edge separately. The options and thumb move together from the seam without crossing over the trigger, mirrored when the list opens above. See [component motion](../motion.md#surfaces-and-layout). `inset={false}` is only for custom surfaces such as the emoji picker.

Search rows use 12 dp inline padding, a 24 dp leading slot and 12 dp gap to align with the field. Keep recent searches, previous suggestions during refresh and height-following replacement in the same search panel.

### Specification and project refinements

[Material Web select](https://github.com/material-components/material-web/blob/main/select/internal/select.ts) aligns the start edge of the menu with the end edge of its anchor. [Compose exposed menus](https://android.googlesource.com/platform/frameworks/support/+/androidx-main/compose/material3/material3/src/commonMain/kotlin/androidx/compose/material3/ExposedDropdownMenu.kt) try the bottom edge first, then the top. These are field lists, not floating [command menus](https://m3.material.io/components/menus/guidelines).

Follow `FilledAutocompleteTokens.ContainerColor` for the field, `MenuTokens.ContainerColor` for the list, and `ListTokens.ItemSelectedContainerColor` for the chosen row. Use `MenuTokens.ContainerElevation` (level 2) without a stroke. PicPony softens the shadow to 76% strength for choice lists and suggestions, leaving the fill and text opaque.

A comparison uses the grouping cues of [segmented lists](https://m3.material.io/components/lists/specs). PicPony uses the field radius (8 dp) outside the pair, with 4 dp corners facing the 2 dp gap. Keep separate focus rings and target areas.

For a specification claim, consult the [Compose Material 3 token sources](https://android.googlesource.com/platform/frameworks/support/+/refs/heads/androidx-main/compose/material3/material3/src/commonMain/kotlin/androidx/compose/material3/tokens/) and name the relevant component token. The repository's recorded refinement governs local implementation.

### Chat content

Chat messages are text-width rows with 16 dp outer corners, 4 dp grouped seams and 2 dp gaps within a turn.

Direct messages use the plain model in `app/messages/messageText.ts`: preserve breaks, linkify URLs and render emoji tokens. Do not parse direct messages as BBCode or Markdown. A notification's body is Markdown (`NotificationBody`), with the same linkifier run as a remark plugin so bare in-app paths stay links.

Shared pictures, folders and privacy spaces render as attachment cards without a second bubble fill. One to three standalone emoji also use attachment treatment. Keep the shared wire format in `encodeShare` / `parseShare`.

A reply that is prose rather than a message passes `plain` to `ChatBubble`: no fill, no padding, no corner seams, and the column keeps its full width, because nothing is being held inside a shape. The `彩彩 AI` panel answers this way — only the visitor's own lines are bubbles. The speaker's side and the run spacing still apply.

## Elevation

Use `shadow-e1` through `shadow-e5`. Tone provides the first depth cue; ordinary controls and cards have no rest or hover shadow, including `Card variant="elevated"`.

| Floating surface | Level |
| --- | --- |
| Modal bottom sheet, plain tooltip | `e1` |
| Choice lists and suggestions | `e2`, softened |
| Command menu, ordinary popover, floating navigation, collapsed mascot | `e2` |
| Dialog, FAB, snackbar | `e3` |

Keyboard rings and crop masks use box-shadow without being elevation; do not remove them as decorative shadows.

A popover is a clipping frame around an inner scroller. Keep its insets outside scrolling content and return that inner scroller from `PopoverHandle`. Reveal rows using layout offsets, not transformed bounding rects.

The light elevation ladder keeps alpha constant while geometry changes. The dark ladder intentionally increases key and ambient alpha; preserve the token policy in `app/globals.css`.

Alpha-shaped surfaces use filter elevation: `--md-sys-elevation-filter-2` for bubble tails and `--md-sys-elevation-drop-2` / `-3` for mascot silhouettes. Restrict filters to small, infrequently changing surfaces.

## Stacking order

Application layers use the `--z-*` utilities from `app/globals.css`, such as `z-christmas-ambience`, `z-dialog`, `z-popover` and `z-toast`. Do not add raw application z-index values.

`--z-christmas-ambience` (`0`, `z-christmas-ambience`) mounts first inside the content host directly above its `bg-surface` and strictly beneath `<ScrollArea>` and all page content, scrollbars, `--z-route-crossfade` (`20`), `--z-companions` (`25`), `--z-page-chrome` (`30`) and every interactive overlay so non-interactive seasonal snowfall (`pointer-events: none`, `aria-hidden="true"`) drifts naturally across the full content backdrop while staying cleanly behind cards, artwork and prose.

An attached list anchored in the page uses `z-page-list`, above page controls but below the app bar. Keep that layer while the list exits, even if the trigger scrolls out of sight. A list inside a modal still uses `z-popover` above its owner.

Children inside one component may use small local integers; they are not members of the global layer scale.

## State layers

Use `state-layer` with `data-ripple`, not per-control hover colours.

| State | Alpha |
| --- | --- |
| Hover | 0.08 |
| Focus | 0.10 |
| Pressed (static / off-motion fallback) | 0.10 |
| Press ripple (`--md-sys-ripple-opacity`) | 0.14 light / 0.18 dark |
| Dragged | 0.16 |

Hover requires `(hover: hover)`; keyboard focus does not. Selection controls (`Checkbox`, `Radio`, `ToggleSwitch`) use named groups and their own 40 dp circular state layers with centred press ripples across the full label. A switch scales its disc concentrically in a fixed 28 dp box: 16 dp off, 24 dp on and 28 dp pressed. Dock that box at the inside border, not at a fixed offset from the centre: fractional zoom snaps the border to device pixels. Leave the check at 16 dp. No size rebound on a held press. Keep disabled ripple hosts mounted; the delegated gate checks native and ARIA-disabled state. When motion is enabled, `[data-ripple]` controls omit the flat `:active::before` flash so the expanding wave carries pressed feedback cleanly (and touch scroll detection is never pre-empted by a frame-0 tint); the off-motion tier restores the 0.10 flat pressed state layer.

Ripple paints a soft-feathered radial wave (`radial-gradient`, `--ripple-core`) at `z-index: -1` beside `state-layer::before` inside an isolated host (`[data-ripple]` / `[data-ripple-host]`), keeping labels, glyphs and avatars crisp above the wave while preserving `-z-10` miniature faces (`PaletteTileFace`) beneath it. The uniform inner core expands from a proportional droplet (`0.12–0.20` scaled smoothly by cover radius) to the host's bounding half-diagonal (`+ 2 px`, covering M3E press-morphed corners during long press) plus a `12–56 px` feathered rim on a fast-launch decelerating curve (`cubic-bezier(0.2, 0.8, 0.4, 1)`, 240–380 ms by cover radius, 75 ms linear fade-in), holds at `--md-sys-ripple-opacity` while pressed (including keyboard `Enter` / `Space` activation), then dissolves on `cubic-bezier(0.4, 0, 0.2, 1)` over 220 ms (140 ms on scroll cancel), freezing its resolved contact-time `color` read from the host before insertion so a quick tap neither forces a synchronous reflow nor snaps mid-spread. Selection controls mark `data-ripple-own` so nested containers never double-fire ripples.

Press-wave colour follows one rule: any control carrying colour within its ripple area — whether an active/filled container, a predicted coloured triggered state, a coloured indicator/border, or coloured text/icon — tints its press wave with a vivid role ink (not low-chroma Tone-10/90 `on-*-container` text ink); only purely neutral controls stay on neutral grey (`on-surface` / `on-surface-variant`).

- `primary` / `primary-container` / `chip-selected` / brand indicators: `Button` / `IconButton` `filled`, active `Pagination` pages and `IconButton variant="on-primary"` keep `on-primary` (`ripple-on-primary` on the app bar); `Button variant="accent"`, dragging `DropZone`, inactive `Pagination` pages, `underline` tabs, `filter` `Chip`s (both selected and unselected) and selection controls (`Checkbox`, `Radio`, `ToggleSwitch`) use `ripple-primary` (`primary-ink`).
- `secondary-container` (both active/selected and predicted unselected states): `Button` / `IconButton` `tonal`, `IconButton` `secondary` toggles and hovered `quiet`, hovered collapsed `Mascot`, `SidebarNav` links, `pill` / `rail` tabs, `Select` options, `ContactList` / `HistoryDialog` rows, `DetailLayoutSection` / `PoniesSettings` choices, `ColorPicker` mode tiles, toggle/panel editor toolbar buttons and `on-container` controls inside `secondary-container` use `ripple-secondary` (`secondary-ink`).
- Accent, semantic, categorical, media and palette tiles: `Button variant="tertiary"` and `selectedTone="tertiary"` `IconButton` toggles (both selected and unselected) use `ripple-tertiary`; `danger` / `success` / `warning` / `on-fill` filled buttons keep `on-fill` text and use `scrim` for the state layer and wave to preserve contrast; `danger-text` / `danger-quiet` controls, destructive `Menu` items, invalid `DropZone`, semantic `Chip`s and `on-container` controls in `warning-container` use `ripple-error` / `ripple-success` / `ripple-warning` (or `currentColor` where text already carries that role); categorical and badge chips keep their paired `currentColor`; media overlays use `ripple-on-media`; palette tiles use their own primary bar pair via `tileRippleStyle`.
- Purely neutral controls (default neutral grey): `surface` / `text` buttons, non-toggle `standard` / `outlined` and resting/touch `quiet` icon buttons, non-href `SidebarNav` actions, one-shot editor toolbar buttons, neutral unfilled `assist` / `input` chips, normal `Menu` items, `DropZone` (`idle` / `filled`), cards, list/suggestion rows, select triggers, pager arrows and resting/touch collapsed `Mascot`.

`[data-ripple]` resets `--ripple-color` in `@layer base` so a parent tint never leaks into a nested control.

A roving keyboard cursor uses `state-layer-active`. Its old and new rows change immediately, without fading a trail. Committed selection uses `secondary-container`; selected chips use the dedicated `chip-selected` pair.

## Verification

Run `bun run check` and inspect changed CSS in the built output. For ripple changes use `bun run perf:ripple`; overlays also require `bun run test:overlays`.

Check nested corners, scrolling panel insets, disabled input, keyboard cursor and forced colours in the relevant primitives.
