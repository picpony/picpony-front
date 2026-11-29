'use client';
import { defineResource } from '@/lib/resource';
import {
  getAssistantQuota,
  getAssistantPermission,
  getAssistantRuntime,
  type AssistantRuntime,
} from '@/lib/api/assistant';
import type { AssistantQuota, PermissionMode } from './protocol';

export const assistantQuota = defineResource<{ token: string }, AssistantQuota>({
  name: 'assistant-quota',
  key: ({ token }) => token,
  fetch: ({ token }, signal) => getAssistantQuota(token, signal),
  ttl: 30_000,
  maxEntries: 2,
});
export const assistantRuntime = defineResource<{ token: string }, AssistantRuntime>({
  name: 'assistant-runtime',
  key: ({ token }) => token,
  fetch: async ({ token }, signal) => {
    const runtime = await getAssistantRuntime(token, signal);
    assistantQuota.write({ token }, runtime.quota, { fresh: true });
    return runtime;
  },
  ttl: 30_000,
  maxEntries: 2,
});
export const assistantPermission = defineResource<{ token: string }, PermissionMode>({
  name: 'assistant-permission',
  key: ({ token }) => token,
  fetch: ({ token }, signal) => getAssistantPermission(token, signal),
  ttl: 30_000,
  maxEntries: 2,
});
