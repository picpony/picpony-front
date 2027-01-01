# Typography and copy

Type roles, rendered rich text and Chinese UI wording. Controls are specified in [Primitives](primitives.md).

## Typography

Use the fifteen M3 roles: `text-display-*`, `text-headline-*`, `text-title-*`, `text-body-*` and `text-label-*`. Do not use generic text sizes or add a separate font-weight utility over a role.

Each role owns its weight, size, tracking and line height. Render exactly one role per element; `cn` joins classes without resolving conflicts.

| Role family | Regular → emphasized weight |
| --- | --- |
| `label-*`, `title-*`, `headline-*` | 500 → 700 |
| `display-*`, `body-*` | 400 → 500 |

Headings use their role's normal weight unless the call site explicitly chooses its emphasized form. Semantic heading level does not set the visual role.

Use `headline-s` for page titles, full-route status titles and dialog headings. Profile names alone step to `headline-m` outside [compact columns](layout.md#page-rhythm). Use `title-l` for panel and in-page status titles, `title-m-emphasized` for sections, `title-s` for grouped-list captions, `label-m` for field and metadata captions, and `body-m` for supporting prose. A 4 dp step binds a caption to its value. Never use a boundary ink for small text.

### Font stack

Geist supplies Latin glyphs; `--font-han` supplies Han glyphs in both sans and monospace stacks.

- Outside Windows, prefer system fonts: PingFang SC, Noto Sans CJK / Source Han Sans, then script-aware sans-serif. The Noto Sans SC web font is last.
- On Windows, `html[data-os='windows']` puts the web font first, with Microsoft YaHei as the loading fallback.
- SSR and the pre-paint script must agree on the OS marker.
- Keep PingFang SC out of the Windows stack and do not explicitly prefer HarmonyOS Sans: manually installed single-weight files can override the entire weight range.

## Rich-text rhythm

`MarkdownRenderer` and `BBCodeRenderer` share stylesheet rules through `.rich-text-content` and `.bbcode-content`. Renderers do not independently style their output.

PicPony posts, replies and comments use explicit `format="bbcode"`. Derpibooru Markdown uses the Markdown path. Direct messages use the separate plain-text model described in [Surfaces](surfaces.md#chat-content).

A tag's description, a site announcement's body and a system notification's body are Markdown
written in `MarkdownEditor` and read through `MarkdownRenderer`; banner announcements stay plain.
The announcement modal, history and admin preview render the same Markdown source. Never infer
a content format from tags or inject a response as raw HTML.

A newline is a line break; a blank line starts a paragraph. `bbcodeToSafeHtml`, `remarkHardBreaks` and `htmlToBBCode` preserve that round trip. Drop break-only paragraphs and line breaks adjacent to block boundaries.

| Element | Block margin |
| --- | --- |
| Paragraph | `0.75em` |
| Heading | `1.25em 0.5em` |
| List | `0.75em`, plus `1.5em` start padding |
| List item | `0.25em` |
| Image, video, quote, code block, table | `1em` |

The host names a type role: post body `body-l`, reply `body-m`. Keep first/last-child margin resets. Restore list markers removed by preflight; use `on-surface-variant` for them.

### Colour, media and links

- Writer-selected colour uses `data-ink` and `--rt-ink`, with stylesheet lightness adjustment under `@supports`; never direct inline `color`.
- Background highlights use `data-highlight`, `--rt-highlight` and a pre-blended `--rt-highlight-fallback` (35% of the input alpha) for Chrome 109, upgraded by `color-mix(in oklab, ...)` under `@supports`.
- Supported uploaded images use the optimizer, load lazily and retain a placeholder until `complete && naturalWidth > 0`.
- An image outside a link is a real `.rt-image` button opening `PicLightbox`. Inside a link, the link owns activation.
- Canonical in-app PicPony links route through `lib/richTextLinks.ts`; external links open separately.
- Quote colour is relative to the host through `--rt-quote-surface`. The default is `surface-container-high`; a higher host supplies its own value. Attribution text uses `on-surface-variant`.

### Editor

`RichTextEditor` exposes only formats the renderer supports: emphasis, colour/highlight, two heading levels, lists, alignment, links, images and tables.

Do not restore unsupported font size, indent, image-width or full-width-table controls.

`format="markdown"` is the editor for a field stored as Markdown and read back through
`MarkdownRenderer` — a tag's description, an announcement's or a notice's body. Import it as
`MarkdownEditor`. It offers what Markdown has: emphasis, two heading levels, lists, quotes, code
blocks, links, images and tables — no colour, alignment or underline. An upload is published once
the saved content references it: a post, a comment, a profile, and the three admin fields above
each bind the asset (backend `media::Target`). `lib/markdown.ts` converts between the value and
the document and loads in its own chunk.

Import through `dynamic()` with `EditorPlaceholder` from `RichTextEditorShell`. The public handle is `focus()`; `size` selects the post/reply/compact editing area.

Uploading is not complete until the image has been inserted. Keep submit gated through preview preparation; a change of editor, account or picture must not let the old insertion complete in the new draft.

The editor and placeholder share the filled field’s four 8 dp corners, toolbar and
minimum height. Editing uses `body-l` at both sizes; `.rich-text-content` supplies the same
paragraph, heading, list, link, quote and table treatment as published content (with a CJK-friendly
`0.2em` underline offset and `1px` thickness on prose links).
The engine is Tiptap (`components/richTextExtensions.ts` owns the one schema the editor, the
published post and the test fixtures speak); the toolbar, its panels and every command are this
repository's own DOM, so nothing of the engine's interface ships.

`components/RichTextEditor.css` scopes the editor to the field and stays behind the editor's
lazy boundary. The writing area follows the text field’s horizontal inset. Pass validation text
as `error`; `Field` owns the support row. The editor keeps external `describedBy` IDs alongside
that row. Panel fields have their own validation.

Use `IconButton size="sm"` with `touch-size` for all tools, including `更多格式`. The toolbar
keeps 4 dp insets and measures the actual buttons and gaps. Remove dividers before moving
less frequent tools into a second section. Opening it keeps the first row in place.
Format toggles report `aria-pressed`; popup triggers and the disclosure use `aria-expanded`
and the same selected shape. One-shot commands stay neutral.

`RichTextEditorPanels` uses `Popover`, `Menu`, `Modal`, `Input`, `Button` and `IconButton` for
every editor panel, including contextual link, image and table actions. Shared components own
motion, placement, scrolling, focus, Escape/outside dismissal and dialog history.

The image menu opens on click, tap, Enter, Space or ArrowDown, never on hover. It stays open
when the pointer leaves; selection, trigger activation, Escape or outside dismissal closes it.
Clicking the same image, link or table cell can reopen its actions without changing the selection.
Escape dismisses the active menu even when the editing area still has focus. Colour choices
support arrow keys, Home and End.

Link, image and table panels preserve the editing selection and the active field boundary.
Forms report validation errors at each field. Modal commands run after the dialog exits.
When inserting a link, a changed label replaces just the selected text. An unchanged or blank
label keeps the selection and its formatting, or uses the URL if nothing is selected. Undoing
the insertion leaves the preceding typing intact.

Toolbar pointer presses, including `更多格式`, preserve the editing caret. Activating the same
popup trigger again closes its panel and restores the selection. When a resize folds a focused
tool away, focus moves to `更多格式`. A detached popup closes; a modal stays open. In a reply,
Ctrl/⌘+Enter inside a portalled panel must not send the draft.

Undo and redo are disabled when their history stack is empty; an external content replacement
starts a new history baseline.
`Collapse` reveals the extra tools and makes them inert on close. `FollowHeight` tracks wrapping
inside that section. The disclosure arrow turns on `fastSpatial`; the other glyphs stay still.

## Copy

The product UI is Chinese. These rules apply to strings, including loading, confirmation and error states.

| Concern | Rule |
| --- | --- |
| Ellipsis | `…`, not `...` |
| Chinese punctuation | `：`, `，`, `（）`; preserve Latin identifier syntax where needed |
| Latin beside CJK | One space: `图片 ID`, `API Key` |
| Toast | No final `！` |
| Confirmation body | `确定要…吗？`, using the formal demonstratives `此` / `该`; no decorative brackets |
| Confirmation title / button | `确认X` / `确认` |
| Destructive verbs | `删除` destroys a record; `移除` detaches; `清空` empties |
| Success | `已<verb>` |
| Completed batch | `已<verb> N 张`, optionally `，M 张失败`, from `runSummary` |
| Load failure title | `{X}加载失败` |
| Item removal label | `移除 {label}` |
| Error detail / retry | `lib/api/errors.ts`, using `apiErrorMessage` and retry classification |

Do not duplicate a completed batch's toast in a second live region. Use `useConfirm` / `usePrompt` instead of reimplementing their wording and behaviour.

## Verification

Run `bun run check`. Rich-text changes use `tests/unit/richText.test.mjs`, `tests/unit/sanitizeHtml.test.mjs` and `tests/unit/bbcodeSecurity.test.mjs`;
browser sanitization, security and editor menus, dialogs, selection and motion also use `bun run test:sanitize`, `bun run test:security` and `bun run test:editor`. Renderer geometry
and font changes need browser inspection in both schemes. Follow
[CSS verification](../css-traps.md) for stylesheet changes.
