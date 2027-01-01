# Layout

Page columns, spacing, control sizes and responsive enclosure rules. Visual shapes belong to [Surfaces](surfaces.md).

## Columns and spacing

Use the 4 dp grid. Half-steps such as `gap-1.5` are allowed in dense chrome; arbitrary spacing values are not.

| Content | Column |
| --- | --- |
| Rows or article | `max-w-4xl` |
| Masonry/image grid, shop grid | `max-w-7xl` |
| Form, upload, search/filter form inside a grid page | `max-w-2xl` |
| Media-led detail or profile | `max-w-5xl` |
| Admin tables | `max-w-6xl` |

A tab or block takes the width of its own role. Do not widen a list because the neighbouring pane is a grid, or invent a sixth intermediate width.

The shell’s `.page-column` provides 16 dp top and inline gutters and a 40 dp gap before the footer (24 dp and 56 dp from `sm`). Do not duplicate those insets on each page. The inner flex column retains `[&>*]:w-full` so `mx-auto max-w-*` children stretch correctly. Loading and status wells share the same page and pane minimums: 50% and 32% of the viewport after subtracting the top chrome, frame margins, top gutter and footer gap. Whole-route `fill` states use flex space instead.

`SiteFooter` lives in `.page-end`, a separate query container with the same inline gutters as the route. The footer cancels those gutters and owns the bottom safe area. At a page content width of 20 rem the mark and navigation share a row; from 40 rem the source link joins it. `data-footer-home` reserves clearance for the floating home bar. Keep this [persistent footer](../transitions.md#height-and-footer) outside the route snapshot.

The inbox track shares an 11 rem minimum with its loading indicator. The single-column contact list and its placeholder share 12 rem. These floors remain when a short result replaces the loader; the split contact rail scrolls independently.

### Page rhythm

Choose density by the **available content column** (`page`), never by a device name. The shell and safe areas follow the viewport; fields keep their [control height](#control-heights). The reusable `compact:` cut is below 32.5 rem, the first gallery column change at the default text size. A narrow desktop pane and a phone get the same treatment. Dialogs, bottom sheets and side panels establish their own `page` container. Do not add a viewport override for a row that happens to look narrow.

| Relationship | Utility | Compact / regular |
| --- | --- | --- |
| Label to supporting text | `mt-1` | 4 / 4 dp (2 dp inside a dense row) |
| Related controls or chip rows | `gap-2` | 8 / 8 dp, subject to [target pitch](#touch-targets) |
| Heading to a group of rows | `SectionHeading` | 16 / 16 dp, or 8 dp for a group caption |
| Page heading or tab strip to content; large card inset | `mb-section`, `p-section` | 16 / 24 dp |
| Separate regions, featured media to tabs, list to pager | `mb-region`, `mt-region` | 24 / 32 dp |

`PageHeader` reserves a 40 dp title row without actions too. Keep actions end-aligned on wrap; reserve a full line for a wide balance or filter group rather than squeezing text. A subtitle stays below the heading row. The pager owns its gap; an embedded pager may take `mt-0` when its parent supplies the gap. Loading, failure, empty and populated layouts must use the same frame.

Forum rows keep a 56 dp title and summary slot beside a cover. Reserve a 9 rem basis for author and date; wrap counters together at the trailing edge before truncating the author. The featured caption uses 16 / 24 dp insets, growing to 32 dp at 51.25 rem (four gallery columns). It fits three / six shrinkable tags plus a remainder count.

Profile media, its placeholder and the avatar band change together: use a 96 dp avatar over 3:1 artwork in compact columns, 128 dp over 4:1 otherwise. The avatar overlaps by half its height.

### Admin console

At 56.5 rem of available column width, `/admin` uses a 13 rem sticky navigation rail and a 24 dp gap, leaving at least 42 rem for table columns. Size the row to the taller of the active pane and the sticky rail. Only the available viewport height caps the rail, not the space above the footer. Keep native scroll chaining: when the rail does not overflow or reaches an edge, the wheel scrolls the page. Narrower columns use horizontal tabs and a grouped section picker when there are more than two destinations. Follow the [admin tab contract](../transitions.md#admin-panes-and-inline-editors).

Keep the section title and refresh control together. Additional actions wrap as a single toolbar below 42 rem of workspace width. Separate filters and results by 16 dp and independent sections by 24 dp. `AdminForm panel` gives standalone settings and creation forms a low tonal surface; leave it off inside dialogs and row editors. Row editors use the table width with the same field grid; group short numeric fields with `FormGrid from="xs"`.

A record and its [inline editor](../transitions.md#admin-panes-and-inline-editors) form one [grouped row](surfaces.md#shape). Join them flush with square corners and no accent stripe. The editor keeps the row’s 16 dp inset and takes its bottom corners. Use `surface-container-high` below a `surface-container` row and the [dialog surface](colour.md#surface-and-media-roles) inside modals.

## Rows and responsive regions

- A row reads label first, control last. Use `ToggleSwitch layout="row"` or `SettingsRow`.
- Label slots use `min-w-0 flex-1`. Settings use `label-l` over `body-s`; the leading slot is for media.
- A non-interactive row has no state layer.
- Each parent holds one run of `.m3-row` siblings. Use another parent for another run.
- Structural dividers remain when either region is empty or signed out.
- Responsive header actions depend on column width, not the current number of digits.
- Equal-width buttons in a column/row layout use `flex-1` only in the row mode; the column already stretches them.
- Use `Button responsiveLabel` when a narrow row needs icon-only actions.

Search filters and blocking groups use container queries. Messages need 42 rem for an 18 rem contact pane and a 24 rem conversation. Below that width, use a full-height [content dialog](primitives.md#overlays-and-history) beside the scroller. Measure the column, not the viewport; retain the contact-collapse preference across resizing.

### Settings

Keep the [addressable tabs](../transitions.md#tab-state-and-history) in order. Each section uses its heading as its accessible name. `SettingsPair` puts two related controls side by side from 42 rem of page content width; narrower columns stack them in DOM order. Keep the current control in focus when the column changes.

Peer settings follow the [grouped shape](surfaces.md#shape): use a 2 dp gap and 4 dp corners at each seam, with 16 dp corners at the outer ends. A disclosure counts as one row. Its `surface-container-low` heading inherits the bottom corners when closed and flattens against the continuous `surface-container` body when open. Use the `list` category’s `defaultEffects` spring for the heading and responsive pair corners. Do not divide the children with lines or gaps, even in two columns.

- `偏好`: keep content filters, sort orders, favourites and notifications ahead of loading controls. Show the effective API policy in the same row as the switch, or in its place when forced. Group the two manual tests under diagnostics.
- `账户`: put identity and profile actions before account security and bindings. A missing birthday or email links directly to the corresponding account action, with focus, without opening an editor. Keep the assistant section addressable.
- `个性化`: put system following and the resolved scheme beside the palette. Keep motion controls and the layout preview directly accessible. Describe [sync scope](../data-requests.md#settings-synchronization) once per section.

Use `SettingsDetails` for per-view quality, profile visibility and touch controls. The button describes the live values and opens a single [Collapse](primitives.md#lists-grids-and-presence). The panel stays mounted and is inert while closed. Opening it must not change settings or perform a read. Verify keyboard and touch interaction with `node tests/browser/run.mjs --design` after building.

### Image detail

The `左右分栏` setting under `个性化` in `/settings` sets `html[data-detail-layout='split']`. The split grid activates at a 56 rem detail frame. A direct `/pic/[id]` load cancels the page gutters at 53 rem to create the same frame and closes the divider above the footer. Narrower frames use the stacked layout. Both layouts share one scroll container and DOM order.

- Size the left pane from the image's natural width, available height and aspect ratio. Centre the image without upscaling it. Keep 4.5 rem clear above tall images for the back button. Both panes use inline gutters of 2.5% of the frame, clamped to 1.5–2 rem.
- Give the remaining width to the information pane. At 56 rem its bounds are 26.5–28 rem. The lower bound grows by one eighth of the extra frame width up to 32 rem. The upper bound grows by three eighths up to 42 rem. This leaves at least half of the frame for the image pane. While dimensions are unknown, clamp a 40% estimate to the same bounds.
- Pin the overlay's step buttons at the top right, aligned with the actions below. Reserve 6.5 rem in the sticky two-line header only for a sequence with step controls, including on the Stage. Featured images and direct visits have no step controls. Use the compact date when the remaining text area is under 20 rem. Keep the buttons outside the [Hero](../hero.md#opening) and step transforms.

Under the same `图片详情页` section, visitors may toggle touch pull-to-dismiss (`detailMobilePullDismiss`), touch horizontal swipe stepping (`detailMobileSwipeStep`) and narrow-screen top-right step buttons (`detailMobileStepButtons`). When `html[data-detail-mobile-step='off']` is set, `.image-detail-step` hides below `md` (768 px); below `sm` (640 px), the overlay drops only its extra `--image-detail-overlay-offset` (`1.75rem`) while keeping `.image-detail-page`'s `1rem` top padding so the detail shifts up by 28 px, with symmetric 2.5 rem inline clearance on `.image-detail-header-byline` beside the back button and a full-width caption beneath it (reducing medium 640–767 px header clearance from 5 rem to 2 rem), applied identically to `HeroStage` and the routed overlay.

The image-detail secondary action capsule uses a 40 dp height with 32 dp `IconButton size="sm"` controls, a 4 dp vertical inset and at least 4 dp at each end. Ordinary controls keep their round shape so hover follows the capsule's concentric ends; selection and press retain the primitive's corner morphs. Keep at least 16 dp between coarse-pointer controls for a 48 dp target pitch. Centre the capsule on narrow screens. Wide rows match the primary actions' total width unless the touch targets need more room; the score column can shrink to 14 rem. Stage, loading and live detail use the same `DetailActions` geometry.

## Control heights

The enclosure selects the height; pointer type selects the minimum target.

| Enclosure | Height | Type |
| --- | --- | --- |
| Single-line input or choice | 48 dp below `sm`, 56 dp otherwise | `label-m` over `body-l`, centred 24 dp chevron for choices |
| Compact toolbar comparison / captioned filter | 40 / 48 dp | Use the single-line step for an external name, the two-line step for a caption and value |
| Multiline value | By row count | Caption, scrolling viewport and resize area stay separate |
| Dense chat field and accessories | 48 dp | `body-l` for text |
| Filter/admin toolbar or row control | 40 dp | `body-m` text, `label-l` choices/actions |
| App-bar action | 48 dp | Primitive-owned |
| Dense row action or chip dismiss | 32 dp | `label-l` |

Use `h-field` for single-line fields, code slots, standalone search and the corresponding skeletons. The desktop stack is 8 + 16 + 28 + 4 dp (top, caption, value, bottom); below `sm` it is 4 + 16 + 24 + 4 dp. Both caption positions move by the same 4 dp. Keep 16 px typed text and [48 px touch targets](https://m3.material.io/foundations/layout/understanding-layout/density). Supporting lines start 4 dp below the control with a 12 dp text inset below `sm`, 16 dp otherwise. Keep adjacent actions centred on the control, not its message.

Match width to expected content. `fieldWidth="short"` caps a standalone short setting at 240 dp; `fieldWidth="medium"` caps model bindings at 320 dp. The default `full` follows the available column. Group related fields with `FormGrid` and let it own the width inside a row. Long identifiers and folders can use the full column. Do not resize the trigger when the selection changes.

Form grids use 12 dp gaps below `sm`, 16 dp otherwise. Only unlabelled controls may opt into the 40 dp toolbar step. `size="lg"` selects the search pill insets, not a larger form field.

Advanced search uses a 12 dp gap between 40 dp comparison rows and 16 dp between the comparison, choice and action groups. Preserve 48 dp touch targets. The two comparisons fit side by side from a 35 rem container, leaving room for a sign and nine digits. The three 48 dp choices share a row with 8 dp gaps in narrow containers and 12 dp otherwise.

| Component step | Uses |
| --- | --- |
| 32 dp | `Button size="xs"`, `IconButton size="sm"`, Chip |
| 40 dp | Default Button/IconButton, small Input/Select, ColorSwatch action, Pagination |
| 48 dp | Tabs, app-bar actions, chat composer, pointer drawer row and compact `h-field` |
| 56 dp | Large Button/IconButton and regular `h-field` |
| 64 dp | Top app bar, drawer account block, message contact row |
| 72 dp | Standard two-line list item and touch toggle row |

Button inline padding is 16 / 16 / 24 dp across its size steps, with an 8 dp icon gap. Button and IconButton own their glyph sizes.

### Touch targets

`--touch-floor` is 48 px and becomes 24 px under `pointer: fine`. Use `touch-target` for an expanded hit region or `touch-size` when the actual box must grow. The app bar and dense chat composer set a local 48 dp floor at both densities.

Clipping can remove an expanded target. Primitives use `data-ripple="inner"` with a separate clipping host, or grow the box. Each part of a split Chip has its own target. Coarse-pointer chips reserve vertical margin so wrapped rows meet on a 48 dp pitch.

On coarse pointers, separate adjacent 40 dp actions by at least 8 dp and 32 dp actions by at least 16 dp, or grow their boxes. For listbox options, use the [dense row sizes](#dense-rows-and-chat-composer) below. The selection bar budgets the same 8 dp gap when fitting commands (4 dp on fine pointers). Split chips keep independent 48 dp-wide label and removal targets on touch. Never let a press or its ripple reach the adjacent action.

Do not expand inline prose links into surrounding lines. Keep `touch-manipulation` and `select-none` on control primitives.

### Dense rows and chat composer

| Row | Fine pointer | Coarse pointer |
| --- | --- | --- |
| Command | 40 dp | 48 dp |
| Compact choice / single-line field suggestion | 40 dp | 40 dp |
| Form choice / choice with supporting text | 44 dp | 44 dp |
| Two-line suggestion / standalone search result | 56 dp | 56 dp |
| Drawer navigation | 48 dp | 56 dp |
| Message contact | 64 dp | 64 dp |
| Drawer account | 64 dp | 64 dp |

Message contacts use a 40 dp portrait with 12 dp leading and 20 dp trailing padding when expanded (12 dp symmetric when collapsed) so trailing timestamps stay clear of the pill's arc. The collapsed rail is 80 dp including its insets.

Listbox options use the same minima for touch and mouse. Keep 2 dp between rows and allow wrapping to increase their height. Each row is its own hit target; never expand it over a neighbour. Measure the final rows before revealing the list. `Select` keeps a 6 dp inset on all sides, including the free end.

`ChatComposer` is an editable filled-field shell with its own undo history and rendered emoji. A 28 px line plus 10 px padding per side gives its 48 dp field; 8 dp around the field and accessories gives a 64 dp single-line row. Content grows to 160 px, then scrolls.

## Icon sizes

Use `ICON` from `lib/icons.ts`; do not choose a literal at the call site. Shared shell and core routes (`/`, `/messages`, `/settings`) import exact 24×24 Material inline SVG glyphs from `components/icons/` (`shell.tsx`, `common.tsx`, `messages.tsx`, `settings.tsx`) rather than `react-icons/md` so low-frequency route glyphs stay out of initial document chunks.

| Name | Size | Use |
| --- | --- | --- |
| `dense` | 18 dp | Chip or metadata |
| `control` | 20 dp | Small control |
| `standard` | 24 dp | Row, navigation, app bar, field adornment |
| `large` | 36 dp | Prominent affordance |
| `display` | 48 dp | Status illustration |

Primitive-owned supporting marks are exceptions: Badge uses 14 / 16 dp, and Select uses a 16 dp light check inside a 20 dp slot. Do not override them with `ICON.dense`.

Avatar/SkeletonCircle take box sizes, not icon roles. Avatar supports 32 / 40 / 48 / 56 and the responsive `hero` size.

## Slider

Keep the M3 Expressive geometry:

- Track: 16 dp.
- Handle: a fixed 4 × 44 dp box, with ink narrowing smoothly to 2 dp on `fastSpatial` under press or keyboard focus.
- Handle translation shares unified click vs drag semantics across continuous and discrete sliders: track clicks spring on `fastSpatial`, drags glide without bounce (a 1-frame refresh-rate-independent rAF smoother on continuous rails and critically damped `defaultEffects` across discrete stops), keyboard input stays immediate, and releasing does not restart motion or move a settled centre.
- Reserve a 6 dp gap around the unpressed handle box, including while the ink is narrowed.
- Track corners: 8 dp at the outer ends, 2 dp towards the handle. The inner corner is a slider-specific shape.
- The painted track follows handle travel, with the native range's half-thumb inset preserved.
- Retain the 4 dp inactive-side stop indicator, inset 6 dp from the end. Discrete stepped sliders (`ticks`) render matching 4 dp stop dots on the active (`on-primary-ink`) and inactive (`primary-ink`) tracks so stops outside the handle gap stay legible.
- The native input has a 48 dp-high hit region and a fixed 44 dp-wide grab target.
- `size="compact"` provides a dense-chrome refinement for narrow rails (such as the sidebar filter): 36 dp fine / 48 dp coarse hit region (`36 dp` wide thumb, `18 dp` rail inset so the `4 dp` handle's outer edges at 0% and 100% sit flush with a `16 dp` container padding), 12 dp track with 6 dp semicircular outer caps (`rounded-full`) and 2 dp inner corners, 28 × 4 dp handle narrowing to 2 dp, 4 dp handle gap (`0.375rem` from handle centre), and concentric 4 dp-inset 4 dp stop dots.

These dimensions and the fixed handle box follow Compose's [SliderTokens](https://android.googlesource.com/platform/frameworks/support/+/refs/heads/androidx-main/compose/material3/material3/src/commonMain/kotlin/androidx/compose/material3/tokens/SliderTokens.kt) and [Slider.kt](https://android.googlesource.com/platform/frameworks/support/+/refs/heads/androidx-main/compose/material3/material3/src/commonMain/kotlin/androidx/compose/material3/Slider.kt) (`ThumbContent`, `TrackInsideCornerSize`). The inset around the native web thumb is a PicPony adaptation.

Pointer travel is a PicPony addition with unified click vs drag semantics across every slider (`components/slider/spring.ts`): clicking the track commits the native value immediately and animates the handle position and track clips together on the canonical `fastSpatial` spring (`SPRINGS.fastSpatial`, `ζ = 0.6, k = 800`), with a tight C² rubber-band overhang (`M · tanh(δ / M)`, up to `7 dp` default / `5 dp` compact — `1 dp` below each rail's `8 dp` / `6 dp` track gap) so outer rail endpoints (`0%` / `100%`) bounce naturally without slamming into a wall, detaching from the track or clipping off the control. Holding and dragging never bounces on either continuous or discrete rails: continuous drags (`step / (max - min) < 0.05`) hand off smoothly from any active jump into a single refresh-rate-independent rAF smoother (`τ = 16 ms`) so 125–1000 Hz pointer streams stay tightly locked to the cursor without WAAPI pending-frame stalls, while discrete stop drags (`ticks` or `step / (max - min) >= 0.05`) glide monotonically across stops on critically damped `defaultEffects` (`ζ = 1, k = 1600`, preserving forward momentum on same-direction sweeps and pivoting immediately on reversals with zero overshoot or overhang). Reduced motion removes overshoot on clicks over the same from-rest settle clock, and the off tier skips interpolation. Use the shared `feedback` tier and speed.

Clip the full-width translated paint box to the control's bounds so it cannot widen an enclosing scroller. The clip must fit the handle's focus ring; keep the native input outside it.

Keyboard input and externally supplied values paint immediately. Release does not launch another animation, and cancellation, blur, disabling and unmounting clear unfinished motion. Do not replace the handle with a circular knob.

`RangeSlider` shares the single slider's native geometry, paint, `fastSpatial` click spring (with tight elastic outer-end overhang) and non-bouncing drag motion (continuous rAF follower / critically damped discrete glide), keeping non-crossing handles ordered (`start <= end`). Its two labelled native ranges keep ordered values; crossing transfers the active handle and swaps painted channels so the stationary handle remains completely motionless while the dragged handle sweeps smoothly past it. `onValueChange` reports a draft, while `onCommit` reports one changed range on pointer release or a native keyboard/assistive-technology step. Cancellation or focus loss discards an unfinished pointer draft without submitting it. External values and bounds synchronize the control. `DateRangeSlider` only converts calendar days and renders the two date labels; it does not own a second gesture or animation implementation.

Run `bun run test:slider` against the production build for press/release, `fastSpatial` click jumps, tight elastic outer-end overhang without clipping, non-bouncing discrete `ticks` drag glides and instant reversals, high-frequency continuous drag scrubbing, stationary-handle range crossings, keyboard input, touch cancellation and motion preferences. Follow [CSS verification](../css-traps.md) for emitted selectors and rendered geometry.

## Navigation geometry

From the `md` breakpoint (768 px), the app-bar sidebar button cycles through expanded (288 dp), icons (80 dp) and hidden (0 dp of page space). Width, translation and the page's reclaimed space use the same overlay-category `layout` spring. Section headings and the corners where button groups meet follow that spring. Labels fade with effects springs. The icon rail keeps accessible destination names, tooltips, active indicators and unread badges. Both visible modes replace the home page's bottom navigation pill.

During docked resizing, content lays out once at the destination width. Up to 32 visible blocks then interpolate their painted position and size on the drawer's overlay `layout` clock: fixed-height banners (`[data-sidebar-banner]`), underline tab rows and the full-bleed `SiteFooter` (`[data-sidebar-clip]`) animate isolated main-thread `width` (`contain: layout style`) locked frame-for-frame to the drawer—with uniform `object-cover` media scaling on decoded banners—so corners, labels, chrome and artwork never distort, jump or lead by a compositor frame; bare alignment rows (`Pagination`, headings) translate without scaling; and uniform masonry cards counter-scale their fixed-size corner badges and marks (`[data-card-badge]`) to retain native size and 8 dp corner insets. Cards remain whole, concealed tab panes and visually hidden headings are skipped before measurement, and nearby off-screen blocks are prioritized by viewport proximity. While `data-sidebar-resizing` is active, `[data-image-detail-background-visual]` relaxes paint containment (`contain: layout style`) while the scroller keeps the wider scrolling window and the shell clips it to the moving bounds, so right-edge cards and banners are never sliced off during narrowing; the floating scrollbar follows the visible page edge. Read destination widths and timing from the active CSS transitions. Rapid clicks start from the currently painted bounds. Completion, cancellation, viewport resize, page input and unmount release the temporary widths and transforms; motion off and the phone's modal drawer do not hold them.

Sticky cart controls (`[data-sidebar-sticky]`) track the visible column outside the 32-block limit. Keep the docked panel at the shop's right edge and the floating bar centered, without scaling either. Follow the drawer's width and margin transitions separately when a click interrupts a resize.

Desktop mode is remembered in localStorage (`sidebar_collapsed`) and mirrored in the `sidebarCollapsed` cookie for SSR. Values are `expanded`, `icons` and `hidden`; any other value defaults to `expanded`. Below `md`, the sidebar remains an independent open/closed modal drawer, starts closed and never writes the desktop preference.

Drawer rows have 16 dp leading and 24 dp trailing padding, 24 dp icons, 12 dp label gaps and 12 dp outer inset. They use the density-dependent heights above and the grouped-list shape, with 2 dp gaps, 16 dp corners at each run's outer ends and 4 dp corners on its internal seams. Each section forms a run on the expanded desktop and phone drawers. In icon-only mode the sections above the settings divider form one run.

Between `首页` and `论坛`, `SidebarContentFilter` docks a quiet tonal sub-shelf (`surface-container-high`, `py-3`, `rounded-xs` 4 dp corners on all four edges so it mates cleanly with both `首页` above and `论坛` below across `.sidebar-run`'s uniform 2 dp seam, 92 dp tall on fine pointers / 96 dp on coarse pointers while keeping the slider's 48 dp touch target) containing a compact discrete M3 `Slider` (`size="compact"`, `ticks`) and non-interactive typographic stop annotations (`<span>`, `text-label-m-emphasized` `on-surface` active with `::after` pseudo-element width reservation vs `text-label-m` `on-surface-variant` inactive, no click handlers or button semantics) inside `Collapse` on the drawer's `overlay` clock.

Set `显示侧边栏分级滑块` under `偏好` → `内容筛选` even before signing in. The slider mounts only when the [synced preference](../data-requests.md#settings-synchronization) is on and the signed-in account meets `SPOILERS_MIN_AGE`. It opens on the home gallery tab (`/` without `tab=forum`) while the sidebar is in its full-width layout (desktop `expanded` or the phone modal drawer), and collapses inertly with `-2 dp` seam compensation on `论坛`, other routes, and desktop `icons` / `hidden` modes. It reads and writes the synced `contentFilter` setting under the same age and developer gates as `/settings`, marks itself `data-no-drawer-swipe` so horizontal touch drags never close the phone drawer, and holds its expanded 264 dp inner width on `md` so narrowing into the 80 dp rail clips cleanly without wrapping.

Icon-only rows retain the leading icon position, use 16 dp trailing padding and omit the label gap. Unread badges sit at the indicator's upper trailing edge. The account block uses 8 dp symmetric padding in the icon rail, keeping its 40 dp avatar centred.

During navigation, an icon-only row replaces its 24 dp glyph with a progress ring and omits the trailing `正在打开` indicator. The original glyph returns when navigation settles. The glyph stays mounted behind the ring — hidden, not unmounted — because its gesture belongs to the row's arrival ([Component motion](../motion.md#controls-and-feedback)). Expanded desktop and phone rows retain the trailing progress ring and text.

Keep the parent highlighted for forum threads, subscriptions, owned folders and the coin ledger. Use `aria-current="location"` on the parent; reserve `page`, reselect actions and glyph arrival for the exact destination. Shared folders do not belong to the current account.

The account block is a separate 64 dp surface with 16 dp corners, a 40 dp avatar and `title-s` name. Its leading content aligns with navigation; it does not take the selected row's fill.

The 64 dp app bar reserves 16 dp on each side, 104 dp from `sm`, or the safe-area inset if larger. The spacing is independent of the drawer and theme. The footer text uses the page gutter. On displays with a short edge of 1080 device pixels or less, the wordmark’s hover and focus keyline uses the next thinner radius (3 → 1.5 → 1 CSS px, with a 1 px minimum). Resizing the window alone does not change this choice.

Do not add whole-control press scaling. Handle-specific press changes and the primitives' corner morphs remain defined by [Component motion](../motion.md).

## Verification

Run `bun run test:hero --profile=desktop --case=split-layout` against a production build to compare the Stage, overlay and direct page. Check that stepping and native comment jumps keep the buttons in place.

Run `bun run check`. After building, run `node tests/browser/run.mjs --design` to check geometry and keyboard transitions on a phone, a narrow docked workspace and a desktop. Run `bun run test:sidebar` against a production build after changing sidebar modes; it checks the desktop cycle, layout frames, interrupted transitions, stored preferences and the independent phone drawer. Inspect narrow/wide content widths and fine/coarse pointers, including an open drawer. Check both painted bounds and hit regions; follow [CSS verification](../css-traps.md).

Use `bun run test:sidebar --performance` to also report nine production sidebar transitions at 1440 × 900, DPR 1 and 4× CPU slowdown. The report separates script, style and layout cost; rAF frame intervals measure main-thread responsiveness.
