'use client';

import { useSyncExternalStore } from 'react';
import { subscribeGlossary, glossaryEpoch } from '@/lib/tagTranslations';

const server = () => 0;
const skip = () => () => {};

export function useGlossaryEpoch(active = true) {
  return useSyncExternalStore(active ? subscribeGlossary : skip, glossaryEpoch, server);
}
