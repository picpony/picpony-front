'use client';

import { getAutoTagStatus } from '@/lib/api/upload';
import { defineResource } from '@/lib/resource';

/** Upload forms and the admin model picker share this session-scoped availability check. */
export const autoTagStatus = defineResource<{ token: string }, boolean>({
  name: 'auto-tag-status',
  key: ({ token }) => token,
  fetch: ({ token }, signal) => getAutoTagStatus(token, signal),
  ttl: 30_000,
  maxEntries: 2,
});
