'use client';

import { defineResource } from '@/lib/resource';
import { getMascotConfig, type MascotConfig } from '@/lib/api/mascot';

export const mascotConfig = defineResource<{ selected: string }, MascotConfig>({
  name: 'mascot-config',
  key: ({ selected }) => selected,
  fetch: ({ selected }, signal) => getMascotConfig(selected, signal),
  ttl: 300_000,
  maxEntries: 8,
});
