import { Suspense } from 'react';
import { readSemanticConfig } from '@/app/search/semantic.server';
import SettingsContent, { SettingsSkeleton } from './SettingsContent';

/**
 * Server shell for /settings: hands down the public semantic-search availability read on the
 * server so the `智能搜索` toggle appears (or stays hidden) without an extra client round trip.
 */
export default async function SettingsPage() {
  const semantic = await readSemanticConfig();
  return (
    <Suspense fallback={<SettingsSkeleton />}>
      <SettingsContent semantic={semantic} />
    </Suspense>
  );
}
