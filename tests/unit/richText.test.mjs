/**
 * The forum's rich-text pipeline: what the display renders, the plain text a teaser or a quote
 * is built from, internal vs external link classification, and the Markdown line-break rule.
 * No browser, no network.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { requireTypeStripping } from '../../scripts/lib/tsResolve.mjs';
import { flush } from '../helpers/env.mjs';
import { createReactHarness, findElement, loadTsModule } from '../helpers/vmLoader.mjs';

requireTypeStripping('richText.test');

const bb = await import('@/lib/bbcode.ts');
const { remarkHardBreaks } = await import('@/lib/markdownBreaks.ts');
const { inAppHref, isAppPath, isInternalHref } = await import('@/lib/richTextLinks.ts');

test('picture comments use their source format even where the syntax resembles the other renderer', () => {
  const hooks = createReactHarness();
  const { testComponent: CommentRow } = loadTsModule('components/CommentSection.tsx', {
    expose: 'CommentRow',
    fallbackProxy: true,
    overrides: {
      ...hooks.dependencies,
      '@/components/RichTextRenderer': { default: 'RichTextRenderer' },
      '@/lib/format': { formatDateTime: String, formatDate: String },
      '@/lib/derpiMarkup': { derpiMarkdown: String, plainTextOf: String },
      '@/lib/translation': { useTextTranslation: () => ({ translation: null }) },
      '@/lib/utils': { cn: (...parts) => parts.filter(Boolean).join(' ') },
    },
  });
  const format = (source, body) => {
    const row = CommentRow({ comment: { source, body, username: 'author', id: 1 }, now: null });
    return findElement(row, (el) => el.type === 'RichTextRenderer').props.format;
  };
  assert.equal(format('picpony', '1. 首先'), 'bbcode');
  assert.equal(format('trixiebooru', '`[b]`'), 'markdown');
});

test('an image comment cannot send a partial draft, and late upload cleanup stays with its picture', () => {
  const hooks = createReactHarness();
  const posted = [];
  const { default: CommentComposer } = loadTsModule('components/CommentComposer.tsx', {
    fallbackProxy: true,
    overrides: {
      ...hooks.dependencies,
      '@/components/AuthModal': { useAuthModal: () => ({}) },
      '@/lib/hooks': { useSession: () => ({ token: 'T' }), readToken: () => 'T' },
      '@/lib/imageComments': { readCommentDraft: () => '文字草稿', replyReference: () => null },
      '@/lib/derpiMarkup': { plainTextOf: String },
      '@/lib/api/picpony': { postComment: (...args) => posted.push(args), requestId: () => 'test' },
      '@/lib/utils': { cn: (...parts) => parts.filter(Boolean).join(' ') },
    },
  });
  const render = (imageId) => {
    const tree = hooks.render(() => CommentComposer({ imageId, replyTo: { username: 'user', body: 'original' } }));
    return {
      upload: findElement(tree, (node) => node.type === 'DynamicComponent').props.onUploadingChange,
      collapse: findElement(tree, (node) => node.props?.children === '收起').props,
      send: findElement(tree, (node) => node.props?.children === '发送回复').props,
    };
  };
  const first = render(1);
  first.upload(true);
  const busy = render(1);
  assert.equal(busy.send.loading, true);
  assert.equal(busy.collapse.disabled, true);
  busy.send.onClick();
  assert.deepEqual(posted, []);
  const second = render(2);
  assert.equal(second.send.loading, false);
  second.upload(true);
  first.upload(false);
  assert.equal(render(2).send.loading, true);
  second.upload(false);
  assert.equal(render(2).send.loading, false);
  assert.equal(render(2).collapse.disabled, false);
  hooks.dispose();
});

test('BBCode conversion receives stored paths rather than the editor’s temporary previews', (t) => {
  const media = loadTsModule('lib/mediaPreview.ts', { fallbackProxy: true });
  const path = `/api/v1/media/${'a'.repeat(64)}`;
  const preview = media.rememberMediaPreview(path, new Blob());
  t.after(() => URL.revokeObjectURL(preview));
  const { testComponent: editorValue } = loadTsModule('components/RichTextEditor.tsx', {
    expose: 'editorValue',
    fallbackProxy: true,
    overrides: {
      ...createReactHarness().dependencies,
      '@/lib/mediaPreview': media,
      '@/lib/bbcode': {
        htmlToBBCode(html) {
          assert.equal(html, `<img src="${path}">`);
          return `[img]${path}[/img]`;
        },
      },
    },
  });
  const editor = { getHTML: () => `<img src="${preview}">` };
  assert.equal(editorValue(editor, null), `[img]${path}[/img]`);
});

test('rich text holds upload busy through the last image insertion and releases it on disposal', async () => {
  const hooks = createReactHarness();
  const previews = new Map();
  const events = [];
  let token = 'uploader';
  const editor = {
    getHTML: () => '',
    view: {
      dom: Object.assign(new EventTarget(), { setAttribute() {}, removeAttribute() {}, classList: { toggle() {} } }),
    },
    setEditable() {},
    on() {},
    off() {},
    chain() {
      return this;
    },
    focus() {
      return this;
    },
    setImage({ src }) {
      events.push(src);
      return this;
    },
    run() {
      return true;
    },
  };
  const { default: Editor } = loadTsModule('components/RichTextEditor.tsx', {
    fallbackProxy: true,
    overrides: {
      ...hooks.dependencies,
      react: { ...hooks.react, useImperativeHandle() {} },
      '@tiptap/react': { useEditor: () => editor },
      '@/components/Field': { Field: 'Field', useFieldControl: () => ({ control: {} }) },
      '@/lib/hooks': { readToken: () => token },
      '@/lib/bbcode': { htmlToBBCode: (value) => value },
      '@/components/richTextExtensions': { richTextExtensions: () => [] },
      '@/components/RichTextEditorShell': { EDITOR_MIN_HEIGHT: { default: [300, 300] } },
      '@/lib/forumImages': { uploadForumPicture: async (_, file) => ({ ok: true, path: file.name }) },
      '@/lib/mediaPreview': {
        storedMediaText: (value) => value,
        mediaPreview: (_, path) => new Promise((resolve) => previews.set(path, resolve)),
      },
    },
  });
  const tree = hooks.render(() =>
    Editor({
      value: '',
      onChange() {},
      onUploadingChange: (busy) => events.push(busy),
    }),
  );
  await hooks.effects();
  const input = findElement(tree, (el) => el.props?.type === 'file');
  const pick = (name) => input.props.onChange({ target: { files: [{ name }] } });
  pick('a');
  pick('b');
  await flush();
  assert.deepEqual(events, [true], 'neither upload has reached the document');
  previews.get('b')('blob:b');
  await flush();
  assert.deepEqual(events, [true, 'blob:b']);
  previews.get('a')('blob:a');
  await flush();
  assert.deepEqual(events, [true, 'blob:b', 'blob:a', false]);

  events.length = 0;
  pick('old-session');
  await flush();
  token = 'other';
  previews.get('old-session')('blob:old');
  await flush();
  assert.deepEqual(events, [true, false], 'a late preview must not enter another account’s draft');

  events.length = 0;
  pick('unmounted');
  await flush();
  hooks.dispose();
  previews.get('unmounted')('blob:unmounted');
  await flush();
  assert.deepEqual(events, [true, false], 'cleanup releases once and blocks the late insertion');
});

test('an empty paragraph is dropped, the text around it kept (R6-050)', () => {
  assert.equal(bb.bbcodeToSafeHtml('[div][p][br][/p]\n[p]after[/p]\n[/div]'), '<div><p>after</p></div>');
  assert.equal(bb.bbcodeToSafeHtml('[p][br][/p]'), '');
  assert.equal(bb.bbcodeToSafeHtml('[p]a[br][br][/p]'), '<p>a</p>');
  assert.equal(bb.bbcodeToSafeHtml('[quote][/quote]after'), '<p>after</p>');
});

test('one line-break rule: a newline is a break, a blank line a paragraph (R6-049)', () => {
  assert.equal(bb.bbcodeToSafeHtml('纯文本第一行\n纯文本第二行'), '<p>纯文本第一行<br />纯文本第二行</p>');
  assert.equal(bb.bbcodeToSafeHtml('一\n\n二'), '<p>一</p><p>二</p>');
});

test('BBCode renders alignment and highlights and keeps text colours legible (R6-043)', () => {
  assert.equal(bb.bbcodeToSafeHtml('[right]r[/right]'), '<div style="text-align:right;"><p>r</p></div>');
  assert.equal(bb.bbcodeToSafeHtml('[center]c[/center]'), '<div style="text-align:center;"><p>c</p></div>');
  assert.equal(
    bb.bbcodeToSafeHtml('[color=rgb(44, 62, 80)]ink[/color]'),
    '<p><span data-ink="" style="--rt-ink:rgb(44, 62, 80);">ink</span></p>',
  );
  assert.equal(
    bb.bbcodeToSafeHtml('[bg=rgba(216, 68, 147, 0.5)]mark[/bg]'),
    '<p><span data-highlight="" style="--rt-highlight:rgba(216, 68, 147, 0.5);--rt-highlight-fallback:rgba(216, 68, 147, 0.175);">mark</span></p>',
  );
  /* The editor is handed one span per run, carrying both. */
  assert.equal(
    bb.bbcodeToHtml('[bg=#000][color=#f00]both[/color][/bg]'),
    '<p><span style="color:#f00;background-color:#000;">both</span></p>',
  );
  assert.equal(bb.bbcodeToHtml('[center]c[/center]'), '<p style="text-align:center;">c</p>');
  assert.equal(bb.bbcodeToHtml('[img]/api/v1/media/a[/img]'), '<p><img src="/api/v1/media/a" alt="" /></p>');
});

test('a colour is a colour: functional forms pass, a bare function name and anything else do not', () => {
  for (const value of [
    '#fff',
    'red',
    'rgb(1, 2, 3)',
    'rgba(1, 2, 3, 0.5)',
    'hsl(120deg, 50%, 50%)',
    'hsla(120, 50%, 50%, .5)',
  ]) {
    assert.equal(bb.safeColor(value), value, value);
  }
  for (const value of ['rgba', 'rgb', 'hsl', 'red;position:fixed', 'url(x)', 'rgb(1,2,3);x:y', 'expression(1)']) {
    assert.equal(bb.safeColor(value), null, value);
  }
  assert.equal(bb.bbcodeToSafeHtml('[color=rgba]lost colour[/color]'), '<p>lost colour</p>');
});

test('[data-highlight] emits a pre-blended 35%-alpha fallback across all safeColor formats for Chrome 109', () => {
  const cases = [
    ['#f0a', 'rgba(255, 0, 170, 0.35)'],
    ['#f0a8', 'rgba(255, 0, 170, 0.1867)'],
    ['#d84493', 'rgba(216, 68, 147, 0.35)'],
    ['#d8449380', 'rgba(216, 68, 147, 0.1757)'],
    ['#d84493ff', 'rgba(216, 68, 147, 0.35)'],
    ['#d8449300', 'rgba(216, 68, 147, 0)'],
    ['yellow', 'rgba(255, 255, 0, 0.35)'],
    ['ReBeCcApUrPlE', 'rgba(102, 51, 153, 0.35)'],
    ['cornflowerblue', 'rgba(100, 149, 237, 0.35)'],
    ['transparent', 'rgba(0, 0, 0, 0)'],
    ['rgb(255, 235, 59)', 'rgba(255, 235, 59, 0.35)'],
    ['rgba(216, 68, 147, 0.5)', 'rgba(216, 68, 147, 0.175)'],
    ['rgb(216 68 147 / 50%)', 'rgba(216, 68, 147, 0.175)'],
    ['rgb(100%, 0%, 50%)', 'rgba(255, 0, 128, 0.35)'],
    ['hsl(120deg, 50%, 50%)', 'rgba(64, 191, 64, 0.35)'],
    ['hsla(120, 50%, 50%, .5)', 'rgba(64, 191, 64, 0.175)'],
    ['hsl(240 100% 50% / 50%)', 'rgba(0, 0, 255, 0.175)'],
    ['hsl(0, 100%, 50%)', 'rgba(255, 0, 0, 0.35)'],
  ];
  for (const [input, expected] of cases) {
    assert.equal(bb.highlightFallback(input), expected, input);
    assert.equal(
      bb.bbcodeToSafeHtml(`[bg=${input}]x[/bg]`),
      `<p><span data-highlight="" style="--rt-highlight:${input};--rt-highlight-fallback:${expected};">x</span></p>`,
      input,
    );
  }
  for (const unknown of ['notacolor', 'constructor', 'toString', '#12345', 'rgb(1, 2)', 'rgb(1, 2, 3 / 0.5)']) {
    assert.equal(bb.highlightFallback(unknown), 'transparent', unknown);
  }
  assert.equal(
    bb.bbcodeToSafeHtml('[bg=notacolor]x[/bg]'),
    '<p><span data-highlight="" style="--rt-highlight:notacolor;--rt-highlight-fallback:transparent;">x</span></p>',
  );
  assert.equal(bb.bbcodeToSafeHtml('[bg=red;position:fixed]x[/bg]'), '<p>x</p>');
});

test('pictures: responsive sources from the hook, a zoom button outside links, lazy and marked loading', () => {
  const image = (src) => ({
    src: `/_next/image?url=${encodeURIComponent(src)}&w=828&q=75`,
    srcSet: `${src} 1x`,
    sizes: '100vw',
  });
  const html = bb.bbcodeToSafeHtml('[img]/api/v1/media/a[/img]', { image, zoomable: true });
  assert.match(html, /^<button type="button" class="rt-image" data-rt-zoom="" aria-label="查看大图"><img /);
  assert.match(html, /src="\/_next\/image\?url=%2Fapi%2Fv1%2Fmedia%2Fa&amp;w=828&amp;q=75"/);
  assert.match(html, /srcset="\/api\/v1\/media\/a 1x" sizes="100vw"/);
  assert.match(html, /loading="lazy" decoding="async" data-loading=""/);
  /* Inside a link the link takes the press: no second control inside it. */
  const linked = bb.bbcodeToSafeHtml('[url=https://example.test/][img]https://example.test/a.png[/img][/url]', {
    zoomable: true,
  });
  assert.doesNotMatch(linked, /<button/);
  assert.match(linked, /^<a href="https:\/\/example\.test\/" target="_blank"/);
});

test('pictures: eagerImages loads the first N pictures eagerly and cached pictures omit data-loading', () => {
  const two = bb.bbcodeToSafeHtml(
    '[img]/api/v1/media/a[/img]\n[img]/api/v1/media/b[/img]\n[img]/api/v1/media/c[/img]',
    {
      eagerImages: 2,
    },
  );
  const imgs = [...two.matchAll(/<img [^>]+>/g)].map((m) => m[0]);
  assert.equal(imgs.length, 3);
  assert.match(imgs[0], /loading="eager" decoding="async" data-loading=""/);
  assert.match(imgs[1], /loading="eager" decoding="async" data-loading=""/);
  assert.match(imgs[2], /loading="lazy" decoding="async" data-loading=""/);

  const cached = bb.bbcodeToSafeHtml('[img]/api/v1/media/a[/img]', {
    zoomable: true,
    image: (src) => ({ src, loaded: true, width: 1200, height: 800 }),
  });
  assert.match(cached, /width="1200" height="800" alt="" loading="eager" decoding="sync" \/>/);
  assert.doesNotMatch(cached, /data-loading/);
  assert.doesNotMatch(cached, /srcset=/);
});

test('an internal link navigates in place; an external one opens beside the app (R6-040)', () => {
  const isInternal = (href) => href.startsWith('/') || href.startsWith('https://picpony.top/');
  assert.equal(
    bb.bbcodeToSafeHtml('[url=/forum/5]thread[/url]', { isInternal }),
    '<p><a href="/forum/5">thread</a></p>',
  );
  assert.equal(
    bb.bbcodeToSafeHtml('[url=https://example.test/]out[/url]', { isInternal }),
    '<p><a href="https://example.test/" target="_blank" rel="noopener noreferrer">out</a></p>',
  );
});

test('canonical in-app links resolve to app routes; short links, API and external URLs stay outside the app', () => {
  const site = 'https://picpony.top';
  assert.equal(inAppHref('/forum/21?page=2'), '/forum/21?page=2');
  assert.equal(inAppHref('https://www.picpony.top/user/3'), '/user/3');
  assert.equal(inAppHref(`${site}/pic/5`), '/pic/5');
  assert.equal(inAppHref(`${site}/favorites/shared/7/3?page=2`), '/favorites/shared/7/3?page=2');
  assert.equal(inAppHref(`${site}/search?q=pony`), '/search?q=pony');
  assert.equal(inAppHref(`${site}/settings`), '/settings');
  assert.equal(inAppHref(`${site}/shop`), '/shop');
  assert.equal(inAppHref(`${site}/stats`), '/stats');
  assert.equal(inAppHref(`${site}/subscriptions/pony`), '/subscriptions/pony');
  /* Route handlers, API endpoints, and anybody else's site stay outside in-app routing. */
  assert.equal(inAppHref(`${site}/api/v1/media/a`), null);
  assert.equal(inAppHref(`${site}/s/AbCdEfGhIjKlMnOpQrStUvWx`), null);
  assert.equal(inAppHref(`${site}/s`), null);
  assert.equal(inAppHref(`${site}/s/`), null);
  assert.equal(inAppHref(`${site}/S/AbCdEfGhIjKlMnOpQrStUvWx`), null);
  assert.equal(inAppHref(`${site}/api/relay?url=x`), null);
  assert.equal(inAppHref(`${site}/api/v1/me/derpi/images`), null);
  assert.equal(inAppHref(`${site}/api/search/api/upload-search`), null);
  assert.equal(inAppHref('https://example.test/forum/21'), null);
  assert.equal(inAppHref('javascript:alert(1)'), null);
  /* The page's own origin counts, read at the event (a preview deployment, localhost). */
  assert.equal(inAppHref('http://localhost:3101/forum/5', 'http://localhost:3101'), '/forum/5');
  assert.equal(isInternalHref('//example.test/x'), false);
  assert.equal(isInternalHref('/api/v1/media/x'), false);
  assert.equal(isInternalHref('/api/relay?url=x'), false);
  assert.equal(isInternalHref('/api/v1/me/derpi/images'), false);
  assert.equal(isInternalHref('/api/search/api/upload-search'), false);
  assert.equal(isInternalHref('/s/AbCdEfGhIjKlMnOpQrStUvWx'), false);
  assert.equal(isInternalHref('/s'), false);
  assert.equal(isInternalHref('/S/abc'), false);
  assert.equal(isInternalHref('/search?q=pony'), true);
  assert.equal(isInternalHref('/settings'), true);
  assert.equal(isInternalHref('/shop'), true);
  assert.equal(isInternalHref('/stats'), true);
  assert.equal(isInternalHref('/subscriptions'), true);
  assert.equal(isInternalHref('/upload'), true);
  assert.equal(isInternalHref('https://picpony.top/forum/5'), true);
});

test('isAppPath excludes BFF handlers, short links, Next internals and static PWA/companion assets', () => {
  for (const excluded of [
    '/api',
    '/api/',
    '/api/v1/me',
    '/API/V1/me',
    '/api/relay',
    '/api/relay?url=x',
    '/api/v1/me/derpi/images',
    '/api/search/api/upload-search',
    '/api.json',
    '/s',
    '/s/',
    '/s/abc',
    '/S/abc',
    '/_next',
    '/_next/static/x',
    '/companions',
    '/companions/a',
    '/sw.js',
    '/offline.html',
    '/manifest.webmanifest',
    'search',
  ]) {
    assert.equal(isAppPath(excluded), false, excluded);
  }
  for (const app of [
    '/',
    '/search',
    '/search?q=pony',
    '/settings',
    '/shop',
    '/stats',
    '/subscriptions',
    '/subscriptions/pony',
    '/upload',
    '/forum/12',
    '/pic/42',
    '/user/3',
    '/favorites/folder/1',
    '/admin',
  ]) {
    assert.equal(isAppPath(app), true, app);
  }
});

test('P2-F5: a link the browser resolves to another host is never internal', () => {
  for (const href of [
    '/\\evil.example/x',
    '/\t/evil.example',
    '/\n/evil.example',
    '//evil.example',
    'https://evil.example/forum/1',
  ]) {
    assert.equal(isInternalHref(href), false, JSON.stringify(href));
  }
  for (const href of ['/forum/12', 'https://picpony.top/forum/5', 'https://www.picpony.top/pic/1?x=1#c']) {
    assert.equal(isInternalHref(href), true, href);
  }
  assert.equal(isInternalHref('relative/path'), false, 'a document-relative link depends on its page');
  assert.equal(isInternalHref('/api.json?action=x'), false);
  /* What the published BBCode does with it: an external link opens beside the app, with no opener. */
  const html = bb.bbcodeToSafeHtml('[url=/\\evil.example/login]登录[/url]', {
    isInternal: isInternalHref,
  });
  assert.match(html, /target="_blank" rel="noopener noreferrer"/);
});

test('plain text comes from the parse tree: pictures are words, quotes are left out, the cut is clean (R6-031)', () => {
  const reply =
    '[quote="小雨天"]\n[div][p]吃一半开始互撸对方肚皮了()[/p]\n[/div]\n[/quote]\n\n[div][p]我也要撸肚皮[/p]\n[/div]';
  assert.equal(bb.bbcodeToPlainText(reply), '我也要撸肚皮');
  assert.equal(bb.bbcodeToPlainText(reply, { quotes: true }), '吃一半开始互撸对方肚皮了() 我也要撸肚皮');
  assert.equal(
    bb.bbcodeToPlainText('逆天图？一大堆欸。[img]/api/v1/media/forum_6a40[/img]'),
    '逆天图？一大堆欸。 [图片]',
  );
  assert.equal(bb.bbcodeToPlainText('[img]/api/v1/media/a[/img]', { images: 'drop' }), '');
  assert.equal(bb.bbcodeToPlainText('[url=https://example.test/]链接文字[/url]'), '链接文字');
  assert.equal(bb.bbcodeToPlainText('a[br]b', { singleLine: false }), 'a\nb');
  /* Code points, not UTF-16 units: an emoji at the cut survives whole. */
  assert.equal(bb.bbcodeToPlainText('一二三😀四五', { maxLength: 4 }), '一二三😀…');
  /* A cut can no longer leave a tag open: the text was never markup to begin with. */
  const long = `[img]https://derpicdn.net/img/view/2026/8/29/${'x'.repeat(120)}.png[/img]`;
  assert.equal(bb.bbcodeToPlainText(long, { maxLength: 100 }), '[图片]');
});

test('the first picture a text shows is its cover, as written', () => {
  assert.equal(bb.firstImageOf('text [b][img]/api/v1/media/a[/img][/b] [img]/api/v1/media/b[/img]'), '/api/v1/media/a');
  assert.equal(bb.firstImageOf('[code][img]/not-a-picture.png[/img][/code]'), null);
  assert.equal(bb.firstImageOf('no pictures'), null);
});

test('Markdown keeps a single line break, the way BBCode does (R6-049)', () => {
  const tree = {
    type: 'root',
    children: [
      {
        type: 'paragraph',
        children: [
          { type: 'text', value: '第一行\n第二行' },
          { type: 'inlineCode', value: 'a\nb' },
        ],
      },
    ],
  };
  remarkHardBreaks()(tree);
  assert.deepEqual(tree.children[0].children, [
    { type: 'text', value: '第一行' },
    { type: 'break' },
    { type: 'text', value: '第二行' },
    { type: 'inlineCode', value: 'a\nb' },
  ]);
});
