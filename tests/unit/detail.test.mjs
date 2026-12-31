/**
 * The image detail's pure contracts, with no browser and no live service: Derpibooru's markup
 * made readable here (relative links, picture references, code left alone), any comment as plain
 * text (a reply's preview, a translation's input), the comment adapters' shapes, the translation
 * adapters, the download name, paged image sequence stepping, reply references, and source URLs.
 */
import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { requireTypeStripping } from '../../scripts/lib/tsResolve.mjs';
import { installBrowserEnv, readRepoFile } from '../helpers/env.mjs';
import { createReactHarness, findElement, loadTsModule } from '../helpers/vmLoader.mjs';

requireTypeStripping('detail.test');

const env = installBrowserEnv({
  window: {
    location: { origin: 'http://localhost:3101', pathname: '/', search: '', hash: '', href: 'http://localhost:3101/' },
  },
});

const markup = await import('@/lib/derpiMarkup.ts');
const translate = await import('@/lib/api/translate.ts');
const download = await import('@/lib/download.ts');
const sequence = await import('@/lib/imageSequence.ts');
const comments = await import('@/lib/imageComments.ts');
const { readableSourceUrl, sourceLinksOf } = await import('@/lib/imageSources.ts');

beforeEach(() => {
  env.reset();
});
after(() => {
  sequence.clearImageSequence();
  env.restore();
});

test('a Derpibooru comment links to Derpibooru, and its picture references to this app', () => {
  const body = '[@Someone](/images/232093#comment_10184427)\n>>123 and >>456s here (>>789t)\nsee [tag](/tags/pony)';
  const out = markup.derpiMarkdown(body);
  assert.match(out, /\]\(https:\/\/derpibooru\.org\/images\/232093#comment_10184427\)/);
  assert.match(out, /^\[>>123\]\(\/pic\/123\) and \[>>456\]\(\/pic\/456\) here \(\[>>789\]\(\/pic\/789\)\)/m);
  assert.match(out, /\]\(https:\/\/derpibooru\.org\/tags\/pony\)/);
  /* An absolute link and a protocol-relative one are left as written. */
  assert.equal(
    markup.derpiMarkdown('[a](https://example.com/x) [b](//cdn.example/y)'),
    '[a](https://example.com/x) [b](//cdn.example/y)',
  );
  /* A reference inside a word, or a number after a quote marker with no second `>`, is not one. */
  assert.equal(markup.derpiMarkdown('a>>12 > 34'), 'a>>12 > 34');
  /* Code is shown as written. */
  assert.equal(markup.derpiMarkdown('`>>123` and\n```\n>>456 [x](/y)\n```'), '`>>123` and\n```\n>>456 [x](/y)\n```');
  /* A quoted reference is still a reference. */
  assert.equal(markup.derpiMarkdown('> >>42 quoted'), '> [>>42](/pic/42) quoted');
  assert.equal(markup.derpiMarkdown(null), '');
});

test('a link to a Derpibooru comment is recognised in every spelling Philomena writes', () => {
  assert.deepEqual(markup.derpiCommentTarget('https://derpibooru.org/images/232093#comment_10184427'), {
    imageId: 232093,
    commentId: 10184427,
  });
  assert.deepEqual(markup.derpiCommentTarget('/images/5#comment_6'), { imageId: 5, commentId: 6 });
  assert.deepEqual(markup.derpiCommentTarget('https://trixiebooru.org/7#comment_8'), {
    imageId: 7,
    commentId: 8,
  });
  assert.equal(markup.derpiCommentTarget('https://derpibooru.org/images/5'), null);
  assert.equal(markup.derpiCommentTarget('https://evil.example/images/5#comment_6'), null);
});

test('plain text keeps the words of BBCode and Markdown alike', () => {
  const bbcode = '[div][p]小时候在4399上玩过……[/p]\n[/div]';
  assert.equal(markup.plainTextOf(bbcode), '小时候在4399上玩过……');
  const reply =
    '[quote="甲"]\n被回复的话\n[/quote]\n\n[b]我的[/b]回答 [url=https://a.b]链接[/url][img]https://x/y.png[/img]';
  assert.equal(markup.plainTextOf(reply, { keepQuotes: false }), '我的回答 链接');
  assert.match(markup.plainTextOf(reply), /被回复的话/);
  const md = '[@Someone](/images/1#comment_2)\n> quoted line\nthanks **a lot** >>123 ||secret||';
  assert.equal(markup.plainTextOf(md, { keepQuotes: false }), '@Someone thanks a lot >>123');
  /* Paragraphs survive, so a translation keeps its breaks. */
  assert.equal(markup.plainTextOf('first\n\nsecond'), 'first\n\nsecond');
  /* A Markdown link's text is not mistaken for a BBCode tag. */
  assert.equal(markup.plainTextOf('[link](https://a.b) [b]bold[/b]'), 'link bold');
  assert.equal(markup.plainTextOf('一二三四五六七八九十', { max: 5 }), '一二三四…');
  assert.equal(markup.plainTextOf(''), '');
});

test("a translation is the backend's words, and a failure is its sentence rather than an empty result", async () => {
  const sent = [];
  env.setFetch(async (url, init) => {
    sent.push([String(url), init?.method, String(init?.body ?? '')]);
    return Response.json({
      translation: '译文',
      detected_language: 'en',
      target_language: 'zh-Hans',
      provider: 'azure',
    });
  });
  assert.equal(await translate.translateText('  Some words '), '译文');
  assert.equal(sent[0][0], '/api/v1/translations');
  assert.equal(sent[0][1], 'POST');
  assert.deepEqual(JSON.parse(sent[0][2]), { text: 'Some words' });
  env.setFetch(async () =>
    Response.json(
      { error: { code: 'TRANSLATION_NOT_CONFIGURED', message: '文本翻译服务未开启或尚未配置' } },
      { status: 503 },
    ),
  );
  await assert.rejects(
    translate.translateText('Some words'),
    (error) => error.code === 'TRANSLATION_NOT_CONFIGURED' && error.message.includes('文本翻译服务未开启'),
  );
  await assert.rejects(translate.translateText('   '), /没有可翻译的内容/);
});

test("the image translation job reads Lens progress, the finished picture and the service's own failure", async () => {
  const answers = [
    { status: 'translating', translated_url: null, error_message: null },
    { status: 'translating', translated_url: null, error_message: null, queue_ahead: 0 },
    {
      status: 'completed',
      translated_url: '/api/v1/translation/files/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.jpg',
      error_message: null,
      queue_ahead: 0,
    },
    { status: 'failed', translated_url: null, error_message: '图片过大', queue_ahead: 0 },
    { status: 'not_found' },
  ];
  const calls = [];
  env.setFetch(async (url, init) => {
    calls.push([String(url), init?.method, init?.body]);
    return Response.json(answers.shift());
  });
  const source = 'https://derpicdn.net/img/view/2026/1/1/1.png';
  assert.deepEqual(await translate.requestImageTranslation(source), {
    state: 'translating',
    translatedUrl: null,
  });
  assert.equal((await translate.pollImageTranslation(source)).state, 'translating');
  const done = await translate.pollImageTranslation(source);
  assert.equal(done.state, 'completed');
  assert.equal(
    done.translatedUrl,
    '/api/v1/translation/files/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.jpg',
    'served through the same-origin proxy',
  );
  assert.deepEqual(await translate.pollImageTranslation(source), {
    state: 'failed',
    translatedUrl: null,
    message: '图片过大',
  });
  assert.equal(
    (await translate.pollImageTranslation(source)).state,
    'failed',
    'a forgotten job asks to be requested again',
  );
  /* The raw URL is the service's cache key: sent as is, on every call. */
  assert.equal(calls[0][1], 'POST');
  assert.deepEqual(JSON.parse(calls[0][2]), { image: source });
  assert.ok(calls.slice(1).every(([url]) => new URL(url, 'http://localhost').searchParams.get('image') === source));

  env.setFetch(async () =>
    Response.json({ error: { code: 'IMAGE_TRANSLATION_DISABLED', message: '图片翻译功能已关闭' } }, { status: 503 }),
  );
  await assert.rejects(
    translate.requestImageTranslation(source),
    (error) =>
      error.code === 'IMAGE_TRANSLATION_DISABLED' &&
      error.message.includes('图片翻译功能已关闭') &&
      error.retryable === false,
  );
  env.setFetch(async () =>
    Response.json(
      {
        error: {
          code: 'IMAGE_TRANSLATION_PROVIDER_UNAVAILABLE',
          message: 'Lens 服务密钥未配置或不可读取',
        },
      },
      { status: 503 },
    ),
  );
  await assert.rejects(
    translate.requestImageTranslation(source),
    (error) => error.code === 'IMAGE_TRANSLATION_PROVIDER_UNAVAILABLE' && error.retryable === false,
  );
  env.setFetch(async () =>
    Response.json({
      text_translation_available: false,
      text_target_language: 'zh-Hans',
      translate_enabled: false,
      image_translation_provider: null,
    }),
  );
  assert.equal(await translate.readTranslateEnabled(), false);
});

test('each reveal of the same decoded translation keeps the original through the new fade', async () => {
  const hooks = createReactHarness();
  const { default: DetailImage } = loadTsModule('components/DetailImage.tsx', {
    fallbackProxy: true,
    overrides: {
      ...hooks.dependencies,
      '@/lib/imageLoader': { createInitialAttempt: (url) => ({ url }) },
      '@/lib/utils': { cn: (...values) => values.join(' ') },
      './detail/useDetailMediaHeroBridge': { useDetailMediaHeroBridge: () => ({ finalReadyRef: { current: false } }) },
    },
  });
  const render = (showTranslation) => {
    const tree = hooks.render(() =>
      DetailImage({
        imageId: 1,
        finalSrc: 'original',
        previewSrc: 'preview',
        translationSrc: 'translated',
        showTranslation,
      }),
    );
    const layer = (src) => findElement(tree, (node) => node.props?.src === src).props;
    return { translated: layer('translated'), original: layer('original'), preview: layer('preview') };
  };
  const decoded = { isConnected: true, complete: true, naturalWidth: 100, decode: () => Promise.resolve() };
  render(true).translated.onLoad({ currentTarget: decoded });
  await hooks.effects();
  for (let i = 0; i < 2; ++i) {
    const fading = render(true);
    assert.equal(fading.translated.style.opacity, 1);
    assert.equal(fading.original.style, undefined);
    assert.equal(fading.preview.style, undefined);
    fading.translated.onTransitionEnd({ propertyName: 'opacity' });
    assert.equal(render(true).original.style.opacity, 0);
    const restored = render(false);
    assert.equal(restored.translated.style.opacity, 0);
    assert.equal(restored.original.style, undefined);
  }
  hooks.dispose();
});

test('a download is named by the picture', () => {
  const raw = 'https://derpicdn.net/img/view/2013/2/3/232093__safe_artist-colon-x.gif';
  const retried = `${raw}?retry=1700000000000`;
  assert.equal(download.downloadName({ id: 232093, url: raw, format: 'gif' }), '232093.gif');
  assert.equal(download.downloadName({ id: 232093, url: retried }), '232093.gif');
  assert.equal(download.downloadName({ id: 5, url: 'https://example.com/file', format: 'JPEG' }), '5.jpeg');
  assert.equal(download.downloadName({ id: 6, url: 'https://example.com/file' }), '6');
});

test('P3-F3: a step past an end skips pages that add nothing and stops at the real end', async () => {
  const pages = { 1: [1, 2, 3], 2: [], 3: [3], 4: [7, 8] };
  const asked = [];
  const source = sequence.createPagedSequence({
    key: 'p3',
    page: 1,
    current: { ids: pages[1], totalPages: 4 },
    pageSize: Number.MAX_SAFE_INTEGER,
    fetchPage: async (page) => {
      asked.push(page);
      return { ids: pages[page], totalPages: 4 };
    },
  });
  sequence.openFromSequence(source);
  /* Page 2 came back empty (all withheld), page 3 only repeats a seam: neither is the end. */
  assert.equal(await sequence.stepImageSequence(3, 1), 7, 'it used to say 已是最后一张 after the empty page');
  assert.deepEqual(asked, [2, 3, 4]);
  assert.equal(await sequence.stepImageSequence(8, 1), null, 'the last page is still the end');
  assert.deepEqual(asked, [2, 3, 4], 'nothing is read past totalPages');

  /* A list that keeps answering empty pages is bounded. */
  let reads = 0;
  const endless = sequence.createPagedSequence({
    key: 'p3-endless',
    page: 1,
    current: { ids: [1], totalPages: 1000 },
    pageSize: Number.MAX_SAFE_INTEGER,
    fetchPage: async () => {
      reads += 1;
      return { ids: [], totalPages: 1000 };
    },
  });
  sequence.openFromSequence(endless);
  assert.equal(await sequence.stepImageSequence(1, 1), null);
  assert.ok(reads <= 4, `at most four pages per step, read ${reads}`);
  sequence.clearImageSequence();
});

test('P3-F4: a reply names only PicPony comments and accounts', () => {
  assert.deepEqual(comments.replyReference(null), { userId: null, commentId: null });
  assert.deepEqual(comments.replyReference({ id: 42, source: 'picpony', userId: 9 }), {
    userId: 9,
    commentId: 42,
  });
  assert.deepEqual(
    comments.replyReference({ id: 42, source: 'trixiebooru', userId: null }),
    { userId: null, commentId: null },
    'a Derpibooru comment id used to be sent as reply_to_comment_id',
  );
  const composer = readRepoFile('components/CommentComposer.tsx');
  assert.match(composer, /replyReference\(replyTo\)/);
  assert.doesNotMatch(composer, /commentId:\s*replyTo\?\.id/);
});

test('P3-F5: a source link shows its invisible characters escaped', () => {
  const spoof = 'https://evil.example/%E2%80%AEgpj.moc.elgoog';
  assert.equal(readableSourceUrl(spoof), spoof, 'U+202E used to be decoded into the text');
  assert.equal(readableSourceUrl('https://example.com/%E5%9B%BE%E7%89%87'), 'https://example.com/图片');
  assert.equal(readableSourceUrl('https://example.com/a%20b'), 'https://example.com/a b');
  assert.equal(readableSourceUrl('https://example.com/%E2%80%8Bx%00'), 'https://example.com/%E2%80%8Bx%00');
  assert.equal(
    readableSourceUrl('https://example.com/%E0%A4'),
    'https://example.com/%E0%A4',
    'a malformed escape stays as it is',
  );
  assert.deepEqual(
    sourceLinksOf({
      source_url: 'https://a.example',
      source_urls: ['javascript:alert(1)', ' https://a.example ', 'https://b.example'],
    }),
    ['https://a.example', 'https://b.example'],
  );
});

test('P3-F6: 加载更多 is offered by page count, not by rows', () => {
  const page = (n) => Array.from({ length: n }, (_, i) => ({ id: i }));
  assert.equal(comments.hasMoreDerpiComments([page(50)], 120), true);
  assert.equal(comments.hasMoreDerpiComments([page(50), page(50)], 120), true);
  assert.equal(comments.hasMoreDerpiComments([page(50), page(50), page(18)], 120), false);
  /* A page that dropped two unusable rows: 98 rows, but both pages are read. */
  assert.equal(
    comments.hasMoreDerpiComments([page(50), page(48)], 100),
    false,
    'rows < total used to offer it for ever',
  );
  assert.equal(comments.hasMoreDerpiComments([page(50), page(0)], 400), false, 'an empty page is the end');
  assert.equal(comments.hasMoreDerpiComments([page(10)], null), false);
});

test('P3-O2 / P3-O4 / P3-O5: open records refresh, downloads open canonical URLs, comment state is per picture', () => {
  assert.match(readRepoFile('lib/detail.ts'), /refreshWatchedEntry\(imageId, cached, priority\)/);
  assert.match(readRepoFile('components/PicDetail.tsx'), /window\.open\(source\.url,/);
  const composer = readRepoFile('components/CommentComposer.tsx');
  assert.match(composer, /submittingFor === imageId/);
  assert.match(composer, /shownImage\.current !== sentFor/);
});
