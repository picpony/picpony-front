/**
 * Shared BBCode and announcement HTML sanitization fixtures used by both the pure Node unit tests
 * (`tests/unit/bbcodeSecurity.test.mjs`, `tests/unit/sanitizeHtml.test.mjs`) and the browser
 * Playwright suites (`tests/browser/security.mjs`, `tests/browser/sanitizeHtml.mjs`).
 */

export const BBCODE_ATTACKS = [
  '[img]https://example.invalid/[url=/onerror=globalThis.__picpony_review_marker=1//]x[/url][/img]',
  '[url=[img]x[/img]]text[/url]',
  '[img]x" onerror="alert(1)[/img]',
  '[url=https://example.test/" onclick="alert(1)]click[/url]',
  '[url=javascript:alert(1)]click[/url]',
  '[url=java\tscript:alert(1)]click[/url]',
  '[url=java\nscript:alert(1)]click[/url]',
  '[url=javascript&#58;alert(1)]click[/url]',
  '[url=javascript&colon;alert(1)]click[/url]',
  '[url]data:text/html,<script>alert(1)</script>[/url]',
  '[img]data:image/svg+xml,<svg onload="alert(1)">[/img]',
  '[color=red;position:fixed;inset:0]content[/color]',
  '[color=url(https://example.test/)]content[/color]',
  '[bg=red;position:fixed;inset:0]content[/bg]',
  '[bg=url(https://example.test/)]content[/bg]',
  '[color=rgb(1,2,3);--x:url(https://example.test/)]content[/color]',
  '[url=https://example.test/][img]https://example.test/a.png" onerror="alert(1)[/img][/url]',
  '[quote="<img src=x onerror=alert(1)>"]body[/quote]',
  '[code]<img src=x onerror=alert(1)>[url=javascript:alert(1)]x[/url][/code]',
  '<svg><style><img src=x onerror=alert(1)></style></svg>',
];

export const BBCODE_SAMPLES = [
  '[b]outer[b]inner[/b]tail[/b]',
  '[i]italic[/i] [u]underlined[/u] [s]struck[/s]',
  '[url=https://example.test/?a=1&b=2][b]label[/b][/url]',
  '[url=https://outer.test][url=https://inner.test]nested[/url][/url]',
  '[img]/uploads/example.png?a=1&b=2[/img]',
  '[quote="Alice"]first\n\n[code][b]literal[/b]\n\n<script>x</script>[/code][/quote]\n\nreply',
  '[list=1][*]one[*]two[list][*]nested[/list][/list]',
  '[color=rgb(1, 2, 3)]colour[/color]',
  '[table][tr][th]heading[/th][td][b]cell[/b][/td][/tr][/table]',
  'line 1\nline 2\n\nparagraph 2',
  '[quote]before[quote]inside[/quote]after[/quote]reply',
  '[h2]heading[/h2][p]paragraph[/p]',
  '[center]centred[/center][right]right[/right]',
  '[bg=yellow]highlight[/bg] [color=rgba]lost colour[/color]',
  '[div][p][br][/p]\n[p]after a blank paragraph[/p]\n[/div]',
];

/**
 * Inputs exercised through wangEditor normalization -> `htmlToBBCode` -> renderer roundtrips.
 * Covers every toolbar construct (R6-043): alignment, highlight, colour+highlight, table, both
 * list types, heading, image, link, and quote.
 */
export const BBCODE_EDITOR_SOURCES = [
  'first\n\nsecond',
  'line 1\nline 2\n\nparagraph 2',
  '[b]bold[/b] [i]italic[/i] [u]underlined[/u] [s]struck[/s]',
  '[code][b]literal[/b]\n\n<script>x</script>[/code]',
  '[center]centred[/center]\n\n[right]right side[/right]',
  '[bg=rgb(255, 235, 59)]highlight[/bg] and [bg=rgb(0, 0, 0)][color=rgb(231, 95, 51)]both[/color][/bg]',
  '[table][tr][th]名称[/th][th]日期[/th][/tr][tr][td]a[/td][td]b[/td][/tr][/table]',
  '[list][*]one[*]two[/list]\n\n[list=1][*]first[*]second[/list]',
  '[h2]heading[/h2]\n\nparagraph',
  '[img]https://picpony.top/uploads/forum/example.png[/img]',
  '[url=https://example.test/?a=1&b=2]link[/url] after',
  '[quote="Alice"]body[/quote]',
];

/** Direct `htmlToBBCode` CSSOM / escaping / unsafe-scheme conversion fixtures. */
export const BBCODE_HTML_CONVERSIONS = [
  [
    '<p style="text-align: center;">居中的段落</p><p style="text-align: right;">右对齐</p>',
    '[center]居中的段落[/center]\n\n[right]右对齐[/right]',
  ],
  ['<p><span style="background-color: rgb(216, 68, 147);">高亮文字</span></p>', '[bg=rgb(216, 68, 147)]高亮文字[/bg]'],
  [
    '<p><span style="color: rgb(231, 95, 51); background-color: rgb(216, 68, 147);">两者</span></p>',
    '[bg=rgb(216, 68, 147)][color=rgb(231, 95, 51)]两者[/color][/bg]',
  ],
  ['<p><span style="color: rgba(1, 2, 3, 0.5);">半透明</span></p>', '[color=rgba(1, 2, 3, 0.5)]半透明[/color]'],
  ['<p>第一行<br>第二行</p><p>第二段</p>', '第一行\n第二行\n\n第二段'],
  ['<p><a href="https://example.test/a]b c">x</a></p>', '[url=https://example.test/a%5Db%20c]x[/url]'],
  ['<p><a href="javascript:alert(1)">x</a> <img src="data:image/png;base64,AAAA"></p>', 'x'],
  ['<p><br></p><p>after a blank line</p><p><br></p>', 'after a blank line'],
];

export const HTML_ATTACKS = [
  '<img src=x onerror="globalThis.__reviewExecuted=1">',
  '<a href="javascript:globalThis.__reviewExecuted=1">click</a>',
  '<a href="java&#x09;script:globalThis.__reviewExecuted=1">click</a>',
  '<a href="&#x6a;avascript&colon;globalThis.__reviewExecuted=1">click</a>',
  '<a href="tel:12345">call</a>',
  '<a href="//evil.test/x">proto-rel</a><a href="/\\evil.test/x">backslash</a>',
  '<img src="mailto:a@example.test">',
  "<img src=\"data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' onload='alert(1)'/>\">",
  '<svg><a xlink:href="javascript:alert(1)">SVG</a><script>alert(1)</script></svg>',
  '<math><mtext><table><mglyph><style><!--</style><img title="--><img src=1 onerror=alert(1)>">',
  '<iframe srcdoc="<script>alert(1)</script>"></iframe><object data="/api.php"></object><embed src="/x.swf">',
  '<p style="position:fixed;inset:0;background:url(https://example.invalid/)">text</p>',
  '<form id="location"><input name="cookie" autofocus onfocus="alert(1)"></form>',
  '<form><input name="attributes"><input name="firstChild"><input name="nextSibling"><input name="localName"><img src=x onerror="globalThis.__reviewExecuted=1"></form>',
  '<a id="location" name="document" href="https://example.test">link</a>',
  '<style>body{display:none}</style><script>globalThis.__reviewExecuted=1</script><noscript><img src=x onerror="globalThis.__reviewExecuted=1"></noscript><p>visible</p>',
  '<video src=x onerror=alert(1)><source src=x onerror=alert(1)></video>',
  '<template><img src=x onerror=alert(1)></template>',
  '<title>secret-title</title><textarea>secret-textarea</textarea><xmp>secret-xmp</xmp><p>visible</p>',
];

export const HTML_ARTICLE =
  '<h2>公告</h2><p>正文 <strong>重点</strong> <em>强调</em> <a href="https://example.test/?a=1&amp;b=2">链接</a> <a href=" mailto:hi@picpony.top?subject=Hello World ">邮件</a></p><ul><li>一</li><li>二</li></ul><blockquote>引用</blockquote><table><tr><th colspan="+2">列</th><td colspan=" 2 ">值</td></tr></table>';
