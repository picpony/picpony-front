import type { Metadata } from 'next';
import ClaimBadgeContent from './ClaimBadgeContent';

export const metadata: Metadata = {
  title: '领取徽章',
  robots: { index: false, follow: false },
};

export default async function ClaimBadgePage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string | string[] }>;
}) {
  const { token } = await searchParams;
  return <ClaimBadgeContent claimToken={typeof token === 'string' ? token.trim() : ''} />;
}
