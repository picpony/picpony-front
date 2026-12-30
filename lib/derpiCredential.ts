import type { StoredUserInfo } from './hooks';
import type { MeUser } from './types/user';

export const NO_INTERACTION_HINT = '请在 Derpibooru 点赞或收藏一张图片，再回来点「核验」';

/** A cloud binding never supplies the secret used by device-side requests. */
export function deviceApiKey(user: StoredUserInfo | null): string | null {
  const status = user?.upstream_credential_status;
  if (status === 'unbound' || status === 'invalid') return null;
  return typeof user?.derpiApiKey === 'string' ? user.derpiApiKey.trim() || null : null;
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
    case 'key_verified':
    case 'verified':
      return {
        title: '本设备未填写 API Key',
        description: 'API Key 已通过核验，请在账户设置中点「更换」，在本设备填入已绑定的 Key',
      };
    default:
      return { title: '请确认 API Key 状态', description: '请在账户设置中查看 Derpibooru API Key 的绑定与核验状态' };
  }
}

export function apiKeyVerified(status: MeUser['upstream_credential_status'] | undefined): boolean {
  return status === 'key_verified' || status === 'verified';
}
