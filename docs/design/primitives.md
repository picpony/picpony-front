# Primitives

Compose the existing components; do not copy their class strings or interaction logic into pages. Paths below are relative to the repository root.

## Selection index

### Fields and choices

| Need | Use |
| --- | --- |
| Button | `components/Button.tsx`; commands default to `type="button"` |
| Navigation action | `ButtonLink`; renders a link with the shared button slots and `scroll={false}` |
| Text field / textarea | `Input`, `Textarea`, `Field` from `components/Input.tsx` |
| Search or filter | `SearchInput`: 40 dp `filter` by default, field-height standalone `search` |
| Colour value | `Input` with the `ColorSwatch` trailing action; `ColorPicker` keeps the system palette tools |
| Theme selection | `PaletteSwatches`, `ColorPicker`, `ImagePalettePicker` |
| Checkbox / radio | `Checkbox`, `Radio` |
| Slider / ordered range | `Slider` / `RangeSlider`; `DateRangeSlider` adapts calendar dates |
| One-time code | `CodeInput` |
| On/off setting | `ToggleSwitch`; `layout="row"` in a settings list |
| Value dropdown | `Select`; `label` adds the same floating caption as a text field |
| Text suggestions | `useCombobox` with `Popover` and `suggestionRow` |
| Selection tick | `CheckGlyph` |
| File drop | `DropZone` with `accept` and rejection handling |

### Surfaces and navigation

| Need | Use |
| --- | --- |
| Card / section | `Card`; `interactive` renders a button, `as="a"` an anchor |
| Scrollable region | `ScrollArea` (`components/ScrollArea.tsx`); `useOverlayScrollbar` / `useRichTextScrollbars` in `lib/overlayScrollbar.ts` for existing field shells and HTML rich text |
| Command menu | `Menu` |
| Floating panel | `Popover` |
| Dialog | `Modal`; actions use its `footer` |
| Bottom sheet | `Sheet`; `onExited` for work after departure |
| Full-height docked surface | `SidePanel` |
| Confirm / one-value prompt | `useConfirm` / `usePrompt`; `rows: 1` uses Input and Enter confirms |
| Tabs | `Tabs` with `underline`, `pill` or `rail`; `TabPanes` / `TabPane` for content |
| Section heading | `SectionHeading`; `level="group"` for subgroups, `aside` for counts |
| Icon-only control | `IconButton` |
| Tooltip | Automatic on IconButton; `useTooltip` elsewhere |
| Hover-revealed caption/control | `hover-reveal` under its group |
| Account-required screen | `SignInRequired` after session readiness |
| Overlay behaviour | `lib/overlay.ts`; history through `useHistoryLayer` |

### Status, lists and media

| Need | Use |
| --- | --- |
| Tag control | `Chip` |
| Text/status mark | `Badge`; `tone="media"` over a photograph |
| Earned badge | `UserBadge`, `BadgeWall`, `BadgeEquipDialog`; parsing in `lib/userBadges.ts` |
| Thumbnail corner mark | `MediaBadge`; `corner` owns position and concentric shape |
| Unread count / user role | `CountBadge` / `RoleBadge` |
| Image collection | `MasonryGrid` and `ImageGridSkeleton` |
| Image batch selection | `MasonryGrid selection` |
| Empty / failed state | `EmptyState` / `ErrorRetry` with the same enclosure as `PageLoadingIndicator` |
| Route fallback | `PageFallback` from `components/ImageDetailSlot.tsx` with `PageLoadingIndicator` |
| Loading indicator | `LoadingIndicator`, `MediaLoadingPlaceholder`, `PageLoadingIndicator` (`components/LoadingIndicator.tsx`) |
| Loading shapes | `Skeleton`, `SkeletonCircle`, row/grid-specific skeletons |
| Progress value | `ProgressBar` |
| Time-series chart | `StatChart`; token-based SVG with a stable exact-value readout |
| Action progress | `Spinner` or the button's loading state |
| Record table | `DataTable` |
| List entries added/removed | `PresenceList`; one departing block uses `PresenceBlock` |
| Content height | `FollowHeight`; replacement content uses the existing `SizeSwap` |
| Expand/collapse | `Collapse` |
| Directional content swap | `SwapContent` |
| Horizontal row edge fade | `useScrollFade` |
| Chat message / jump to latest | `ChatBubble` / `ChatJump` |
| Reply context above an editor | `ReplyQuote`, with the same dismiss action for posts and picture comments |
| Avatar | `Avatar` |
| Floating batch/cart actions | `SelectionBar` / `CartBar` |
| Transient status | `showToast`; `action` supplies its interactive part |

### Shared operations

| Need | Use |
| --- | --- |
| Copy text / random ID / clamp | `copyText`, `randomId`, `clamp` / `clamp01` in `lib/utils.ts` |
| Share link | `createShareLink` in `lib/api/share.ts`; long-link fallback |
| Share to a contact | `useShareToContact`; render its `shareDialog` once |
| User lookup | `useUserSearch` |
| Tag subscription | `SubscribeButton`; addresses through `subscriptionHref` |
| Session rendering | `useSession`; gate login prompts on `ready` |
| Event-time session read / checked update | `readUserInfo`, `readToken`, `updateUserInfo` |
| Date/time / current clock | `lib/format.ts`; `useNow()` for relative time |
| Day grouping | `beijingDateKey`, not the displayed day label |
| Exact / signed count | `formatExactCount` / `formatSignedCount` |
| Admin numeric field | `figureText` / `figureField`; absent means `—` or empty |
| Error detail and retry | `apiErrorMessage`, `isRetryable`, `isNotFound` |
| Gender/race values | `lib/profileFields.ts` |
| Asset/avatar URL | `getAssetUrl` / `getAvatarUrl` |
| Admin API | Named adapter exports, or `* as adminApi from '@/lib/api/admin'` in admin panels |
| Scroll to content | `scrollAppToTop` / `scrollAppToElement` |
| Motion | Existing spring APIs; [Component motion](../motion.md) |
| General mount entrance | `Reveal`, subject to the restrictions below |

Do not use browser confirm/prompt, naked clipboard writes, secure-context-only UUID generation or copied option lists.

## Buttons, icons and semantics

Button variants are `filled`, `tonal`, `surface`, `accent`, `tertiary`, `text`, `on-container`, `on-fill`, `danger`, `danger-text`, `success` and `warning`. Semantic fills use the shared `*-fill` pairs. There is no outlined Button variant; secondary actions use the existing tonal/surface/text choices.

`ButtonLink` shares Button's icon slots, responsive labels, inner ripple host and pressed shape. Pass icons through `icon` / `trailingIcon`; do not copy the button recipe onto navigation links. External links retain their `target` / `rel` and use `prefetch={false}`. Text links in prose keep the prose-link treatment.

`Button variant="on-container"` (and `IconButton variant="on-container"`) inherits the enclosing tinted container's paired `on-*-container` ink (such as `warning-container` or `secondary-container`) for label, glyph, state layer and ripple. `Button variant="on-fill"` supplies snackbar actions with `on-fill` ink and an inset contrasting focus ring. Do not override a text button's colour at the call site.

IconButton owns its glyph size and tooltip:

- `media` over a photograph; `on-primary` on the app bar.
- `quiet` for pinned page controls: neutral circle at rest, tonal square under a pointer.
- `outlined` remains available for an off toggle.
- `dismiss` supplies dismissal rotation.
- `shape="square"` responds to an enclosing frame.
- `toggle` reports both true and false `aria-pressed`; its accessible label stays stable. `selected` alone is visual state.
- Corner morphs use DefaultEffects, rotation FastSpatial and material FastEffects through `transition-button` (shared with Button and ButtonLink).

Pressed corners take precedence over hover and remain unchanged when a held pointer leaves or re-enters. `quiet` morphs to 12 dp at 32 / 40 dp and 16 dp at 56 dp under hover; pressed IconButton uses 8 dp at its 32 / 40 dp steps and 12 dp at 56 dp. An explicit corner class suppresses both hover and pressed shape changes, including for `quiet`.

`responsiveLabel` collapses only with an icon in a [compact column](layout.md#page-rhythm). Keep its accessible name and show the shared tooltip only while the label is hidden. Do not remount the button at a breakpoint.

A loading Button/IconButton keeps its footprint, material and focus. It uses `aria-disabled`, `aria-busy` and blocked activation; native `disabled` is for unavailable controls. Loading wins when both props are set. Spinners inherit the intended ink without moving the label.

Spinner takes `tone="primary"`, `"on-primary"` or `"inherit"`. Its primary ink is `primary-ink`, not the pale primary fill, and its optional `track` renders only for `tone="primary"` (`secondary-container`).

Use `ICON` for standalone icons. Button and Badge size their own icon slots. Delete uses `MdDeleteOutline`; repeated row deletes use `danger-quiet`. Navigation rows use the outlined glyph at rest and the filled glyph on the active row (`MdOutlineHome` / `MdHome`). Pick a pair whose paths actually differ: `storefront`, `edit_note` and `rss_feed` are ink-identical in both Material Icons sets, and the magnifier has no filled form.

Never nest interactive elements. Spoiler toggles, retry buttons and drop-zone targets are siblings of the primary link/control. A pointer convenience handler still needs a real keyboard control.

DropZone sends rejected types to `onReject`, or to `onFile` for caller validation when no rejection handler exists. It must not silently discard the drop. Its filled state is quiet; brand material is reserved for dragging.

Name a section from its visible heading with `aria-labelledby`. When `SectionHeading` has actions, put the naming ID on the text span; its own ID belongs to the wrapper.

## Fields

| Role | Treatment |
| --- | --- |
| Text / multiline value | `Input` / `Textarea`, filled field with floating caption; multiline values keep a dedicated text viewport |
| Labelled choice | `Select` follows `h-field`; `size="sm"` gives filters a compact 48 dp caption and value stack |
| Immediate search/filter input | Unlabelled, filled |
| Standalone search | Pill, 48 dp below `sm`, 56 dp otherwise |
| Dense filter | Unlabelled 40 dp; one 32 dp trailing action |

Choose the control by task. A draft value (including a model, tag, or numeric condition) is a form field. A query is `SearchInput`. An immediate setting already named by its row is a compact `Select` with `aria-label`, not a second floating label. A checkbox, radio or switch keeps its own native selection semantics. See [Layout](layout.md#control-heights) and [Surfaces](surfaces.md#shape).

- `Input`, `Textarea` and labelled `Select` render `FieldShell` from `components/Field.tsx`. Pass `label`, `helper`, `error`, `required` and `fieldWidth` to the control. Do not hand-build captions or error paragraphs beside it. Standalone `Field` is for compound groups such as `CodeInput`.
- The caption floats on focus, while open or when filled. A selected empty-string option counts as a value. Pass a shared `shellRef` to `Input` or `SearchInput` and use it for the `Popover` anchor. The list opens flush with the control, not the helper. A descending list may temporarily cover the description; keep its accessible association and layout intact.
- For a field that moves when a sibling expands, mark the enclosing group with `data-list-layout`. An open `Popover` observes its size to keep the list attached, including in browsers without CSS anchor positioning.
- `useFieldControl` preserves external description IDs and associates the message row with its control. Errors replace the hint, set `aria-invalid` and take precedence over the focused colour. An over-limit count marks the field invalid. A read-only field remains legible; locked suggestion fields cannot open or commit a choice.
- Use `Input type="date"` for a form date, including birthdays. The empty date hint is localised where native segments can be hidden; the platform still owns the calendar and editing. A date filter in a toolbar may offer a picker button.
- Trailing actions participate in flow, reserving only their actual width.
- Inset is derived from field and control heights. Only the primary action in a search slot gets a filled container.
- Small typed fields use 16 px text under coarse pointers to prevent iOS focus zoom. Do not disable browser zoom instead.
- Password fields use the shared visibility toggle, with the duplicate native eye suppressed.
- A labelled `Textarea` starts below the fixed caption. For multiple rows, leave 4 dp above the scroll viewport and 8 dp below it. Use margins, not scrollable padding. Clicking the caption focuses the editor.
- A form `Select` keeps its label outside the button. Use `shortLabel` for a concise selected name and `label` for the full menu text. Duplicate short names fall back to full labels. A narrow filter menu may display the short name and `supporting` text, keeping the complete accessible name. Unlabelled triggers reserve their widest option.
- `Select` uses the native button click to toggle its list. A press only gives feedback; a drag away or a scroll must not open a preview. Keep keyboard and assistive activation independent of pointer events. Hover never changes the option Enter will commit.
- `Field` places the hint or error and optional character count 4 dp below the surface, aligned to the field inset. Omit the row when empty.
- Code slots form one Tab stop. Enter at the first empty digit or the last when full. Arrow keys move within the editable prefix. Tab and Shift+Tab leave the group even while correcting a digit. Code slots and the rich-text editor share `.m3-field-surface` with the form family. Keep one name and description for the code group; expose the invalid state on its six inputs. The editor toolbar remains above the body, not underneath a floating label.
- `useCombobox` owns keyboard handling, IME composition and the disabled gate. Pass `disabled` to the hook when input is locked and render the list from `box.isOpen` alone. Do not preselect a suggestion and turn Enter into a pick. Enter confirms a highlighted option. Tab in either direction must not navigate, clear history or submit a command. Only a local draft completion (such as adding a draft tag) may opt into forward Tab with `completeOnTab`.

Only the caption moves. The caret, value, arrow and bounds stay fixed. Resting fields have no stroke. See [Colour / Focus](colour.md#focus) for active and invalid states. Run `bun run test:fields` and `node tests/browser/run.mjs --pickers` after building.

### Search toolbar

Keep toolbars at 40 dp. A filter search and its adjacent sort trigger are pills; let the search take the flexible space, not the sort label. `SearchInput` owns clear, focus return and the search glyph. `variant="search"` selects the standalone bar. Escape dismisses open suggestions before clearing the query and does not interrupt an IME. Ellipsize a long, unfocused query. Restore native scrolling on focus without modifying the value.

The toolbar stays between the query and results in all states. In advanced search, use a named group for each comparison. The inline label targets its number. Pair an 80 dp `Select` and flexible `Input` in `.m3-field-pair`, each with its own focus, hover and accessible name. The menu matches just the operator, and changing it preserves the number. The three categorical choices occupy one row.

A blank numeric filter is unset. Normalize full-width digits and a typographic minus. A lone minus may remain during editing; show the error on blur. Block invalid drafts rather than silently dropping an invalid condition. Clearing also resets the comparison operator. Applied chips share one scrolling row and enter or leave with `Collapse`. Show the total beside the row only when it overflows. Fade clipped chips individually. Their remove actions wait until the label is visible; keyboard focus reveals the entire chip.

Show shortcuts on the search start screen. On text results, place the `快捷标签` disclosure immediately to the right of `高级筛选` in the toolbar. On image results, keep it in the search field. Use its tag icon alone in a compact column. Reserve no space for the closed panel and defer its group and dictionary reads until first open. Keep the current folder and draft when folding. A new committed search starts folded; editing the draft does not submit or change the view.

The panel follows the field by default. Its menu can move it above the field without remounting either part. In `全部`, show pinned groups and single tags in their saved mixed order. Measure three actual flex lines, keeping overflow inert until expanded. Use standard filter chips. Show all chips that fit. When checking several linked items would push the pressed chip past line three, fit the checks inside the existing insets of the affected row. Keep the 4 dp focus gutter inside the moving clip. Collapsing a long list brings a hidden panel heading back into view.

Use one management action: `添加` for an empty collection, `编辑` otherwise, and `完成` while editing. In browse mode the checked state follows the search draft. Mouse picks keep the caret and focus ring in the search field through press and release. Keyboard picks leave focus on the chip. In edit mode select, file, reorder, remove and restore both kinds of shortcut together. A pinned group is one filter chip with a bookmark and a secondary container. Removing it unpins it, not its source group. Plain search terms can be saved directly.

Keep the folder strip on one line. When it overflows, wheel and touch input stay within the whole row, even at the ends. Without overflow the page scrolls normally. Ellipsize a lone long folder beside `全部`. Measure other labels at their intrinsic width before deciding whether to show arrows. Keep the arrow buttons circular with external touch targets. Omit the empty `未分组` filter and fall back to `全部` when it disappears.

`GroupOrderHandle` captures the grip alone. Press again to close its ordering menu before dragging. The compact touch grip is 28 dp wide with a 16 dp glyph and a 48 dp vertical target. Keep the whole item inside the list while reordering. Keep the grab point fixed until the item meets the boundary. Use the pointer, not the clamped chip, to target the strip. Fade its text over folder names and restore the strip offset after a cancelled drop. Use a tonal highlight and the natural insertion gap, not outlines. Keep the returning chip above the actions until it lands.

On `/tag-groups`, drag vertically to preview the new order. Neighbours make room as the grip crosses a row. Keep the 2 dp seams and round the exposed ends in visual order. Save only on release inside the list. Escape, interrupted capture and release outside the list restore the original order. The grip menu offers the same moves without dragging.

Drop directly on a folder or `未分组` to file a shortcut without changing views. Hold for 450 ms to preview a folder without writing. Hover another folder to switch previews, or the starting tab to return. Pan the strip while the pointer rests on an arrow. Dropping inside a preview commits membership and visible order together and keeps the destination open. Escape, interrupted capture or release outside valid targets restores the source. The batch menu offers the same destinations without dragging.

Filling a group updates the native input immediately. Under standard feedback, animate only the new terms with staggered `fastSpatial` and `fastEffects` tracks. An edit must cancel the preview. Reduced feedback uses a single fade; off skips the preview.

`SemanticLine` keeps one row height across pending, tags and fallback states. Use its sentence shimmer and `SwapContent`, not a fabricated progress percentage. Query parsing rules belong to [Data requests](../data-requests.md#search-queries).

## Cards, badges and avatars

- `Card interactive` is a button; `Card as="a"` does not receive button-only attributes.
- `Card radius="row"` is the corner a card takes inside a grouped run: pair it with `.m3-row`, which supplies the run's 16dp ends and its 2dp seams, and the card keeps the inner 4dp. `/about`'s cards are one such run.
- Badge is a mark; Chip is a control. An input Chip with only `onRemove` has a text label and one dismiss control named with the operation and item label, following the [copy contract](typography-and-copy.md#copy).
- Avatar supports 32 / 40 / 48 / 56 and responsive `hero`. Use `unoptimized` for the documented native no-referrer path; `priority` is for the profile's largest paint.
- `Skeleton` yields its default radius when explicitly supplied. Its `overlay` variant sweeps retained content without an opaque plate. Badge yields its default maximum width.
- `ProgressBar` and `Field` yield their full-width default through supported width overrides; a breakpoint-only Field width retains the mobile default.

`cn` is a plain join. Do not rely on class order to resolve two conflicting utilities.

### Statistics charts

The chart heading gives the view controls their intrinsic width and wraps the subtitle in the remaining space. In the date-range card, the title and date labels occupy matching rows around the slider's 48 dp hit area, including during loading.

`StatChart` keeps the readout outside `SwapContent`, which replaces only the plot. Inactive retained panes update directly without playing hidden swaps; superseded runs are cancelled, and an active handoff waits for all incoming and outgoing tracks to finish. Category changes remain the enclosing `TabPanes`' responsibility. Data/view changes reveal authentic strokes (and single-series gradient fills inside `StatSeriesPaint`) from left to right on `defaultEffects`; reduced motion only fades, and off paints the final line immediately. Date axis ticks use uniform integer strides (up to 7 labels so a 7-day window never drops a middle day), and multi-series charts pair colours with distinct dash patterns so monochrome harmony stays readable. First client arrivals use the entrance category, while hydration never re-hides server-painted data; later changes use feedback. Do not interpolate counts into a fictitious trend. Refresh shimmer covers the plotting rectangle without masking axis labels or replacing retained data. If a new window fails to load, identify the retained window beside the chart; do not repeat the dates on a successful read.

Axes retain the `label-s` role at the measured container width. Theme ink, container and outline roles replace translucent plot colours. One readout above the plot pairs each series mark with its value. It shows the window overview until the user inspects a bucket by hover, touch, or keyboard; the dated bucket values replace the overview rather than appearing in a second row. Escape, or a second tap on the same bucket, returns to the overview. Cumulative growth uses the final bucket, additions sum the buckets, and traffic uses the API's window counts. Community series remain separate; do not add posts, comments, favourites and badges into one count. An empty plot uses `EmptyState` without removing the view controls.

## Tabs and entrances

Tabs own ARIA relationships, roving focus, keyboard navigation and selected-tab visibility. Use manual activation when choosing a panel starts a read or a navigation. In that case arrows, Home and End move focus only; Enter and Space commit. Inactive panels stay inert even during visible departure. Underlines use the brand indicator and emphasized neutral label, including task categories; severity is never a navigation state. A scrolling rail scrolls itself, never the page.

A `rail` tab passes the outlined mark as `icon` and the filled one as `activeIcon`; the selected tab swaps to the filled form, the same rest/active pair navigation rows use. Where Material Icons draws the pair identically, omit `activeIcon` and let the selected container, the emphasized label and the ink carry the state.

Use `groupLabel` on the first entry of a vertical rail group. Captions do not create new tab lists or keyboard stops.

Account-only tabs are omitted from both Tabs and TabPanes when signed out; a public screen does not need a sign-in wall in each missing tab. A protected screen uses SignInRequired instead of opening login on arrival.

Pane lifecycle, address writes and motion belong to [Transitions](../transitions.md#tab-state-and-history).

`Reveal` runs on client mount, not over already painted SSR content. Do not place it:

- Above a gallery card whose geometry Hero measures.
- Inside a leaning or swapping tab pane.
- Over content with an existing entrance cascade.
- Under a route entrance that already owns the same pixels.

There is no general scroll-driven reveal helper. Use the existing entrance ownership instead of adding another animation clock.

## Overlays and history

`Menu focusOnOpen={false}` supports contextual actions without moving text focus. Keyboard
navigation still moves focus once it enters the menu. `handleRef` exposes the shared popover's
frame and scroller for focus ownership checks. Ordinary menus focus the first available action.
Opening under a stationary pointer or scrolling by touch does not move focus to a different row.
Menu owns a 24 dp leading icon slot and SVG size; icon size must not inherit its label's font size.

Use the overlay hooks for focus, scroll locks and dismissal. A normal modal makes the app root inert; `aria-hidden` alone is insufficient.

- Modal scrim and panel are siblings so opacity does not multiply.
- Reverse from the current animated pose; a drag cancels settling before taking over.
- Only one scrim is visible across a handoff between dialogs.
- A question that destroys something tints the scrim red: `Modal danger`, or `tone: 'danger'` on `useConfirm` (`ConfirmDialog` syncs `danger={tone === 'danger'}`). The veil carries a slow diagonal hatch driven by `ambient`/`overlay` that the reduced tier stops and the off tier removes; the tint is opt-in, so a delete confirmation names the tone, and every other dialog keeps the neutral veil. An action the user can undo — logging out, unbinding a key — answers with `filled`, never `danger`.
- Mount an opening surface in the same commit. Keep exiting surfaces mounted but excluded from interaction. Hold the last rendered content until exit: closing must not replace ready content with a spinner or skeleton. Never carry private content across accounts.
- Cancelling a drag restores the controlled state. Set `Sheet closeOnSwipe={false}` when a pending action must block dismissal; this also interrupts an active drag.
- Use Modal's wrapping `footer`; `mr-auto` supplies a leading action. Do not duplicate a footer in the scrolling body.
- Keep the header/body gap at 8 + 8 dp, including when a form begins with a field label.
- Use `Modal returnFocus` for a stable focus destination when its opener may become disabled
  or be replaced. The overlay still preserves a newer focus choice outside the departing panel.

Modal, Sheet, confirm/prompt and lightbox use one same-URL history layer. Back closes only the topmost dismissible layer. Closing another way unwinds its entry; navigation unwinds layers before writing the new page. Stale entries are skipped. Non-dismissible surfaces consume Back. When a browser silently drops `history.pushState` (leaving `navigation.currentEntry.key` unchanged), `lib/historyLayers.ts` falls back to a same-document `navigation.navigate` push (`focusReset: 'manual'`, `scroll: 'manual'`) plus native `replaceState`; if no entry lands, layers are marked gone without recording a phantom stack entry.

The narrow inbox conversation is a non-modal content dialog with its own history layer. Keep the covered scroller, including the footer, inert. The app bar and docked drawer stay available. The skip link enters the conversation; release the scroller on close, resize, route or tab handoff.

Hero detail is not an ordinary history layer. Its ladder owns the entries; consumers that traverse history first await `settleHistoryLayers()`.

### Image-detail exception

The detail overlay blocks its background list while keeping app-bar and docked-drawer chrome available. It is a non-modal dialog with `containFocus: false`, not an app-wide `aria-modal`.

Covered tab stops are skipped before Tab's default action through `skipCoveredTabStops`. Do not replace that gallery performance exception with a late focus redirect.

The skip link targets the detail. Reselecting the background destination closes it; navigating elsewhere retains a return path to it. `detailBackground.ts` preserves the original background per history entry, including its fallback without the Navigation API.

## Loading and failure

Choose the loading primitive strictly by target certainty and event semantics:

- **Fixed-geometry known targets -> `Skeleton` shimmer** (`Skeleton`, `SkeletonText`, `SkeletonCircle`): use ONLY where the target's position, count and size will NOT change once loaded (for example, a fixed header/caption count like search's top-left result count, a fixed profile avatar/name/level bar, detail header metadata and vote bar, static task/settings rows, fixed KPI numbers, and `StatChart`'s fixed 240 px chart well and transparent `variant="overlay"` refresh sweep). Never fabricate multi-row or multi-card shimmer skeletons when item count, row height, aspect ratio or empty-state outcome is unknown. `Skeleton` uses a scheme-aware angled highlight sheen (`--md-sys-skeleton-sheen`, with `--md-sys-skeleton-overlay-sheen` on `variant="overlay"`), zero-lag negative phase stagger (`--skeleton-delay`), calmer reduced-motion cadence, and pauses inside `inert`, `hidden` and concealed tab panes.
- **Uncertain structure, position or count -> `PageLoadingIndicator`** (centred contained Material 3 Expressive morphing indicator with a visible `body-m` loading remark beneath it, `showLabel={false}` only in ultra-narrow icon rails): use for any list, grid, table, picker, dialog list, route fallback (`app/loading.tsx`), session/access hydration gate (`!ready` on account-only screens and `/messages`), lazy tool modal or editor chunk until the response confirms the structure and decomposes into real cards or rows. This covers `ImageGridSkeleton` (all masonry galleries — except slot #0's known `seedCover` on a cold folder open), `FolderGridSkeleton`, shop grid, forum list/thread/replies, history, coin ledger, block/tag groups, subscriptions, messages, profile tabs/lists, comments, `DataTable` body, cart and dynamic dialogs. It defaults `indicatorSize` to `lg` for `size="page"`, `md` for `size="pane"` and `sm` for `size="inline"`, and yields its default minimum height whenever a caller supplies an explicit `min-h-*` class.
  - Hydration-only gates and fast-cache panes pass `delay` so the layout box, single-line remark height and `data-page-loading` scroll marker take effect from frame zero while both the visual glyph (revealing on split-clock `fastEffects` opacity + `fastSpatial` scale) and the `role="status"` live-region text withhold until the grace period passes — preventing 1-frame flashes, vertical jitter and stale screen-reader announcements. Once revealed, pausing for a dialog exit freezes motion without double-fading the indicator. Coalesce simultaneous sibling reads (such as `AssistantTab`'s models + quota) into a single indicator rather than stacking two.
- **Known-position media frames waiting for media decoding -> `MediaLoadingPlaceholder` / `LoadingIndicator`**: use inside confirmed media boxes (`FeaturedBanner` — which keeps one fixed height across placeholder, loaded image/video and failure — `ProfileHeader` banner, `FadeInImage`, `ImageCard`, `ImageCardVideo`, `FolderCard` cover, `DetailImage`, `DetailVideo`, `PicLightbox`, `ImageCropper`, `SliderCaptcha`, `PonyPreview`).
  - `MediaLoadingPlaceholder` paints its quiet surface plate and indicator immediately (cached media skips mounting it synchronously in `useLayoutEffect`, so scrolling into unloaded tiles shows feedback at once with zero blank delay), sizes its responsive glyph across both width and height via 2D `@container` (`container-type: size`, applied only in responsive mode), pauses off-screen, `@container`-hidden (`< 3rem`), offline, concealed-tab and `inert`/`hidden`-ancestor instances directly inside the driver's pooled scroll-root observer (`data-m3e-offscreen`, zero React re-renders on scroll) and ref-counted ancestor watchers, pre-paints frame-0 phase on `autoPause` handoffs (`ImageGridSkeleton` -> `ImageCard`, `FeaturedBannerSkeleton` -> `FadeInImage`, `DetailSkeleton` -> `DetailImage`), preserves morph phase across temporary pauses (`inert`, `hidden`, tab backgrounding), and supports `quiet` (plate only for SSR pre-hydration or offline holds) and `settled` / `instantHide` (dismissing the glyph promptly on `fastEffects` opacity + scale so transparent PNG/WebP/SVG artwork never shows a lingering shape behind it).
  - `DetailImage` and `DetailVideo` suppress the media placeholder while a Hero flight carries the card's preview. A decoded image preview can dismiss the placeholder for `DetailImage`. For `DetailVideo`, keep the contained indicator over the first frame of the thumbnail (including animated GIF posters) until the current video has a frame to show. A cached video skips the indicator; a terminal error replaces it with `ErrorRetry`.
- **Event waiters and progress -> `Spinner` / `ProgressBar`**: use `Spinner` (circular progress ring) for user-triggered or in-flight events — sidebar navigation link clicks (`useLinkStatus().pending`), button/icon-button submits (`loading` prop), captcha verification, local file reading/palette extraction, translation jobs, live search-as-you-type and incremental load-more rows. Use `ProgressBar` for measurable linear progress.

| Enclosure | StatusView preset |
| --- | --- |
| Page below a header | `size="page"` |
| Pane or bounded well | `size="pane"` |
| Small inline result | `size="inline"`, text by default |
| Entire missing/failed screen | `fill`, with the page's h1 |

A fill state uses a continuous flex-column chain and no competing half-viewport minimum. A list's empty state does not use fill.

Use `StatusIllustration` in the icon slot for the 404, route error and image search states. Search uses the offline artwork for a network failure, not for a server error. Keep syntax feedback and inline pagination failures compact.

Use `entrance={false}` when a surrounding swap already animates the result. Do not delay a heading that must receive focus.

`PageFallback` prevents a route-shaped `loading.tsx` from appearing in the parallel image-detail slot. The detail supplies its own loading state.

An image is loaded only when `complete && naturalWidth > 0`. Recompute that boolean on every `displaySrc` change, including clearing it. A failed image retains a failure plate/retry; a paused loading placeholder still paints its quiet surface.

`useTagNames` distinguishes unresolved `undefined`, no translation `null` and a translated name. Keep a correctly typed placeholder, then reveal through `NameFade`; do not flash the raw tag as a temporary translation.

## Lists, grids and presence

MasonryGrid owns aspect ratios (clamped to `[0.45, 2.2]` via `clampedCardAspect` with `object-top` framing for tall strips), `@container` column placement (`520 px` 3-col, `820 px` 4-col), gaps, image links, list semantics, comment-count reads and image sequence activation. `ImageCard` omits redundant static-format badges (`PNG`/`JPG`/`WEBP`) while keeping animated/video/vector marks and a centered play badge on `ImageCardVideo`.

- Reuse it for uploads, favourites and subscription galleries. Profile uploads are a Derpibooru uploader search, not a PicPony uploads action.
- Use `createPagedSequence` for cross-page previous/next and return reveal.
- Keep one image-ID-keyed flat list across responsive column counts.
- In a swapping tab, disable grid/skeleton entrance and retain the read key after first selection.
- `ImageGridSkeleton` renders one centred large `PageLoadingIndicator` (keeping only slot #0's known `seedCover` on a cold folder open) rather than guessed masonry tiles.
- `PagedImages` reserves placeholder layout before its delayed visibility (pausing hidden tile indicators while deferred) and skips the deferral after an error so pressing `重试` gives immediate feedback.
- A geometry-only record uses `ImagePreview`; do not invent vote counts.
- Name image cards by `describeImage`, not upload filenames.
- The grid reads `siteCommentCounts` once per page without delaying cards; pass `siteComments` when already available.
- Spoiler covers are opaque controls beside the link, keeping it inert until revealed.
- Retry controls are siblings of the link.
- A page of the same list may be deferred; a different `listKey` replaces old rows immediately.
- Chunk rendering must still fill the current viewport before paint, including a restored deep offset.
- Slots keep their own aspect height and size/layout containment. Do not add below-image content outside that box or paint-contain a slot needed by an entrance.
- Pause off-screen indicators and concealed skeletons; do not hide their placeholders.

Batch mode keeps geometry and Hero paths intact. Space toggles, Shift extends, and Escape/Back leaves the selection layer. SelectionBar/CartBar retain their hidden state and spacer through exit.

Content inserted above masonry must compensate only actual offset movement; browser scroll anchoring is not reliable for absolute slots. Use `FailedTurnHold` for the existing failed-page-turn case. Background profiles read their own route props, not the foreground image's `useParams()`.

`Collapse` owns its layout and opacity transitions on the `list` category. Closing always hides and inerts its contents; an explicit `inert` or `aria-hidden` also applies while open. Its child controls retain their own feedback category.

A panel that mounts already open does not animate unless it carries `data-collapse-enter`: the banner announcement rows arrive from the closed pose through `@starting-style`, and an engine without it paints the row open at once. A caller that drops a closing panel does so on its transition end, never on the state change.

### Removal and focus

PresenceList and DataTable snapshot focus before removal on every motion tier. DataTable keeps the action slot even when earlier columns contain links. Use `paging` to dim and inert retained rows during a turn. A write shared by several actions must identify the triggering row (`busyRow` or the mutation key); show progress on that control only.

For input chips, `useChipRemovalFocus` transfers keyboard focus only after the actual deletion: next, previous, then the local input or filter trigger. Pointer removal and a newer focus choice must not move focus.

- Focus from a removed entry moves to the equivalent control in the next entry, then previous, then `fallbackFocus`.
- Disabled controls still count when matching control positions.
- If focus is already lost, claim a user-requested removal with `claimFocus([key])`; release the claim if removal fails.
- Passive refresh removals move focus only when it was inside the removed entry.
- Preserve newer user focus over later dialog restoration.
- PresenceBlock also accepts a fallback. Last-row removal, clear and undo must provide their landing in the relevant commit.

DataTable owns its subgrid presence. It shares one column grid, switches to labelled pairs by container width, keeps departing rows in flow and holds an auto-track width until list replacement. Its named `table` query container (`.m3-table-container`) is declared only under `@supports (grid-template-columns: subgrid)`, so Chrome 109–116 stay in the labelled narrow card-row layout. Pass `listKey` from `usePagedRows` / `useShownListKey` so paging replaces rows rather than treating them as individual deletions, and pass `surface="dialog"` when hosted inside a modal.

Keep bulk actions outside the table header: it is hidden in the labelled layout. In that layout, leading controls share a line with the primary value. After two or more detail fields the action group takes a separate trailing line.

## Tooltips and action feedback

IconButton derives its tooltip from its accessible label; other elements use `useTooltip`. Show on a 350 ms hover or a 500 ms touch hold. Keep one bubble, hoverable under a pointer, and preserve touch cancellation and click suppression. Links retain their native long-press menu.

The first portal appearance uses `@starting-style` (falling back to a pre-paint closed pose when `CSSStartingStyleRule` is absent; see [Browser compatibility](../motion-system.md#browser-compatibility)); later transitions reverse from the current pose. Native `title` is only a supplementary hint on text already shown, such as a truncated name.

Press feedback is `data-ripple` plus `state-layer`. Touch waits for the tap timeout, quick taps flush it and scrolling or window blur cancels it. Use an inner ripple host where clipping would otherwise remove the hit region.

The sole toast host (stack and live regions) follows the foremost lightbox into its fullscreen subtree and returns on close. Keep the normal reading time. Only `viewerSafe` actions such as opening the original in a new tab remain available inside the viewer. Wrap long text and move an action to the next line rather than clipping it. A toast action runs at most once. Dismissal makes the toast inert and removes it from deduplication immediately; a repeat during exit gets its own lifetime.

The about-page developer-guide wordmark is the documented pointer-only hidden entry. Do not turn that exception into a pattern for ordinary controls.

## Dates, subscriptions and uncertain writes

`lib/format.ts` reads and prints Beijing time with fixed `zh-CN`. `parseBackendTime` parses RFC3339 UTC timestamps (including history `viewed_at` / `previous_viewed_at`, glossary-history `created_at` and maintenance-password `updated_at`) as well as Beijing-local dates. Unspecified epoch units use the existing magnitude parser. Relative displays use `useNow()`.

SubscribeButton resolves aliases and the live Derpibooru count before saving. Confirmed share/favourite operations expire the account's task resource; do not increment task progress locally.

Unknown admin-write outcomes use `CatalogOutcomeUnknown` or `WriteOutcomeUnknown`, held by `useCatalogMutation` and `MutationResult`. This includes lost answers, non-501 server failures and unreadable successful bodies. Keep an unresolved-outcome status until the user acknowledges checking the records, retain announcement/focus and then return to the recorded origin. Never automatically repeat the write.

## Verification

Run `bun run check` and the affected browser suites:

| Change | Command |
| --- | --- |
| Primitive behaviour | `bun run test:primitives` |
| Single slider | `bun run test:slider` |
| Statistics chart and date range | `bun run test:stats` |
| Presence and focus | `bun run test:presence` |
| Drawer | `bun run test:drawer` |
| Tab press/cancellation | `bun run test:tab-press` |
| Dialogs and layers | `bun run test:overlays` |
| Real screen composition | `bun run test:ui`, then `node tests/browser/run.mjs --design` on a production build |

Use [CSS verification](../css-traps.md) after class changes. Image-detail changes also follow [Hero verification](../hero.md#verification).
