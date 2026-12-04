/**
 * The Markdown editor's converter: Markdown in, by the renderer's own rules, and the editor's
 * document out as Markdown that `MarkdownRenderer` reads back. No browser, no DOM.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { requireTypeStripping } from '../../scripts/lib/tsResolve.mjs';

requireTypeStripping('markdown.test');

const { markdownToHtml, docToMarkdown } = await import('@/lib/markdown.ts');

const doc = (...content) => ({ type: 'doc', content });
const p = (...content) => ({ type: 'paragraph', content });
const t = (text, ...marks) => ({ type: 'text', text, ...(marks.length ? { marks } : {}) });
const mark = (type, attrs) => ({ type, ...(attrs ? { attrs } : {}) });

test('Markdown in: the renderer’s rules — GFM, a newline a break, a blank line a paragraph, no raw HTML', () => {
  assert.equal(markdownToHtml('第一行\n第二行'), '<p>第一行<br>\n第二行</p>');
  assert.equal(markdownToHtml('一\n\n二'), '<p>一</p>\n<p>二</p>');
  assert.equal(markdownToHtml('## 标题'), '<h2>标题</h2>');
  assert.equal(markdownToHtml('> 引用'), '<blockquote>\n<p>引用</p>\n</blockquote>');
  assert.equal(markdownToHtml('- 一\n- 二'), '<ul>\n<li>一</li>\n<li>二</li>\n</ul>');
  assert.equal(markdownToHtml('```js\nx()\n```'), '<pre><code class="language-js">x()\n</code></pre>');
  assert.equal(
    markdownToHtml('| a | b |\n| - | - |\n| 1 | 2 |'),
    '<table>\n<thead>\n<tr>\n<th>a</th>\n<th>b</th>\n</tr>\n</thead>\n<tbody>\n<tr>\n<td>1</td>\n<td>2</td>\n</tr>\n</tbody>\n</table>',
  );
  assert.equal(markdownToHtml('![图片](/img/x.png)'), '<p><img src="/img/x.png" alt="图片"></p>');
  assert.equal(markdownToHtml('[链接](/forum/100#reply-55)'), '<p><a href="/forum/100#reply-55">链接</a></p>');
  assert.equal(markdownToHtml('<b>不解析</b>'), '<p>不解析</p>', 'a tag is not markup the editor takes');
  assert.equal(markdownToHtml(''), '');
});

test('text stays text: no list, heading, emphasis, link, code or tag in what was typed', () => {
  assert.equal(
    docToMarkdown(doc(p(t('1. 不是列表 #tag <b> & [x] *y* a_b ~c~ `d` \\ e')))),
    '1\\. 不是列表 #tag \\<b\\> & \\[x\\] \\*y\\* a\\_b \\~c\\~ \\`d\\` \\\\ e',
  );
  assert.equal(docToMarkdown(doc(p(t('> 引用')))), '\\> 引用');
  assert.equal(docToMarkdown(doc(p(t('- 项目')))), '\\- 项目');
  assert.equal(docToMarkdown(doc(p(t('    四个空格')))), '&#32;   四个空格', 'indentation is not a code block');
  assert.equal(docToMarkdown(doc(p(t('a\nb')))), 'a\nb', 'a newline in the text is a break');
});

test('marks: bold, italic, strikethrough, code and links', () => {
  assert.equal(docToMarkdown(doc(p(t('粗体', mark('bold'))))), '**粗体**');
  assert.equal(docToMarkdown(doc(p(t('斜体', mark('italic'))))), '*斜体*');
  assert.equal(docToMarkdown(doc(p(t('删除', mark('strike'))))), '~~删除~~');
  assert.equal(docToMarkdown(doc(p(t('a*b`c', mark('code'))))), '``a*b`c``');
  assert.equal(
    docToMarkdown(doc(p(t('链接', mark('link', { href: 'https://example.com/a(b)?q=1 2' }))))),
    '[链接](https://example.com/a%28b%29?q=1%202)',
  );
  assert.equal(
    docToMarkdown(doc(p(t(' 粗体 ', mark('bold'))))),
    '**粗体**',
    'the spaces stay outside the delimiters, then trimmed as the document is',
  );
  assert.equal(
    docToMarkdown(doc(p(t('一'), t(' 粗体 ', mark('bold')), t('二')))),
    '一 **粗体** 二',
    'the spaces stay outside the delimiters',
  );
  assert.equal(docToMarkdown(doc(p(t('', mark('bold'))))), '', 'an empty run is nothing');
  assert.equal(docToMarkdown(doc(p(t('链接', mark('bold'), mark('link', { href: '/pic/1' }))))), '[**链接**](/pic/1)');
});

test('blocks: headings, lists, quotes, code, rules and pictures, a blank line apart', () => {
  assert.equal(
    docToMarkdown(
      doc(
        { type: 'heading', attrs: { level: 2 }, content: [t('标题')] },
        { type: 'heading', attrs: { level: 3 }, content: [t('小标题')] },
        p(),
        { type: 'horizontalRule' },
        { type: 'image', attrs: { src: '/img/[1].png', alt: '图片 [一]' } },
      ),
    ),
    '## 标题\n\n### 小标题\n\n---\n\n![图片 \\[一\\]](/img/[1].png)',
  );
  assert.equal(
    docToMarkdown(
      doc({
        type: 'bulletList',
        content: [
          { type: 'listItem', content: [p(t('一'))] },
          {
            type: 'listItem',
            content: [p(t('二')), { type: 'bulletList', content: [{ type: 'listItem', content: [p(t('二·一'))] }] }],
          },
        ],
      }),
    ),
    '- 一\n- 二\n\n  - 二·一',
  );
  assert.equal(
    docToMarkdown(
      doc({
        type: 'orderedList',
        attrs: { start: 3 },
        content: [
          { type: 'listItem', content: [p(t('三'))] },
          { type: 'listItem', content: [] },
        ],
      }),
    ),
    '3. 三\n4.',
  );
  assert.equal(
    docToMarkdown(
      doc({
        type: 'blockquote',
        content: [p(t('引用'), { type: 'hardBreak' }, t('第二行'))],
      }),
    ),
    '> 引用\n> 第二行',
  );
  assert.equal(
    docToMarkdown(
      doc({
        type: 'codeBlock',
        attrs: { language: 'js' },
        content: [t('if (a < b) {\n```\n}\n')],
      }),
    ),
    '````js\nif (a < b) {\n```\n}\n````',
    'nothing inside is escaped, and the fence is longer than what it holds',
  );
  assert.equal(
    docToMarkdown(doc({ type: 'codeBlock', attrs: { language: 'js" onclick="x' }, content: [t('a')] })),
    '```\na\n```',
    'an odd language is dropped',
  );
});

test('a table keeps its header, a cell its pipes, and is as wide as its widest row', () => {
  const cell = (type, ...content) => ({ type, content: [p(...content)] });
  assert.equal(
    docToMarkdown(
      doc({
        type: 'table',
        content: [
          { type: 'tableRow', content: [cell('tableHeader', t('a|b')), cell('tableHeader', t('b'))] },
          {
            type: 'tableRow',
            content: [cell('tableCell', t('1')), cell('tableCell', t('2', mark('bold'))), cell('tableCell')],
          },
          { type: 'tableRow', content: [cell('tableCell', t('x')), { ...cell('tableCell'), attrs: { colspan: 2 } }] },
        ],
      }),
    ),
    '| a\\|b | b |  |\n| --- | --- | --- |\n| 1 | **2** |  |\n| x |  |  |',
  );
});

test('a document writes back to the HTML its own Markdown parses to', () => {
  const body = doc(p(t('a'), { type: 'hardBreak' }, t('b')));
  assert.equal(markdownToHtml(docToMarkdown(body)), markdownToHtml('a\nb'));
  const quoted = doc({ type: 'blockquote', content: [p(t('> 引用'))] });
  assert.equal(
    markdownToHtml(docToMarkdown(quoted)),
    markdownToHtml('> \\> 引用'),
    'a quote of a line that looks like one',
  );
});
