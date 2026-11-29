import type { Metadata } from 'next';

/* Restate the root title template so nested routes (`tasks/coins`) keep the `- PicPony` suffix on SSR. */
export const metadata: Metadata = {
  title: {
    template: '%s - PicPony',
    default: '等级与任务 - PicPony',
  },
};

export default function TasksLayout({ children }: { children: React.ReactNode }) {
  return children;
}
