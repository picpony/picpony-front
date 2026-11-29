import type { Metadata } from 'next';

/* Route-level metadata for the on-device /perf diagnostics tool (`page.tsx` wraps client `PerfScreen`). */
export const metadata: Metadata = {
  title: '性能测试',
  robots: { index: false, follow: false },
};

export default function PerfLayout({ children }: { children: React.ReactNode }) {
  return children;
}
