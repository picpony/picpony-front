import { Extension } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import TextAlign from '@tiptap/extension-text-align';
import { Color, TextStyle } from '@tiptap/extension-text-style';
import Image from '@tiptap/extension-image';
import { TableKit } from '@tiptap/extension-table';
import Placeholder from '@tiptap/extension-placeholder';

/**
 * Background colour as a `textStyle` attribute, so a highlight keeps its BBCode form (`[bg=…]`)
 * and shares one span with the text colour. Tiptap's `Highlight` writes a `<mark>`, which the
 * post format has no room for.
 */
export const BackgroundColor = Extension.create<{ types: string[] }>({
  name: 'backgroundColor',
  addOptions() {
    return { types: ['textStyle'] };
  },
  addGlobalAttributes() {
    return [
      {
        types: this.options.types,
        attributes: {
          backgroundColor: {
            default: null,
            parseHTML: (element) => element.style.backgroundColor || null,
            renderHTML: (attributes) =>
              attributes.backgroundColor ? { style: `background-color: ${attributes.backgroundColor}` } : {},
          },
        },
      },
    ];
  },
});

/** The one schema the editor, the published post and the test fixtures all speak. */
export function richTextExtensions(placeholder: () => string) {
  return [
    StarterKit.configure({
      heading: { levels: [2, 3] },
      /* No BBCode form: what these make could not be published. */
      code: false,
      horizontalRule: false,
      link: {
        openOnClick: false,
        autolink: true,
        defaultProtocol: 'https',
        HTMLAttributes: { rel: 'noopener noreferrer nofollow', target: '_blank' },
      },
    }),
    TextStyle,
    Color.configure({ types: ['textStyle'] }),
    BackgroundColor,
    TextAlign.configure({ types: ['heading', 'paragraph'] }),
    Image.configure({ inline: false, allowBase64: false }),
    TableKit.configure({
      /* `renderWrapper` gives a wide table the scroller it needs; no column handles, since the
         published table carries no widths. */
      table: { renderWrapper: true, resizable: false, lastColumnResizable: false },
    }),
    Placeholder.configure({ placeholder }),
  ];
}

/**
 * The Markdown editor's schema: what `MarkdownRenderer` renders and `lib/markdown.ts` can write
 * back — headings, lists, quotes, code, links, images and tables — and none of the marks Markdown
 * has no form for (colour, alignment, underline).
 */
export function markdownExtensions(placeholder: () => string) {
  return [
    StarterKit.configure({
      heading: { levels: [2, 3] },
      underline: false,
      link: {
        openOnClick: false,
        autolink: true,
        defaultProtocol: 'https',
        HTMLAttributes: { rel: 'noopener noreferrer nofollow', target: '_blank' },
      },
    }),
    Image.configure({ inline: false, allowBase64: false }),
    TableKit.configure({
      table: { renderWrapper: true, resizable: false, lastColumnResizable: false },
    }),
    Placeholder.configure({ placeholder }),
  ];
}
