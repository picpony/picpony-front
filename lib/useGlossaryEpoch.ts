'use client';
import { useSyncExternalStore } from 'react';
import { subscribeGlossary, glossaryEpoch } from './glossaryPolicy';
const server = () => 0;
export function useGlossaryEpoch() {
  return useSyncExternalStore(subscribeGlossary, glossaryEpoch, server);
}
