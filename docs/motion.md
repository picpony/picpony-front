# Component motion

Role assignments for shared components. Selection rules and preferences are defined in [Motion system](motion-system.md); numeric definitions stay in [lib/spring.ts](../lib/spring.ts).

## Controls and feedback

**A drawer's row glyph plays its gesture on the row's arrival, not on the press**: the row's own destination has become the page on screen, so its 正在打开 has finished and the page is entered. The gesture starts in a layout effect, so it owns the style before the solid-style hook would snap the glyph solid; a press on a row starts nothing, and an icon-only row keeps its glyph mounted under the progress ring so it is still there to play. The app bar's own glyphs strike on click. [rowGlyph.ts](../components/icons/rowGlyph.ts) owns the trigger.

**The trigger is also the tier gate**, and it is the one place a new icon inherits it: `glyphMotion()` (in [appearance.ts](../lib/appearance.ts)) is false at 减弱 and 关闭, so neither the arrival nor the click calls the glyph's `strike` at all — the glyph arrives in the style its row asks for, and an outline becomes solid as a commit rather than as a spread. A glyph that wires its own listener instead of going through the hook (the app bar's sidebar toggle) asks `glyphMotion()` itself.

| Component or property | Arrival / change | Departure | Reference |
| --- | --- | --- | --- |
| Hover, focus, state layer, ink | `fastEffects` | `fastEffects` | State layers |
| Ripple | 75 ms linear fade-in; soft-feathered fast-launch decelerating wave (`cubic-bezier(0.2, 0.8, 0.4, 1)`), held while pressed | 220 ms standard-eased dissolve (`cubic-bezier(0.4, 0, 0.2, 1)`) after spread (140 ms cancel) | `lib/ripple.ts` |
| Button / icon-button pressed or selected corner | `defaultEffects` | `defaultEffects` | `Button.kt`, `IconButton.kt` |
| Switch handle | `fastSpatial` for travel, press and release; colour `fastEffects` | `fastSpatial` | `Switch.kt`; sprung press is a project refinement |
| Radio dot, checkbox pop, badge pop, reaction fill, icon swap | `fastSpatial`; opacity `fastEffects`; radio ring colour `defaultEffects` | Assigned effects fade | `RadioButton.kt` |
| Checkbox mark / box | Mark `defaultSpatial`, box `defaultEffects` | Box `fastEffects`; mark uses `CHECK_SNAP_DELAY_MS` | `Checkbox.kt` |
| Slider handle ink | `fastSpatial` press/focus narrowing inside a fixed box | `fastSpatial` restoration | `Slider.kt` (`ThumbContent`) |
| Slider select jump | `fastSpatial` for handle translation and track clips; drag and keyboard input stay immediate | Release does not restart motion | [Slider](design/layout.md#slider); project addition |
| Captcha handle reset | `fastSpatial`; refresh after completion with the shared watchdog | No additional puzzle motion | Control feedback |
| Icon rotation, including dismiss | `fastSpatial` | `fastSpatial` | Project mapping |
| App-bar message bell | `BELL_SPRING`: a click strikes the bell and its clapper, which swing from the pivot above the glyph and ring down, the clapper at twice the angle; reduced and off play none of it | Rings down to rest | `components/icons/BellGlyph.tsx` |
| Drawer 消息 bell | The same strike — the row plays it on its arrival — and an outlined bell fills while it rings: a circle spreads from the upper inside on `PROGRESS_SPRING` until the silhouette is solid, and holds until the row leaves | Solid until the row leaves, then the solid layer fades out and the outline comes up under it on `defaultEffects` — after the gesture has finished, when one is still running | `components/icons/BellGlyph.tsx` |
| Drawer 首页 house | `fastSpatial` twice: the door comes down to half its height about the foot of its frame — in height only, its width untouched — and opens again, the opening starting 60% of the way through the contraction, and as it opens the house fills from the door's own frame on `defaultSpatial`; reduced and off play none of it | Solid until the row leaves, then the solid layer fades out and the outline comes up under it on `defaultEffects` — after the gesture has finished, when one is still running | `components/icons/HomeGlyph.tsx` |
| Drawer 论坛 bubbles | `slowSpatial` once: the hollow front bubble fills in a circle opening from the middle of its underside until the whole bubble is the filled glyph's; the bubbles themselves keep still — the fill is the whole gesture; reduced and off play none of it | Solid until the row leaves, then the solid layer fades out and the outline comes up under it on `defaultEffects` — after the fill has finished, when one is still spreading | `components/icons/ForumGlyph.tsx` |
| Drawer 发布图片 cloud | `fastSpatial` twice: the arrow leaves through the cloud's own top — the cloud masks it, so it never leaves the icon — and comes back in under its floor, growing to the filled glyph's size, the return starting 60% of the way through the flight out, while the cloud fills from its floor outward in a circle on `defaultSpatial`; reduced and off play none of it | Solid until the row leaves, then the solid layer fades out and the outline comes up under it on `defaultEffects` — after the gesture has finished, when one is still running | `components/icons/UploadGlyph.tsx` |
| Drawer 发布帖子 plus | `defaultSpatial` twice: the plus grows until its arms cover the whole page, and a plus opens inside it from nothing, turning a quarter as it grows, the second move starting 60% of the way through the first; a solid glyph only replays the turn; reduced and off play none of it | Solid until the row leaves, then the solid layer fades out and the outline comes up under it on `defaultEffects` — after the gesture has finished, when one is still running | `components/icons/NoteAddGlyph.tsx` |
| Drawer 我的收藏 bookmark | `fastSpatial` twice: the edge of the sheet behind — the lines on the lower left — loses its outer side and thins toward the upper right, and the whole glyph leans to the lower left, then both come back, the return starting 85% of the way through the lean, while the card in front fills in a circle opening from its lower-left corner on `defaultSpatial`; reduced and off play none of it | Solid until the row leaves, then the solid layer fades out and the outline comes up under it on `defaultEffects` — after the gesture has finished, when one is still running | `components/icons/FavoritesGlyph.tsx` |
| Drawer 标签订阅 bars | `defaultSpatial` once: the box fills in a circle opening from the top of its inside until it is the solid one; the two bars on top keep still — the fill is the whole gesture; the play mark is ink where the fill has not reached and a hole where it has, because Material ships one path for both of this glyph's styles; reduced and off play none of it | Solid until the row leaves, then the solid layer fades out and the outline comes up under it on `defaultEffects` — after the fill has finished, when one is still spreading | `components/icons/SubscriptionsGlyph.tsx` |
| Drawer 任务 trophy | `defaultSpatial` once: a circle opens from the bottom of the hollow the outlined glyph leaves in the cup and spreads over the whole silhouette until the glyph is the solid one; the trophy itself does not move, and a solid glyph has nothing left to fill; reduced and off play none of it | Solid until the row leaves, then the solid layer fades out and the outline comes up under it on `defaultEffects` — after the fill has finished, when one is still spreading | `components/icons/TasksGlyph.tsx` |
| Drawer 屏蔽组 shield | `defaultSpatial` once: a circle opens from the shield's point at the bottom and spreads upward until the glyph is the solid one; the shield itself does not move, and a solid glyph has nothing left to fill; Material draws the solid shield a unit larger all round, so the fill takes the glyph to that silhouette as it covers the hollow; reduced and off play none of it | Solid until the row leaves, then the solid layer fades out and the outline comes up under it on `defaultEffects` — after the fill has finished, when one is still spreading | `components/icons/BlockGroupsGlyph.tsx` |
| Drawer 标签组 bookmark | `fastSpatial` twice: the edge of the sheet behind — the lines on the upper right — loses its outer side and thins toward the lower left, and the whole glyph leans to the upper right, then both come back, the return starting 85% of the way through the lean, while the bookmark in front fills in a circle opening from its upper-right corner on `defaultSpatial`; reduced and off play none of it | Solid until the row leaves, then the solid layer fades out and the outline comes up under it on `defaultEffects` — after the gesture has finished, when one is still running | `components/icons/TagGroupsGlyph.tsx` |
| Drawer 浏览历史 ring | `slowSpatial` once, launched at ω/2ζ — the rate where that spring stops accelerating, so the ring leaves at its top speed and only slows into place (fast, then slow) instead of gathering speed first: the ring turns a full circle the way its own arrow points, about the ring's centre, so the circle stays where it is and only the arrow and the gap in it travel; the hands keep their time; an arrival landing mid-turn carries on round to the next pose it rests at; reduced and off play none of it | Back to rest on the same move | `components/icons/HistoryGlyph.tsx` |
| Drawer 设置 gear | `slowSpatial` once, launched at ω/2ζ — the same turn the history ring makes, so the two glyphs keep one clock — and `defaultSpatial` for the fill: the gear turns a full circle while a circle opens from its hub and spreads until the glyph is the solid one; Material draws the solid gear as a plainer body, so the fill brings that body with it; reduced and off play none of it | Solid until the row leaves, then the solid layer fades out and the outline comes up under it on `defaultEffects` — after the gesture has finished, when one is still running | `components/icons/SettingsGlyph.tsx` |
| Drawer 金币商店 shopfront | `defaultSpatial` once: a circle opens from the left end of the awning's hollow and spreads along the band until the hollow is the solid one; the shopfront itself does not move, the door stays a hole in both styles, and a solid glyph has nothing left to fill; reduced and off play none of it | Solid until the row leaves, then the solid layer fades out and the outline comes up under it on `defaultEffects` — after the fill has finished, when one is still spreading | `components/icons/StoreGlyph.tsx` |
| Drawer 管理面板 blocks | `fastSpatial` twice: the two short blocks — upper right and lower left — lengthen and the two long ones — upper left and lower right — shorten, each column's seam sliding as one so the gaps and the glyph's bounds keep still, and both come back, the return starting 85% of the way through the trade, while each block's inner plane extends the way its own edge moves, from the wall it stands on across its window until the block is the solid one, a spread on `defaultSpatial`; a solid glyph only replays the trade; reduced and off play none of it | Solid until the row leaves, then the solid layer fades out and the outline comes up under it on `defaultEffects` — after the gesture has finished, when one is still running | `components/icons/DashboardGlyph.tsx` |
| App-bar search glyph | `fastSpatial` twice: the magnifier lifts about the end of its handle and settles back, the second move starting 85% of the way through the first, while a glint crosses the glass inside the rim on `--ease-sweep` over the lift's clock; the drawer's 搜索 row plays the same lift on the row's arrival; reduced and off play none of it | Back to rest on the second move | `components/icons/SearchGlyph.tsx` |
| App-bar sidebar toggle glyph | `fastSpatial` in, `defaultSpatial` out: each bar contracts to a little over half its length about the glyph's centre and then unfolds, the unfolding starting 85% of the way through the contraction and the three staggered top to bottom by `HANDOFF_MS`; reduced and off play none of it | Full length on the second move | `components/icons/MenuGlyph.tsx` |
| Grid selection mark | Box `fastSpatial`, colour `fastEffects` | `fastEffects` | Project mapping |
| Chip selected | Fill `fastEffects`; a filter chip's leading check opens its slot and steps the label padding on `fastSpatial`, the glyph grows on `fastSpatial` and fades on `fastEffects` | Same split | `Chip.tsx` |
| Field label and notch | Bounds `layout`, ink `fastEffects` | Same split | `.m3-field` |
| Tab indicator / content colour | Indicator `defaultSpatial`, colour `defaultEffects` | Colour `fastEffects` | `TabRow.kt`, `Tab.kt` |

## Surfaces and layout

| Component | Arrival / change | Departure | Reference |
| --- | --- | --- | --- |
| Anchored menu, listbox, tooltip | Scale `fastSpatial`, opacity `fastEffects` | Same split | `DropdownMenu`, `Tooltip.kt` |
| Toast | Travel `fastSpatial`, opacity `fastEffects`; stack `layout` | Same split | `SnackbarHost` |
| `SwapContent` | `surfaceArrival('fast')` after `HANDOFF_MS` | `fastEffects` | `AnimatedContent` |
| Dialog | `surfaceArrival('default')`; an 8 px rise with `ENTER_SCALE.surfaceReduced`, on every tier | `defaultEffects`; the same pose | Project mapping |
| Sheet, side panel, modal drawer | `defaultSpatial` with edge skirt; scrim `defaultEffects` | Surface `fastEffects`, scrim `defaultEffects`; drag dismiss `fastEffects`, settle-back `defaultSpatial` | `BottomSheet.kt`, `ModalNavigationDrawer` |
| Docked drawer / content width | `layout` | `layout` | Project mapping |
| Search suggestions | Height `slowSpatial`, fade `defaultEffects`; replacement height `layout` | Height `defaultSpatial`, fade `defaultEffects` | `rememberSearchBarState` |
| Collapsible panel | Bounds `layout`, content `defaultEffects`, both in `list` | Bounds `layout`, content `fastEffects` | `animateContentSize`, `expandVertically` |
| Banner announcement rows, `OfflineBanner` | `Collapse`: bounds `layout`, content `defaultEffects`, in `list`; a row marked `data-collapse-enter` arrives from the closed pose | `Collapse`: bounds `layout`, content `fastEffects` | [Collapse](design/primitives.md#lists-grids-and-presence) |
| `FollowHeight`, `SizeSwap`, cart spacer | `layout` | `layout` | `animateContentSize`, `SizeTransform` |
| List/grid/table placement | `layout`; new grid card `defaultSpatial` + `defaultEffects` | `fastEffects` | `Modifier.animateItem` |
| Selection / cart bar | `surfaceArrival('default')` | `fastEffects` | Project mapping |
| Gallery cascade, `Reveal` | `surfaceArrival('default')`, `STAGGER` | No separate exit | Project mapping |

## Navigation and media

| Transition | Roles |
| --- | --- |
| Tab strip and following controls | `PAGER_SPRING`, launched at half its rate; reduced controls change position through an effects fade |
| Lightbox swipe / zoom | `PAGER_SPRING` / `layout` |
| Fullscreen lightbox | Bottom arrival `slowSpatial`, opacity `slowEffects`; exit `defaultEffects`. Shell depth follows `slowSpatial` and returns on `defaultEffects`; see [Fullscreen image viewer](transitions.md#fullscreen-image-viewer) |
| Route fade through | Exit `fastEffects`, rise `defaultEffects`; arrival `slowEffects` after `HANDOFF_MS` |
| Hero, forum and folder container transform | `FLIGHT_SPRING` both ways; interruption retains the appropriate current pose/velocity |
| Hero gallery depth | Full `FLIGHT_SPRING` progress, with the depth and pivot defined in [Hero engine](hero.md#window-content-and-interruption) |
| Late detail content | `defaultEffects`, opacity only at its final position |
| Detail tag rows and optional sections filling | Bounds `layout` in `list`; actions and the regular tag heading stay mounted |
| Hero swipe-down release | `layout`, remaining-travel timing and release velocity |
| Previous/next picture | Exit `fastEffects`; arrival `defaultSpatial` + `defaultEffects`; cancelled swipe `layout` |
| Detail without a shared card | `surfaceArrival('slow')` |
| Theme reveal | Radius spring from `lib/spring.ts`, clipped at full coverage |

## Progress

| Component | Role |
| --- | --- |
| Determinate meter, vote ratio | `PROGRESS_SPRING`; tone `fastEffects`; waiters use `COMPONENT_SPRING_MS.progress` |
| Top loading bar | `layout`, so completion does not wait for a slow progress settle |
| Indeterminate spinner / loading dots | `--ease-loop`; the off tier keeps only the ring's turn, over a fade instead of a dash |
| M3E morphing `LoadingIndicator` | 7-shape polygon morph (`650 ms` cadence, `ζ = 0.6, k = 200` spring + `50°` linear / `90°` spring dual rotation) on one shared rAF clock with frame-0 `autoPause` handoff sync and pause-preserving resume; delayed arrival splits `fastEffects` opacity + `fastSpatial` scale and settled dismissal retreats on `fastEffects`; reduced uses critically damped `ζ = 1.0`; off (and `custom` with `data-motion-feedback="off"`) freezes on `SoftBurst` with a slow `4 s` CSS turn and disables scale; concealed tab panes and `inert` overlays suspend both rAF and CSS rotation |
| Skeleton shimmer | `--ease-skeleton-sweep` angled highlight sheen (`--md-sys-skeleton-sheen` / `--md-sys-skeleton-overlay-sheen`) with zero-lag negative phase stagger (`--skeleton-delay`); reduced slows to 1.5× cadence; concealed tab panes, `inert` overlays and `hidden` subtrees pause playback |
| Statistics line revelation | `defaultEffects` clip reveal; reduced fades and off paints the final line |
| Theme control glyph | Swap: the disc grows and then opens a hollow to become the crescent, both steps on `defaultSpatial`, the second starting 85% of the way through the first, undone in the opposite order on the way back. Written as SVG attributes, because the theme wipe's view transition freezes CSS transitions. Under the pointer the rays turn and the star twinkles on the ambient scale, and both travel home on `fastSpatial` when it leaves. Reduced and off do not get a quieter morph: they keep the glyph this control had before it learned to morph, Material's own sun and moon turned in by `animate-icon-swap` on a press | `components/icons/SchemeGlyph.tsx` |

The loop and ripple clocks are documented exceptions. A new component reuses a role from this table; verification follows [Motion system](motion-system.md#verification).
