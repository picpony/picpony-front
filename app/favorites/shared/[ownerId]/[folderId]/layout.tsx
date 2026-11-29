import { type Metadata } from 'next';

/* The folder's name and owner come from an anonymous read the screen makes; `useDocumentTitle`
   names the document once it lands. */
export const metadata: Metadata = {
  title: '收藏夹',
};

export default function Layout({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}
