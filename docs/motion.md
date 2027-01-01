# Component motion

Role assignments for shared components. Selection rules and preferences are defined in [Motion system](motion-system.md); numeric definitions stay in [lib/spring.ts](../lib/spring.ts).

## Controls and feedback

**Navigation commits; commands acknowledge.** A visible drawer glyph plays when its own destination arrives, not when pressed. A parent row can stay solid on a child route without replaying the arrival. An icon-only row keeps its glyph under the progress ring. [useGlyphTrigger](../components/icons/rowGlyph.ts) starts these gestures before paint and handles visible control clicks elsewhere. Disabled, busy, inert and passive Hero controls never initiate an animation.

Use [createGlyphClock](../components/icons/glyphClock.ts) with unscaled `SPRING_MS` and `HANDOFF_MS`. A new strike starts on the first painted frame, not before a potentially expensive mount. Repeated input starts from the painted pose. Changing speed affects only the remaining travel. At 减弱 and 关闭 `glyphMotion()` skips the gesture; running clocks return their final sample. The `glyph-motion:` CSS variant guards decorative hover turns and their transitions.

For controls, [useGlyphImpulse](../components/icons/useGlyphImpulse.ts) moves only the marked SVG group’s children. Delayed parts complete their previous movement until the new handoff. For navigation, [useSolidStyle](../components/icons/useSolidStyle.ts) holds a solid glyph while its row is active, fades it to an outline on `defaultEffects` after a running gesture, and reverses a fade from its current mix; its `holdOutline` option keeps the outline opaque and fades only the solid layer for buttons that play the fill as feedback. [useRadialGlyph](../components/icons/useRadialGlyph.ts) synchronizes turning ink with the matching cutout. Repeated turns target an equivalent rest pose without adding a revolution at spring overshoot.

| Component or property | Arrival / change | Departure | Reference |
| --- | --- | --- | --- |
| Hover, focus, state layer, ink | `fastEffects` | `fastEffects` | State layers |
| Ripple | 75 ms linear fade-in; soft-feathered fast-launch decelerating wave (`cubic-bezier(0.2, 0.8, 0.4, 1)`), held while pressed | 220 ms standard-eased dissolve (`cubic-bezier(0.4, 0, 0.2, 1)`) after spread (140 ms cancel) | `lib/ripple.ts` |
| Button / icon-button pressed or selected corner | `defaultEffects` | `defaultEffects` | `Button.kt`, `IconButton.kt` |
| Switch handle | `fastSpatial` for horizontal travel; `defaultEffects` scales the disc to the inner track diameter, `fastEffects` for colour | Scale down on `defaultEffects` without rebound. The check and halo only travel. | `ToggleSwitch` |
| Radio dot, checkbox pop, badge pop, reaction fill, icon swap | `fastSpatial`; opacity `fastEffects`; radio ring colour `defaultEffects` | Assigned effects fade | `RadioButton.kt` |
| Checkbox mark / box | Mark `defaultSpatial`, box `defaultEffects` | Box `fastEffects`; mark uses `CHECK_SNAP_DELAY_MS` | `Checkbox.kt` |
| Slider handle ink | `fastSpatial` press/focus narrowing inside a fixed box | `fastSpatial` restoration | `Slider.kt` (`ThumbContent`) |
| Slider pointer travel | Track clicks use `fastSpatial` with tight C² rubber-band overhang (`7 dp` default / `5 dp` compact) at `0%` / `100%`; drags never bounce — continuous drags use a 1-frame (`τ = 16 ms`) rAF smoother and discrete stop drags glide monotonically on critically damped `defaultEffects` (instant reversal, forward momentum on sweeps, stationary-handle crossing swap); keyboard and external updates stay immediate | Release does not restart motion | [Slider](design/layout.md#slider); project addition |
| Captcha handle reset | `fastSpatial`; refresh after completion with the shared watchdog | No additional puzzle motion | Control feedback |
| Dismiss and refresh | `fastSpatial` hover turn under standard feedback only | Return on the same role | `IconButton`, `ErrorRetry`, `RefreshButton`, `Pagination` |
| Favourite, like, subscribe | `fastSpatial`: rotate the star, raise the thumb about its wrist, or swing the subscription bell about its loop. Reduced keeps a small settle or ink change; off swaps immediately. | On unfavourite or unlike, the original free-flight gesture tosses the filled mark up, then spins it down past the viewport under gravity (standard `ambient` only). Scroll fades the copy early; rejection or an identity change removes it. | `useIconToss.ts`, `globals.css` |
| App-bar and drawer 消息 bell | `BELL_SPRING`: body and clapper swing about the same pivot; the clapper travels twice as far. An outlined drawer bell fills on `PROGRESS_SPRING`. | Ring down; strike across the pivot when already displaced | `BellGlyph.tsx` |
| Drawer 首页 | The door compresses about its threshold on `fastSpatial`. As it returns, a `defaultSpatial` fill grows from the moving doorframe. | Restore the doorway with the fade | `HomeGlyph.tsx` |
| Drawer 论坛, 任务, 金币商店 | Fill the front bubble from below on `slowSpatial`; on `defaultSpatial`, fill the trophy from the base of the cup and the awning from the left. | Keep the silhouettes still | `ForumGlyph`, `TasksGlyph`, `StoreGlyph` |
| Drawer 发布图片 | Two arrows rise on `fastSpatial`, always one cloud-height apart. After `HANDOFF_MS` the cloud fills upwards and the arrows grow about their own pivots, never stretching the spacing. | Keep the ink and cutout aligned | `UploadGlyph.tsx` |
| Drawer 发布帖子, 标签订阅, 设置 | A launched `slowSpatial` turn: a quarter-turn of the plus, a full turn of the play mark, or two gear teeth. Reveal from the page floor, top of the player or gear hub on `defaultSpatial`. | Stop on an equivalent pose | `NoteAddGlyph`, `SubscriptionsGlyph`, `SettingsGlyph` |
| Drawer 浏览历史 | Launched `slowSpatial`: the outer arrow winds back one turn around the stationary hands. | Return to rest | `HistoryGlyph.tsx` |
| Drawer `我的收藏` and `标签组`, detail `收藏到…` and `播放幻灯片` | Lean onto the back sheet on `fastSpatial`, thinning its exposed edge. Reveal the front sheet from the contact corner on `defaultSpatial`. Both detail buttons use the lower-left corner of `我的收藏` on click. | Restore the edge after two handoffs. Detail buttons fade only the solid fill out on `defaultEffects` over a steady opaque outline (`holdOutline`), so the glyph never dims as a whole. | `StackGlyph.tsx` |
| Drawer 屏蔽组 | A fine diagonal cut and its adjacent ink edge fill the shield. A wider cut follows on the same `slowSpatial` clock with `--ease-sweep`. | Both sweeps finish outside the shield | `BlockGroupsGlyph.tsx` |
| Drawer 管理面板 | On `fastSpatial` the seams travel and return inside fixed bounds. The blocks fill from their own edges on `defaultSpatial`. | Reverse at 60% of the first movement | `DashboardGlyph.tsx` |
| App bar, drawer, page search and tag group search | Rock the lens about the grip on `fastSpatial` and sweep a single glint through it on `--ease-sweep`. | Start the return after two handoffs, even on repeat | `SearchGlyph.tsx` |
| Search pin in a tag group row | A local pin drives the cap down the shaft on `fastSpatial`, keeping its point planted. Restored or synced changes do not strike it. | Unpin tosses the filled mark only on standard `ambient` motion. | `PinGlyph`, `useIconToss` |
| 图片详情 下载原图 | Only a successful browser save request and a mounted glyph start the `fastSpatial` arrow reel. | The next arrow enters as the first touches the line | `DownloadGlyph.tsx` |
| 图片详情 上一张 / 下一张 | `fastSpatial` impulse, played by the pressed arrow alone: when the neighbour is already in hand, it fires immediately in the click turn alongside step exit rather than waiting for the picture swap; when a page boundary read swaps the button to a spinner, it fires on the commit that returns the arrow once the read succeeds; a refused press or failed read nudges nothing. The glyph launches at peak velocity from its current pose (no instant jump), crests smoothly at `NUDGE` units in its pointing direction and springs back to rest; rapid consecutive clicks continue smoothly from the painted pose with headroom-bounded impulse; reduced and off play none of it | Back to rest on the same spring | `components/icons/StepGlyph.tsx` |
| 分页 第一页 / 上一页 / 下一页 / 最后一页 | `fastSpatial` impulse, played by the pressed control alone on click — the pager has no busy state to wait for; the same continuous velocity impulse and headroom-bounded rapid re-strike as the detail's arrows; reduced and off play none of it | Back to rest on the same spring | `components/icons/StepGlyph.tsx` |
| App-bar sidebar toggle glyph | `fastSpatial` in, `defaultSpatial` out: each bar contracts to a little over half its length about the glyph's centre and then unfolds, the unfolding starting after two handoffs and the three staggered top to bottom by `HANDOFF_MS`; reduced and off play none of it | Full length on the second move | `components/icons/MenuGlyph.tsx` |
| Home `图库` / `论坛` pill | The visible pill reveals the selected silhouette from the bottom on `defaultSpatial` | Reverse the same edge on deselection; hidden, reduced and off swap immediately | `AppLayout.tsx`, `.home-tab-glyph` |
| Share and overflow menu | Share arms fold about their common joint or the dots stretch into short menu rows in order at `HANDOFF_MS` intervals | Spring back in place | `components/icons/actionGlyphs.tsx` |
| Edit and configure | The pencil tips into a stroke; slider stops move in alternating directions at `HANDOFF_MS` intervals | Spring back in place | `components/icons/adjustGlyphs.tsx` |
| Chat composer and shopping cart | The face winks, the plane pitches up, or the plus drops into the basket on a successful add, including the last item | Spring back in place | `components/icons/composerGlyphs.tsx`, `components/icons/AddToCartGlyph.tsx` |
| About QR copy | The paper sheets separate on click. A confirmed clipboard write draws the check on `defaultSpatial` after `HANDOFF_MS`. Only the latest request can confirm. | Fade back on `fastEffects`; reduced and off swap the glyph immediately | `AboutQrSection.tsx`, `CopyGlyph` |
| Assistant history and settings | The toolbar reuses the drawer ring and gear on click | Return to their resting style | `HistoryGlyph.tsx`, `SettingsGlyph.tsx` |
| Image search and repeat search | The app-bar lift and glint apply to the smaller lens alone, leaving the photograph still. A repeat click lets a glint in progress finish. | Same as app-bar search | `components/icons/SearchGlyph.tsx` |
| Grid selection mark | Box `fastSpatial`, colour `fastEffects` | `fastEffects` | Project mapping |
| Chip selected | Fill `fastEffects`; a filter chip's leading check opens its slot and steps the label padding on `fastSpatial`, the glyph grows on `fastSpatial` and fades on `fastEffects` | Same split | `Chip.tsx` |
| Form text and choice fields | Caption position and scale use `fastSpatial`; ink and ring opacity use `fastEffects`. | Keep labels raised for values and open lists. Skip travel for reduced feedback or immediate entry. | `.m3-field` |
| Code slots and rich-text editor | Only the active focus ring fades on `fastEffects`. | Keep the ring while an editor panel owns focus. | `.m3-field-surface` |
| Tab indicator / content colour | `tabs`: indicator `defaultSpatial`, colour `defaultEffects`; home glyph reveal only under standard tabs | Colour `fastEffects`; the press wave stays on `feedback` | `TabRow.kt`, `Tab.kt` |

## Surfaces and layout

| Component | Arrival / change | Departure | Reference |
| --- | --- | --- | --- |
| Command menu or tooltip | Scale `fastSpatial`, opacity `fastEffects` | Same split | `DropdownMenu`, `Tooltip.kt` |
| Field choice list | `fastSpatial` like a command menu. On a fresh `Select` opening, paint up to one frame into the spring after activation. The unscaled group travels 16 dp on the spring itself. Soften the turn and the free edge together; cap edge overshoot at 8 dp. The trigger end of the shadow stays fixed. The list end follows the plate. Both fade with the panel. | `defaultEffects` folds the group into the field. Fade the plate over the last 32 dp. Reversals carry the live spring position and velocity. No per-row delays. | `Popover`, `optionListMotion` |
| Toast | Travel `fastSpatial`, opacity `fastEffects`; stack `layout` | Same split | `SnackbarHost` |
| `SwapContent` | `surfaceArrival('fast')` after `HANDOFF_MS`; on reversal, resume both keyed poses without the delay | `fastEffects` | `AnimatedContent` |
| Page jump | `SwapContent` lifts the field into the pager row on `feedback`. Only switching modes moves the row. | Retrace the same short path on cancel or commit. Keep the draft inert as it leaves. | [Paging](scrolling.md#paging) |
| Local replacement | `defaultEffects`: `animate-overlay-swap` for dialog steps, `animate-list-swap` after the list handoff, `animate-fade-in` for a local result | Never replay the page entrance | Project mapping |
| Narrow conversation | Slide the opaque thread in from the right on `surfaceArrival('slow', 'overlay')`, shifting the list 16 px left. Reduced motion keeps the list still and fades the thread over 8 px. | Retrace both from their painted positions on `surfaceDeparture('default', 'overlay')` | `ChatPane` |
| Dialog | `surfaceArrival('default')`; an 8 px rise with `ENTER_SCALE.surfaceReduced` unless off | `defaultEffects`; the same pose | Project mapping |
| Sheet, side panel, modal drawer | `overlay`: `defaultSpatial` with edge skirt, `defaultEffects` for scrim; reduced uses `defaultEffects`, 8 px and opacity | Surface `fastEffects`, scrim `defaultEffects`. Track a drag directly; under reduced motion fade from the dragged position if beyond 8 px. Once closed, keep the phone drawer hidden across preference changes | `BottomSheet.kt`, `ModalNavigationDrawer` with reduced travel |
| Docked drawer / content width | `layout` | `layout` | Project mapping |
| Search suggestions | Same reveal as field lists; use `layout` to replace results in place. | Keep the last visible rows and pause resizing during exit. Reopening replaces them immediately. The inner ring fades in place. Reduced keeps the fade; off is immediate. | `Popover` |
| Collapsible panel (including `ReplyQuote`) | Bounds `layout`, content `defaultEffects`, both in `list` | Bounds `layout`, content `fastEffects` | `animateContentSize`, `expandVertically` |
| Home featured image | Reveal upward from the gallery tabs on `layout`, fade on `defaultEffects` | Remove from flow immediately, clip and fade the inert card on `layout` and `fastEffects` | Fade only on reduced motion. Preserve the [tab position](scrolling.md#tab-offsets) independently of motion. |
| Banner announcement rows, `OfflineBanner` | `Collapse`: bounds `layout`, content `defaultEffects`, in `list`; a row marked `data-collapse-enter` arrives from the closed pose | `Collapse`: bounds `layout`, content `fastEffects` | [Collapse](design/primitives.md#lists-grids-and-presence) |
| `FollowHeight` (including `TagWell`), `SizeSwap`, cart spacer | `layout` | `layout` | `animateContentSize`, `SizeTransform` |
| Upload chips | `PresenceList local` animates each chip in its destination row. `FollowHeight` moves the form below as rows wrap or the artist field expands. | `fastEffects` exit. Reduced lists keep the fade and height change without chip travel. Off updates immediately. | `TagChipRow` |
| Search shortcuts | `FollowHeight track="rows"` observes wrapping between commits. `PresenceList local` moves the chips but leaves following content to the height spring. During a check animation, only a flex line break triggers a `layout` glide for the wrapping chip and displaced neighbours. Edit switches use `layout` with counter-scaled labels. In edit mode a folder change fades in place. The empty hint replaces one row, and only the row height moves the controls below. Drag previews fade only incoming neighbours. | Folded rows leave on `fastEffects`. Return from the painted position on drop or cancel. Reduced `list` motion keeps height and fade without chip travel. | `ShortcutList`, `shortcutMotion`, `groupDrag` |
| Tag group sorting | Follow the grip vertically. Move neighbours on `layout` without shifting the hit boundaries. | Glide from the displayed position on drop or cancellation. Reduced and off update the order directly. | `GroupOrderHandle`, `groupDrag` |
| Shortcut folder strip | Discrete wheel steps add travel on the `scroll` category’s `layout` spring. A reversal clears pending travel. Touch and high-resolution pans follow input directly. | Reduced and off apply wheel travel immediately. | `FolderFilter` |
| List/grid/table placement | `layout`; new grid card `defaultSpatial` + `defaultEffects`. Reduced lists, grids and tables fade arrivals and departures without scaling cards or moving neighbours | `fastEffects` | `Modifier.animateItem` |
| Selection / cart bar | `list`: `defaultSpatial` travel and `defaultEffects` opacity, including the accompanying spacer on `layout` | `fastEffects` | Project mapping |
| Gallery cascade, `Reveal` | `surfaceArrival('default')`, `STAGGER` | No separate exit | Project mapping |

## Navigation and media

| Transition | Roles |
| --- | --- |
| Tab strip and following controls | `PAGER_SPRING`, launched at half its rate; reduced controls change position through an effects fade |
| Lightbox swipe / zoom | Standard: `PAGER_SPRING` duration for paging, `layout` duration with viewer-provided zoom interpolation. [Reduced and off](transitions.md#fullscreen-image-viewer) follow the image category. |
| Fullscreen lightbox | Bottom arrival `slowSpatial`, opacity `slowEffects`; exit `defaultEffects`. Shell depth follows `slowSpatial` and returns on `defaultEffects`; see [Fullscreen image viewer](transitions.md#fullscreen-image-viewer) |
| Route fade through | Exit `fastEffects`, rise `defaultEffects`; arrival `slowEffects` after `HANDOFF_MS` |
| [Site footer](transitions.md#height-and-footer) | `layout` follows a changed visible edge in the route or tab category; no opacity track. Reduced and off use normal flow |
| Hero, forum and folder container transform | `FLIGHT_SPRING` both ways; interruption retains the appropriate current pose/velocity |
| Hero gallery depth | Full `FLIGHT_SPRING` progress, with the depth and pivot defined in [Hero engine](hero.md#window-content-and-interruption) |
| Late detail content | `defaultEffects`, opacity only at its final position |
| Detail tag rows and optional sections filling | Bounds `layout` in `list`; actions and the regular tag heading stay mounted |
| Hero swipe-down release | `layout`, remaining-travel timing and release velocity |
| Previous/next picture | Exit `fastEffects`; arrival `defaultSpatial` + `defaultEffects`; cancelled swipe `layout` |
| Detail without a shared card | `surfaceArrival('slow')` |
| Theme reveal | Radius spring from `lib/spring.ts`, clipped at full coverage |

## Progress

All loading loops follow the [visibility and motion tier rules](motion-system.md#reduced-and-off-behaviour).

[AppBarProgress](../components/AppBarProgress.tsx) waits 300 ms before filling the full height of the brand bar, behind its artwork and controls. The bar itself is the indicator. Do not add a line, rail or spinner. Next’s `onRouterTransitionStart` sets an optimistic flag in the router transition, so a commit or interruption releases it. On arrival the [page observer](../lib/pageLoadingHold.ts) takes over for a foreground `data-route-fallback` or `data-page-loading` placeholder. Banners, concealed panes, the gallery under a detail, local spinners and refreshes that keep their data do not hold the fill. The background is decorative; the content owns loading announcements.

| Component | Role |
| --- | --- |
| Determinate meter, vote ratio | `feedback`: `PROGRESS_SPRING`, tone `fastEffects`. At batch completion retire Stop immediately. For batch completion and level rollover, wait for the actual fill transform; no transition means no wait. Use `COMPONENT_SPRING_MS.progress` at slow speed only as a watchdog. |
| App-bar fill | `feedback`: move two overlapping, phase-offset waves in opposite directions at the front of a single full-height fill. Keep the two masks 48 and 60 dp wide at every viewport width. On completion, ease the last stretch over 1.5 `layout` periods. After one `layout` period, let the colour return on the critically damped `PROGRESS_SPRING`. A new wait starts at the left without reversing a previous fade. Reduced fades the whole background without travel. Off swaps it immediately. |
| Indeterminate spinner / loading dots | `--ease-loop`; the off tier keeps only the ring's turn, over a fade instead of a dash |
| M3E morphing `LoadingIndicator` | 7-shape polygon morph (`650 ms` cadence, `ζ = 0.6, k = 200` spring + `50°` linear / `90°` spring dual rotation) on one shared rAF clock with frame-0 `autoPause` handoff sync and pause-preserving resume; delayed arrival splits `fastEffects` opacity + `fastSpatial` scale and settled dismissal retreats on `fastEffects`; reduced uses critically damped `ζ = 1.0`; off (and `custom` with `data-motion-feedback="off"`) freezes on `SoftBurst` with a slow `4 s` CSS turn and disables scale |
| Skeleton shimmer | `--ease-skeleton-sweep` angled highlight sheen (`--md-sys-skeleton-sheen` / `--md-sys-skeleton-overlay-sheen`) with zero-lag negative phase stagger (`--skeleton-delay`); reduced slows to 1.5× cadence |
| Statistics line revelation | `defaultEffects` clip reveal; reduced fades and off paints the final line |
| Theme control glyph | Grow the disc and cut a crescent from its upper-right rim on `defaultSpatial`, separated by `HANDOFF_MS`. Reverse both from the painted pose. Standard `ambient` hover turns the rays and twinkles the star, returning on `fastSpatial`; touch never starts a loop. Christmas adds a cross-glint and holly on the bell. Reduced and off feedback show static Material glyphs. | `components/icons/SchemeGlyph.tsx` |

## Ambient seasonal motion

| Component | Behaviour and tier contract | Reference |
| --- | --- | --- |
| Winter snowfall and starlight | Lazy-loaded on idle via `ChristmasAmbienceHost` at the bottom of the content host (`z-christmas-ambience: 0`, directly over `<section>`'s `bg-surface` and strictly beneath `<ScrollArea>` and all page content, clear of the docked sidebar and app bar) only while `palette === 'christmas'`, festive effects are enabled, `ambient` tier is not `off`, and Data Saver is off; inactive palettes pay 0 B of JS. Twenty pure CSS/SVG geometric particles (6-point snow crystals, 8-point stars and 4-point starlight diamonds; throttled to 12 below `48rem`) distributed naturally across the full content canvas over three depth planes animate `translate3d` and `opacity` scaled by `--motion-scale-ambient`, pausing (`animation-play-state: paused`) when hidden, under modal/lightbox layers or during Hero flights (`useCompanionPresence` and `getImageHeroRuntime().phase !== 'gallery-idle'`), and fading out on `/admin`. Under `reduced` ambient motion, swaps to six serene stationary starlight flecks scattered across the content backdrop (4 below `48rem`); under `off`, `data-festive="off"`, Data Saver or `forced-colors: active`, unmounts/hides completely | `components/ChristmasAmbienceHost.tsx`, `components/ChristmasAmbience.tsx` |
| Wordmark festive ornaments | Subtle `640 ms` hover/focus nod (`-5°` / `+2°`) on the `christmas` Santa hat perched on `Logo`'s initial `P` and `720 ms` twinkle (`scale` + `90°` symmetric quarter-turn from `12°` to `102°`) on the trailing warm-gold 4-point star, both scaled by `--motion-scale-ambient` and static under `reduced` and `off` ambient tiers | `components/AppLayout.tsx`, `app/globals.css` |

The loop and ripple clocks are documented exceptions. A new component reuses a role from this table; verification follows [Motion system](motion-system.md#verification).
