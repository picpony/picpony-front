import type { StoredUserInfo } from './hooks';
import type { MeUser } from './types/user';

export const NO_INTERACTION_HINT = '请在 Derpibooru 点赞或收藏一张图片，再回来点「核验」';

/** The loopback relay gets 18 seconds. Leave room for both session checks within the 30s BFF deadline. */
export const DERPI_ACCOUNT_READ = { cache: 'no-store', redirect: 'error', timeoutMs: 25_000 } as const;

/** A reference to the signed-in account, never a Derpibooru secret. */
export interface DerpiCredential {
  token: string;
  revision: number;
}

export function derpiCredential(user: StoredUserInfo | null): DerpiCredential | null {
  const revision = user?.upstream_credential_revision;
  if (
    !user?.token ||
    !apiKeyVerified(user.upstream_credential_status) ||
    typeof revision !== 'number' ||
    !Number.isSafeInteger(revision) ||
    revision < 0
  )
    return null;
  return { token: user.token, revision };
}

/** Only the owner sees these prompts. A missing session snapshot is not evidence of an unbound key. */
export function apiKeyPrompt(status: MeUser['upstream_credential_status'] | undefined, unboundDescription: string) {
  switch (status) {
    case 'unbound':
      return { title: '需要绑定 API Key', description: unboundDescription };
    case 'no_activity':
      return {
        title: '需要核验 API Key',
        description: 'API Key 已绑定，请在账户设置中点「核验」确认密钥有效',
      };
    case 'invalid':
      return { title: 'API Key 已失效', description: '请在账户设置中更换有效的 Derpibooru API Key' };
    default:
      return null;
  }
}

export function apiKeyVerified(status: MeUser['upstream_credential_status'] | undefined): boolean {
  return status === 'key_verified' || status === 'verified';
}
