import type { Metadata } from 'next';

/* Route-level metadata for /policy (`page.tsx` delegates rendering to client `PolicyScreen`). */
export const metadata: Metadata = { title: '声明与政策' };

export default function PolicyLayout({ children }: { children: React.ReactNode }) {
  return children;
}
