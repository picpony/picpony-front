import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import remarkRehype from 'remark-rehype';
import rehypeStringify from 'rehype-stringify';
import { remarkHardBreaks } from './markdownBreaks';

/**
 * Markdown ⇄ the rich-text editor's document, for the fields that are written as Markdown and
 * read back through `MarkdownRenderer` (docs/design/typography-and-copy.md#editor). Loaded only by
 * `RichTextEditor` in its Markdown format, so the forum's editor never carries remark and micromark.
 */

/** A Markdown text as the HTML the editor parses, by the renderer's own rules (`MarkdownDocument`). */
const processor = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkHardBreaks)
  .use(remarkRehype)
  .use(rehypeStringify);

export function markdownToHtml(markdown: string): string {
  return String(processor.processSync(markdown));
}

/** The editor's document, as Tiptap's `getJSON()` gives it. */
interface ProseNode {
  type: string;
  text?: string;
  attrs?: Record<string, unknown> | null;
  content?: ProseNode[];
  marks?: { type: string; attrs?: Record<string, unknown> | null }[];
}

const ESCAPED: Record<string, string> = {
  '\\': '\\\\',
  '`': '\\`',
  '*': '\\*',
  _: '\\_',
  '[': '\\[',
  ']': '\\]',
  '<': '\\<',
  '>': '\\>',
  '~': '\\~',
};
const ANYWHERE = /[\\`*_\[\]<>~]/g;
/** What opens a block only at the start of a line: a heading, quote, list, rule, setext or row. */
const LINE_START = /^(?:(\d+)[.)]|[#>+\-=|])/;

/** Text that stays text: no emphasis, link, raw HTML or line of its own. */
function escapeText(text: string): string {
  let out = text.replace(ANYWHERE, (char) => ESCAPED[char]);
  if (LINE_START.test(out)) out = out.replace(/^(\d+)[.)]/, '$1\\.').replace(/^[#>+\-=|]/, (c) => `\\${c}`);
  return out;
}

/** A code span whose delimiters are longer than any backtick run inside it. */
function codeSpan(text: string): string {
  const runs = text.match(/`+/g);
  const fence = '`'.repeat((runs ? Math.max(...runs.map((run) => run.length)) : 0) + 1);
  const pad = text.startsWith('`') || text.endsWith('`') ? ' ' : '';
  return `${fence}${pad}${text}${pad}${fence}`;
}

/** A link's destination, in the parentheses CommonMark allows without an angle bracket. */
function destination(href: string): string {
  return href.replace(/\s+/g, '%20').replace(/[()]/g, (char) => (char === '(' ? '%28' : '%29'));
}

/** Emphasis around the text's own words: a delimiter beside a space would not close. */
function emphasis(text: string, marker: string): string {
  const lead = /^\s*/.exec(text)?.[0] ?? '';
  const trail = /\s*$/.exec(text)?.[0] ?? '';
  const core = text.slice(lead.length, text.length - trail.length);
  return core ? `${lead}${marker}${core}${marker}${trail}` : text;
}

/** One text node with its marks. Code is taken as it is; anything else is escaped first. */
function marked(node: ProseNode): string {
  const text = node.text ?? '';
  if (!text) return '';
  const marks = node.marks ?? [];
  let out = marks.some((mark) => mark.type === 'code')
    ? codeSpan(text)
    : text.split(/\r?\n/).map(escapeText).join('\n');
  for (const mark of marks) {
    if (mark.type === 'bold') out = emphasis(out, '**');
    else if (mark.type === 'italic') out = emphasis(out, '*');
    else if (mark.type === 'strike') out = emphasis(out, '~~');
    else if (mark.type === 'link') out = `[${out}](${destination(String(mark.attrs?.href ?? ''))})`;
  }
  return out;
}

/** A picture's alternative text and address: brackets and parentheses escaped inside both. */
function image(node: ProseNode): string {
  const alt = String(node.attrs?.alt ?? '').replace(/[[\]]/g, (char) => `\\${char}`);
  return `![${alt}](${destination(String(node.attrs?.src ?? ''))})`;
}

function inlines(nodes: ProseNode[] | undefined): string {
  let out = '';
  for (const node of nodes ?? []) {
    if (node.type === 'text') out += marked(node);
    else if (node.type === 'hardBreak') out += '\n';
    else if (node.type === 'image') out += image(node);
    else out += inlines(node.content);
  }
  return out;
}

/** The first line of a block, indented as typed text may be (four spaces or a tab open a code block). */
function firstLine(text: string): string {
  return text.replace(/^(?: {4,}|\t)/, (indent) => (indent[0] === '\t' ? '&#9;' : `&#32;${indent.slice(1)}`));
}

/** A list item: its marker, then its blocks on the lines after, each under the marker's width. */
function listItem(node: ProseNode, marker: string): string {
  const body = blocks(node.content);
  if (!body) return marker.trimEnd();
  return body
    .split('\n')
    .map((line, index) => ((index === 0 ? marker : ' '.repeat(marker.length)) + line).trimEnd())
    .join('\n');
}

/** A GFM table: its first row the header when it was one, every row as wide as the widest. */
function table(node: ProseNode): string {
  const rows = (node.content ?? []).filter((row) => row.type === 'tableRow');
  if (rows.length === 0) return '';
  const cellsOf = (row: ProseNode) =>
    (row.content ?? []).flatMap((cell) => {
      const span = Math.max(1, Number(cell.attrs?.colspan) || 1);
      const text = (cell.content ?? [])
        .map((paragraph) => firstLine(inlines(paragraph.content)))
        .filter(Boolean)
        .join('<br>')
        .replace(/\\?\|/g, (bar) => (bar === '|' ? '\\|' : bar));
      return [text, ...Array<string>(span - 1).fill('')];
    });
  const header = rows[0].content?.some((cell) => cell.type === 'tableHeader');
  const lines = rows.map(cellsOf);
  const width = Math.max(1, ...lines.map((cells) => cells.length));
  const row = (cells: string[]) => `| ${Array.from({ length: width }, (_, index) => cells[index] ?? '').join(' | ')} |`;
  return [
    row(header ? lines[0] : []),
    `| ${Array(width).fill('---').join(' | ')} |`,
    ...lines.slice(header ? 1 : 0).map(row),
  ].join('\n');
}

function fenced(node: ProseNode): string {
  const text = (node.content ?? []).map((piece) => piece.text ?? '').join('');
  const runs = text.match(/`{3,}/g);
  const fence = '`'.repeat(Math.max(3, runs ? Math.max(...runs.map((run) => run.length)) + 1 : 3));
  const language = String(node.attrs?.language ?? '');
  return `${fence}${/^[A-Za-z0-9_+-]*$/.test(language) ? language : ''}\n${text.replace(/\n$/, '')}\n${fence}`;
}

function block(node: ProseNode): string {
  switch (node.type) {
    case 'paragraph': {
      const text = inlines(node.content);
      return text ? firstLine(text) : '';
    }
    case 'heading': {
      const level = Number(node.attrs?.level);
      return `${'#'.repeat(Number.isInteger(level) && level >= 1 && level <= 6 ? level : 2)} ${inlines(node.content)}`;
    }
    case 'bulletList':
      return (node.content ?? []).map((item) => listItem(item, '- ')).join('\n');
    case 'orderedList': {
      const start = Number(node.attrs?.start);
      return (node.content ?? [])
        .map((item, index) => listItem(item, `${(Number.isInteger(start) ? start : 1) + index}. `))
        .join('\n');
    }
    case 'blockquote':
      return blocks(node.content)
        .split('\n')
        .map((line) => `> ${line}`)
        .join('\n');
    case 'codeBlock':
      return fenced(node);
    case 'horizontalRule':
      return '---';
    case 'table':
      return table(node);
    case 'image':
      return image(node);
    default:
      return blocks(node.content);
  }
}

/** Blocks a blank line apart, so each keeps its own kind. */
function blocks(nodes: ProseNode[] | undefined): string {
  return (nodes ?? []).map(block).filter(Boolean).join('\n\n');
}

/** The editor's document as Markdown — the source `MarkdownRenderer` reads (`docToMarkdown` round-trips `markdownToHtml`). */
export function docToMarkdown(doc: ProseNode): string {
  return blocks(doc.content).trim();
}
