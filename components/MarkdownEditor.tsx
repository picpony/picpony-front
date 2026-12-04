'use client';

import { Suspense, type ComponentProps } from 'react';
import dynamic from 'next/dynamic';
import { EditorPlaceholder } from '@/components/RichTextEditorShell';

/**
 * A field written in Markdown and read back through `MarkdownRenderer` — a tag's description, an
 * announcement's or a notice's body. `RichTextEditor` in its Markdown format, behind the same lazy
 * boundary as the forum's (docs/design/typography-and-copy.md#editor), so the editor never joins a
 * form's first chunk.
 */
const Editor = dynamic(() => import('@/components/RichTextEditor'), { ssr: false });

type MarkdownEditorProps = Omit<ComponentProps<typeof Editor>, 'format'>;

export default function MarkdownEditor(props: MarkdownEditorProps) {
  return (
    <Suspense fallback={<EditorPlaceholder size={props.size} />}>
      <Editor {...props} format="markdown" />
    </Suspense>
  );
}
