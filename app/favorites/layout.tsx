import { type Metadata } from 'next';
import { cookies } from 'next/headers';
import { COOKIE_KEYS } from '@/lib/constants';
import { PrivacyTabHint } from './privacyTabHint';

/* Restate the root title template so nested routes (`folder/[id]`, `privacy/[ownerId]`,
   `shared/[ownerId]/[folderId]`) keep the `- PicPony` suffix on SSR. */
export const metadata: Metadata = {
  title: {
    template: '%s - PicPony',
    default: '我的收藏 - PicPony',
  },
};

/* The placeholder tab row is drawn on the server, which cannot read the device's 显示隐私空间;
   the settings sync mirrors it into a cookie for exactly this (FX-F9). */
export default async function Layout({ children }: { children: React.ReactNode }) {
  const showPrivacy = (await cookies()).get(COOKIE_KEYS.showPrivacyFaves)?.value === 'true';
  return <PrivacyTabHint value={showPrivacy}>{children}</PrivacyTabHint>;
}
