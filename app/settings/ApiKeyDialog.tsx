'use client';

import { useState } from 'react';
import { MdOpenInNew } from '@/components/icons/settings';
import Modal from '@/components/Modal';
import Button from '@/components/Button';
import { Input } from '@/components/Input';
import { showToast } from '@/components/Toast';
import { isRefusal, saveApikey, type UpstreamCredential } from '@/lib/api/picpony';
import { apiErrorMessage } from '@/lib/api/errors';
import { readToken } from '@/lib/hooks';
import { NO_INTERACTION_HINT } from '@/lib/derpiCredential';
import { useFieldErrors } from '@/lib/useFieldErrors';
import { ICON } from '@/lib/icons';
import { validateApiKey } from '@/lib/validation';

const ACCOUNT_SETTINGS_URL = 'https://derpibooru.org/registrations/edit';
const INTRO = '请从 Derpibooru 账户设置中复制 API Key，保存时将通过收藏或投票记录核验账号。';

/**
 * 绑定 API Key (`PUT /me/upstream-credential`). The backend checks the key against Derpibooru
 * itself before storing it, and answers with whose it is: a key Derpibooru refuses is not saved
 * (`INVALID_API_KEY`, said under the field). An empty interaction search confirms the key
 * but supplies no owner ID (`key_verified`).
 * Only the credential status is handed back to the account pane.
 *
 * The field is a code, not prose: no capitalisation, correction or spell-check on a phone's
 * keyboard, no autofill, and a monospace face so a stray character can be seen. An empty field
 * saves nothing — unbinding is its own action on the row, behind a confirmation.
 */
export default function ApiKeyDialog({
  open,
  token,
  bound,
  revision,
  onSaved,
  onConflict,
  onClose,
}: {
  open: boolean;
  token: string;
  /** Whether the account has a key bound at all. */
  bound: boolean;
  /** The credential record's revision, which the write names. */
  revision: number;
  onSaved: (credential: UpstreamCredential) => void;
  /** The record changed meanwhile: the opener reads it again. */
  onConflict: () => void;
  onClose: () => void;
}) {
  // Keep the revision shown when this dialog opened, even if a second device changes the binding.
  const [expectedRevision] = useState(revision);
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const trimmed = key.trim();
  const form = useFieldErrors<'key'>(() => [['key', !trimmed ? '请输入 API Key' : validateApiKey(trimmed)]]);

  const close = () => {
    if (busy) return;
    setKey('');
    onClose();
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy || !form.check()) return;
    setBusy(true);
    try {
      const credential = await saveApikey(token, { api_key: trimmed, expected_revision: expectedRevision });
      if (readToken() !== token) return;
      setKey('');
      onSaved(credential);
      if (credential.identity.status === 'key_verified') {
        showToast(NO_INTERACTION_HINT, 'info');
      } else if (credential.identity.status === 'verified') {
        showToast(`已绑定，Derpibooru 账号为 ${credential.identity.name}`, 'success');
      } else showToast('已绑定 API Key，请在账户设置中核验', 'info');
      onClose();
    } catch (error) {
      if (readToken() !== token) return;
      if (isRefusal(error, 'INVALID_API_KEY', 'INVALID_API_KEY_FORMAT')) {
        form.set('key', '该 API Key 无效或没有访问权限');
      } else {
        if (isRefusal(error, 'CREDENTIAL_CONFLICT')) {
          setKey('');
          onConflict();
          onClose();
        }
        showToast(apiErrorMessage(error, '绑定失败'), 'error');
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      isOpen={open}
      onClose={close}
      title={bound ? '更换 API Key' : '绑定 API Key'}
      closeOnEscape={!busy}
      footer={
        <>
          <Button variant="text" type="button" onClick={close} disabled={busy}>
            取消
          </Button>
          <Button variant="filled" type="submit" form="apikey-form" loading={busy} disabled={!trimmed}>
            保存
          </Button>
        </>
      }
    >
      <form id="apikey-form" onSubmit={submit} noValidate className="space-y-4">
        <div className="space-y-2">
          <p className="text-body-m text-on-surface-variant">{INTRO}</p>
          <a
            href={ACCOUNT_SETTINGS_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="prose-link text-body-m touch-target inline-flex items-center gap-1 focus-visible:ring-2 focus-ring"
          >
            打开 Derpibooru 账户设置
            <MdOpenInNew size={ICON.dense} aria-hidden="true" />
          </a>
        </div>
        <Input
          {...form.field('key')}
          label="API Key"
          data-autofocus
          type="password"
          name="derpibooru-api-key"
          value={key}
          onChange={(event) => {
            setKey(event.target.value);
            form.clear('key');
          }}
          autoComplete="off"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          inputMode="text"
          className="font-mono"
          readOnly={busy}
        />
      </form>
    </Modal>
  );
}
