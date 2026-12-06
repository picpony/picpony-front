# Component motion

Role assignments for shared components. Selection rules and preferences are defined in [Motion system](motion-system.md); numeric definitions stay in [lib/spring.ts](../lib/spring.ts).

## Controls and feedback

| Component or property | Arrival / change | Departure | Reference |
| --- | --- | --- | --- |
| Hover, focus, state layer, ink | `fastEffects` | `fastEffects` | State layers |
| Ripple | 75 ms linear fade-in; soft-feathered fast-launch decelerating wave (`cubic-bezier(0.2, 0.8, 0.4, 1)`), held while pressed | 220 ms standard-eased dissolve (`cubic-bezier(0.4, 0, 0.2, 1)`) after spread (140 ms cancel) | `lib/ripple.ts` |
| Button / icon-button pressed or selected corner | `defaultEffects` | `defaultEffects` | `Button.kt`, `IconButton.kt` |
| Switch handle | `fastSpatial` for travel, press and release; colour `fastEffects` | `fastSpatial` | `Switch.kt`; sprung press is a project refinement |
| Radio dot, checkbox pop, badge pop, reaction fill, icon swap | `fastSpatial`; opacity `fastEffects`; radio ring colour `defaultEffects` | Assigned effects fade | `RadioButton.kt` |
| Checkbox mark / box | Mark `defaultSpatial`, box `defaultEffects` | Box `fastEffects`; mark uses `CHECK_SNAP_DELAY_MS` | `Checkbox.kt` |
| Slider handle ink | `fastSpatial` press/focus narrowing inside a fixed box | `fastSpatial` restoration | `Slider.kt` (`ThumbContent`) |
| Slider pointer travel | Track clicks use `fastSpatial` with tight C² rubber-band overhang (`7 dp` default / `5 dp` compact) at `0%` / `100%`; drags never bounce — continuous drags use a 1-frame (`τ = 16 ms`) rAF smoother and discrete stop drags glide monotonically on critically damped `defaultEffects` (instant reversal, forward momentum on sweeps, stationary-handle crossing swap); keyboard and external updates stay immediate | Release does not restart motion | [Slider](design/layout.md#slider); project addition |
| Captcha handle reset | `fastSpatial`; refresh after completion with the shared watchdog | No additional puzzle motion | Control feedback |
| Icon rotation, including dismiss | `fastSpatial` | `fastSpatial` | Project mapping |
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
