'use client';

import { useEffect, useRef, useState, type RefObject } from 'react';
import { MdPerson, MdShield } from '@/components/icons/shell';
import { MdImage, MdLock } from '@/components/icons/common';
import { EditGlyph } from '@/components/icons/adjustGlyphs';
import { MdLink, MdLinkOff, MdMarkEmailRead, MdPhotoCamera, MdVerifiedUser } from '@/components/icons/settings';
import Avatar from '@/components/Avatar';
import Badge from '@/components/Badge';
import ErrorRetry from '@/components/ErrorRetry';
import FadeInImage from '@/components/FadeInImage';
import ImageCropper from '@/components/ImageCropper';
import SignInRequired from '@/components/SignInRequired';
import Skeleton from '@/components/Skeleton';
import Spinner from '@/components/Spinner';
import { showToast } from '@/components/Toast';
import { useConfirm } from '@/components/ConfirmDialog';
import {
  clearUpstreamCredential,
  getUpstreamCredential,
  isRefusal,
  uploadAvatar,
  uploadBanner,
  verifyUpstreamCredential,
  type UpstreamCredential,
} from '@/lib/api/picpony';
import { apiErrorMessage, isAborted } from '@/lib/api/errors';
import { readToken, readUserInfo } from '@/lib/hooks';
import { apiKeyVerified, NO_INTERACTION_HINT } from '@/lib/derpiCredential';
import { userProfile, userUploads } from '@/lib/resources';
import { ICON } from '@/lib/icons';
import { MEDIA_SIZES } from '@/lib/mediaSize';
import { changeSyncedSetting, useSyncedSetting } from '@/lib/settingsSync';
import { getAssetUrl, validateImageFile } from '@/lib/utils';
import ApiKeyDialog from './ApiKeyDialog';
import EmailDialog, { type EmailStep } from './EmailDialog';
import PasswordDialog from './PasswordDialog';
import ProfileDialog, { profileOf } from './ProfileDialog';
import UsernameDialog from './UsernameDialog';
import { SettingsDetails, SettingsPair } from './SettingsGroup';
import { RowButton, SettingsRow, SettingsSection, SwitchRow } from './SettingsRow';
import { emailVerified, pendingEmailChange, saveAccountFields, text, useAccount, type Account } from './useAccount';
import AssistantSettings from '@/components/assistant/AssistantSettings';

type DialogKind = 'username' | 'password' | 'email' | 'profile' | 'apikey';

/** Keep the private session and the public upload grid in sync after a binding changes. */
function saveCredential(token: string, credential: UpstreamCredential, replacement?: string) {
  const current = readUserInfo();
  if (!current || current.token !== token || (current.upstream_credential_revision ?? 0) > credential.revision)
    return false;
  const { identity } = credential;
  const upstream =
    identity.status === 'verified' && identity.id !== null ? { id: identity.id, name: identity.name ?? '' } : null;
  const sameBinding =
    current.upstream_binding_revision === credential.binding_revision ||
    (current.upstream_binding_revision === undefined &&
      credential.binding_revision === 0 &&
      upstream !== null &&
      current.upstream_identity?.id === upstream.id);
  const local = replacement ?? (sameBinding ? current.derpiApiKey : undefined);
  saveAccountFields(
    token,
    {
      upstream_credential_status: credential.has_key ? identity.status : 'unbound',
      upstream_credential_revision: credential.revision,
      upstream_binding_revision: credential.binding_revision,
      upstream_identity: upstream,
    },
    { derpiApiKey: credential.has_key && identity.status !== 'invalid' ? local : undefined },
  );
  if (
    current.id &&
    (current.upstream_identity?.id !== upstream?.id || current.upstream_identity?.name !== upstream?.name)
  ) {
    const args = { id: String(current.id) };
    const profile = userProfile.peek(args).data;
    if (profile) userProfile.write(args, { ...profile, upstream_identity: upstream });
    userUploads.invalidate();
  }
  return true;
}

/** `abcd••••••••wxyz` — the key's ends, enough to recognise it, never the whole. */
function maskKey(key: string): string {
  return key.length > 8 ? `${key.slice(0, 4)}${'•'.repeat(8)}${key.slice(-4)}` : '•'.repeat(key.length);
}

/**
 * 账户 — everything that belongs to the signed-in account. Signed out it is one sign-in prompt
 * (decision 4: never an auto-opened dialog, never rows of controls with no account behind them).
 */
export default function AccountPane() {
  const account = useAccount();
  if (!account) {
    return <SignInRequired size="pane" description="登录后可管理个人主页、账户安全与隐私" />;
  }
  return <AccountSections account={account} />;
}

function AccountSections({ account }: { account: Account }) {
  const { token, record, status } = account;
  const { confirm, confirmDialog } = useConfirm();

  const username = text(record.username);
  const avatar = text(record.avatar);
  const banner = text(record.banner);
  const email = text(record.email);
  const verified = emailVerified(record);
  const emailChange = pendingEmailChange(record);
  const apiKey = text(record.derpiApiKey);

  /* The key's binding is the backend's (`GET /me/upstream-credential`): whether a key is stored, its
     hint, and whose account it was verified to be. The stored session only knows the key itself if
     this device bound it. */
  const [credential, setCredential] = useState<UpstreamCredential | null>(null);
  const [credentialError, setCredentialError] = useState<unknown>(null);
  const [credentialReads, setCredentialReads] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    getUpstreamCredential(token, controller.signal)
      .then((value) => {
        if (controller.signal.aborted || !saveCredential(token, value)) return;
        setCredential(value);
        setCredentialError(null);
      })
      .catch((error) => {
        if (!isAborted(error) && readToken() === token) setCredentialError(error);
      });
    return () => controller.abort();
  }, [token, credentialReads]);
  const rereadCredential = () => setCredentialReads((n) => n + 1);
  const adoptCredential = (value: UpstreamCredential, replacement?: string) => {
    if (saveCredential(token, value, replacement)) setCredential(value);
    else if (readToken() === token) rereadCredential();
  };
  const keyStatus = credential?.identity.status ?? record.upstream_credential_status;
  const bound = credential?.has_key ?? (keyStatus ? keyStatus !== 'unbound' : apiKey !== '');
  const keyVerified = apiKeyVerified(keyStatus);
  const invalid = keyStatus === 'invalid';
  const derpiName = credential?.identity.name ?? record.upstream_identity?.name ?? '';
  const keyLabel = apiKey ? maskKey(apiKey) : (credential?.key_hint ?? '');
  const keyDescription = invalid
    ? '该 API Key 已失效或没有访问权限，请更换'
    : keyStatus === 'key_verified'
      ? NO_INTERACTION_HINT
      : keyStatus === 'verified'
        ? `Derpibooru 账号：${derpiName}${apiKey ? '' : '。本设备尚未填写，请点「更换」填入原 Key'}`
        : `${keyLabel}，请点「核验」确认 API Key 有效`;
  const profile = profileOf(record);
  /* A field the stored session does not hold is unknown until the read answers — shown as a
     placeholder while it loads and as unreadable if it failed, never as "not set". */
  const has = (field: string) => field in record;
  const unknown = (field: string) => !has(field) && status !== 'ready';
  /* A placeholder on screen marks the pane as loading: the tab switch then slides it as one
     plane rather than leaning rows whose values are about to land, and the footer waits. */
  const reading =
    (status === 'loading' && ['username', 'bio', 'email'].some((field) => !has(field))) ||
    (credential === null && credentialError === null);

  /* Each dialog mounts on its first opening and remounts on every later one — the remount is its
     reset — and stays mounted through its exit animation. */
  const [open, setOpen] = useState<DialogKind | null>(null);
  const [opens, setOpens] = useState<Record<DialogKind, number>>({
    username: 0,
    password: 0,
    email: 0,
    profile: 0,
    apikey: 0,
  });
  const [emailStep, setEmailStep] = useState<EmailStep>('change');
  const emailAction = useRef<HTMLButtonElement>(null);
  const keyAction = useRef<HTMLButtonElement>(null);
  const unbindAction = useRef<HTMLButtonElement>(null);
  /* A success that removes the control it began from — 验证 once the address is verified, 绑定
     once a key is bound, 解除绑定 once it is not — has no opener to return focus to, so focus goes
     to the row's remaining action instead of falling to the page. A dialog's handoff is settled
     when it closes (its opener still there: the overlay's own return stands); 解除绑定's when the
     request ends, and only if nothing else has taken the focus meanwhile. */
  const handoff = useRef<{
    from: Element | null;
    to: RefObject<HTMLButtonElement | null>;
    dialog: boolean;
  } | null>(null);
  useEffect(() => {
    const pending = handoff.current;
    if (!pending || (pending.dialog && open !== null)) return;
    if (pending.from?.isConnected) {
      if (pending.dialog) handoff.current = null;
      return;
    }
    handoff.current = null;
    if (pending.dialog || document.activeElement === document.body) pending.to.current?.focus({ preventScroll: true });
  });
  const show = (kind: DialogKind) => {
    const to = kind === 'email' ? emailAction : kind === 'apikey' ? keyAction : null;
    handoff.current = to ? { from: document.activeElement, to, dialog: true } : null;
    setOpens((previous) => ({ ...previous, [kind]: previous[kind] + 1 }));
    setOpen(kind);
  };
  const closeDialog = () => setOpen(null);

  const [uploading, setUploading] = useState<'avatar' | 'banner' | null>(null);
  const [avatarPick, setAvatarPick] = useState<File | null>(null);
  const [bannerPick, setBannerPick] = useState<File | null>(null);
  const avatarInput = useRef<HTMLInputElement>(null);
  const bannerInput = useRef<HTMLInputElement>(null);
  const [keyBusy, setKeyBusy] = useState<'verify' | 'unbind' | null>(null);

  const pick = (kind: 'avatar' | 'banner') => (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    /* Cleared now, not on close: picking the same file twice in a row fires no change event. */
    event.target.value = '';
    if (!file) return;
    try {
      validateImageFile(file, kind === 'avatar' ? 5 : 10);
    } catch (error) {
      showToast(apiErrorMessage(error, '请选择有效的图片文件'), 'error');
      return;
    }
    if (kind === 'avatar') setAvatarPick(file);
    else setBannerPick(file);
  };

  const upload = (kind: 'avatar' | 'banner') => async (blob: Blob) => {
    if (uploading) return;
    setUploading(kind);
    const ext = blob.type === 'image/webp' ? 'webp' : blob.type === 'image/png' ? 'png' : 'jpg';
    const file = new File([blob], `${kind}.${ext}`, {
      type: blob.type || (ext === 'jpg' ? 'image/jpeg' : `image/${ext}`),
    });
    try {
      const data = await (kind === 'avatar' ? uploadAvatar(token, file) : uploadBanner(token, file));
      if (readToken() !== token) return;
      saveAccountFields(token, { [kind]: data.url });
      if (kind === 'avatar') setAvatarPick(null);
      else setBannerPick(null);
      showToast(kind === 'avatar' ? '已更换头像' : '已更换横幅', 'success');
    } catch (error) {
      if (readToken() === token) {
        showToast(apiErrorMessage(error, kind === 'avatar' ? '头像上传失败' : '横幅上传失败'), 'error');
      }
    } finally {
      setUploading(null);
    }
  };

  /** A write that names a stale credential revision: read the record again, and say so. */
  const credentialFailed = (error: unknown, fallback: string) => {
    if (readToken() !== token) return;
    if (isRefusal(error, 'CREDENTIAL_CONFLICT')) rereadCredential();
    showToast(apiErrorMessage(error, fallback), 'error');
  };

  /** Recheck the stored key without copying it to this device. */
  const verifyIdentity = async () => {
    if (keyBusy || !credential) return;
    setKeyBusy('verify');
    try {
      const next = await verifyUpstreamCredential(token, credential.revision);
      if (readToken() !== token) return;
      adoptCredential(next);
      if (next.identity.status === 'key_verified') {
        showToast(NO_INTERACTION_HINT, 'info');
      } else if (next.identity.status === 'verified') {
        showToast(`已核验，Derpibooru 账号为 ${next.identity.name}`, 'success');
      } else if (next.identity.status === 'invalid') {
        showToast('该 API Key 已失效或没有访问权限，请更换', 'error');
      } else showToast('暂时无法确认 API Key 是否有效', 'info');
    } catch (error) {
      credentialFailed(error, '核验失败');
    } finally {
      setKeyBusy(null);
    }
  };

  const unbind = async () => {
    if (keyBusy || !credential) return;
    const confirmed = await confirm({
      title: '确认解除绑定',
      message: '确定要解除当前 Derpibooru API Key 的绑定吗？',
      tone: 'filled',
    });
    if (!confirmed || readToken() !== token) return;
    setKeyBusy('unbind');
    handoff.current = { from: unbindAction.current, to: keyAction, dialog: false };
    try {
      adoptCredential(await clearUpstreamCredential(token, credential.revision));
      if (readToken() !== token) return;
      showToast('已解除绑定', 'success');
    } catch (error) {
      handoff.current = null;
      credentialFailed(error, '解除绑定失败');
    } finally {
      setKeyBusy(null);
    }
  };

  const showUploads = useSyncedSetting('showUploads');
  const showFaves = useSyncedSetting('showFaves');
  const showPosts = useSyncedSetting('showPosts');
  const showComments = useSyncedSetting('showComments');
  const hideIpLocation = useSyncedSetting('hideIpLocation');
  const visibleOnProfile = [
    showUploads && '上传',
    showFaves && '公开收藏夹',
    showPosts && '帖子',
    showComments && '评论',
  ]
    .filter(Boolean)
    .join('、');

  const placeholder = <Skeleton aria-hidden="true" className="mt-1 h-3.5 w-32 rounded-xs" />;
  const unreadable = '无法读取';

  return (
    <div data-page-loading={reading ? '' : undefined}>
      {status === 'error' && (
        <div className="mb-6">
          <ErrorRetry
            size="inline"
            title="账户信息加载失败"
            message={apiErrorMessage(account.error, '下方显示的是上次保存在本设备上的信息')}
            onRetry={account.retry}
          />
        </div>
      )}

      <SettingsSection title="个人主页" icon={<MdPerson size={ICON.control} />}>
        <SettingsPair>
          <SettingsRow
            label="用户名"
            supporting={unknown('username') ? placeholder : username || unreadable}
            action={
              <RowButton
                label="修改用户名"
                icon={<EditGlyph />}
                onClick={() => show('username')}
                disabled={!username}
                collapse={false}
              >
                修改
              </RowButton>
            }
          />
          <SettingsRow
            label="个人资料"
            supporting={
              unknown('bio') ? (
                placeholder
              ) : (
                <span className="line-clamp-1">{profile.bio || '简介、性别、生日与种族'}</span>
              )
            }
            action={
              <RowButton
                id="settings-profile"
                label="编辑个人资料"
                icon={<EditGlyph />}
                onClick={() => show('profile')}
                collapse={false}
              >
                编辑
              </RowButton>
            }
          />
        </SettingsPair>
        <SettingsPair>
          <SettingsRow
            label="头像"
            supporting="JPG、PNG 或 WebP，限 5 MB，保存为静态图"
            leading={
              <div className="relative shrink-0">
                <Avatar size={56} src={avatar} name={username} />
                {uploading === 'avatar' && (
                  <div className="bg-media-plate text-on-media absolute inset-0 flex items-center justify-center rounded-full">
                    <Spinner tone="inherit" />
                  </div>
                )}
              </div>
            }
            action={
              <RowButton
                label="更换头像"
                icon={<MdPhotoCamera />}
                onClick={() => avatarInput.current?.click()}
                loading={uploading === 'avatar'}
                collapse={false}
              >
                更换
              </RowButton>
            }
          />
          <SettingsRow
            label="主页横幅"
            supporting="4:1，限 10 MB"
            leading={
              <div className="bg-surface-container-high text-on-surface-variant relative grid aspect-[4/1] w-20 shrink-0 place-items-center overflow-hidden rounded-sm @xs/row:w-24 @sm/row:w-32">
                {!banner && <MdImage size={ICON.control} aria-hidden="true" />}
                {banner && (
                  /* The picture covers the plate only when it is its own layer: a grid child would
                   take a second row and leave the placeholder glyph above it. */
                  <div className="absolute inset-0">
                    <FadeInImage
                      key={banner}
                      src={getAssetUrl(banner)}
                      alt="主页横幅"
                      fill
                      sizes={MEDIA_SIZES.accountPreview}
                      className="object-cover"
                    />
                  </div>
                )}
                {uploading === 'banner' && (
                  <div className="bg-media-plate text-on-media absolute inset-0 flex items-center justify-center">
                    <Spinner tone="inherit" />
                  </div>
                )}
              </div>
            }
            action={
              <RowButton
                label="更换横幅"
                icon={<MdImage />}
                onClick={() => bannerInput.current?.click()}
                loading={uploading === 'banner'}
                collapse={false}
              >
                更换
              </RowButton>
            }
          />
        </SettingsPair>
      </SettingsSection>

      <SettingsSection title="账户安全与绑定" icon={<MdLock size={ICON.control} />}>
        <SettingsRow
          label="邮箱"
          wrap={emailChange ? 'md' : undefined}
          badge={
            email ? (
              <Badge tone={verified ? 'success' : 'warning'} size="sm">
                {verified ? '已验证' : '未验证'}
              </Badge>
            ) : undefined
          }
          supporting={
            unknown('email')
              ? placeholder
              : emailChange
                ? `${email}（更换为 ${emailChange.email} 待验证）`
                : email || (has('email') ? '未绑定' : unreadable)
          }
          action={
            <>
              {emailChange && (
                <RowButton
                  label="验证新邮箱"
                  icon={<MdMarkEmailRead />}
                  onClick={() => {
                    setEmailStep('verify');
                    show('email');
                  }}
                >
                  验证
                </RowButton>
              )}
              <RowButton
                id="settings-email"
                ref={emailAction}
                label={email ? '更换邮箱' : '绑定邮箱'}
                icon={<EditGlyph />}
                onClick={() => {
                  setEmailStep('change');
                  show('email');
                }}
                disabled={!email && !has('email')}
                collapse={Boolean(emailChange)}
              >
                {email ? '更换' : '绑定'}
              </RowButton>
            </>
          }
        />
        <SettingsRow
          label="密码"
          supporting="修改后需要重新登录"
          action={
            <RowButton label="修改密码" icon={<EditGlyph />} onClick={() => show('password')} collapse={false}>
              修改
            </RowButton>
          }
        />
        <SettingsRow
          label="Derpibooru API Key"
          wrap={bound ? 'lg' : undefined}
          badge={
            bound ? (
              <Badge tone={keyVerified ? 'success' : 'warning'} size="sm">
                {keyStatus === 'key_verified' ? '已绑定' : keyVerified ? '已核验' : invalid ? '已失效' : '未核验'}
              </Badge>
            ) : undefined
          }
          supporting={
            credential === null && credentialError === null
              ? placeholder
              : credential === null && !apiKey
                ? unreadable
                : bound
                  ? keyDescription
                  : '绑定后可同步 Derpibooru 的屏蔽与过滤设置'
          }
          action={
            /* Keyed: without keys the unbound row's 绑定 would be reused as the bound row's 核验,
               and a focus handed back to "the button that opened the dialog" would land on a
               different action. */
            bound ? (
              <>
                <RowButton
                  key="verify"
                  label="核验 API Key"
                  icon={<MdVerifiedUser />}
                  onClick={verifyIdentity}
                  loading={keyBusy === 'verify'}
                  disabled={keyBusy === 'unbind' || !credential}
                >
                  核验
                </RowButton>
                <RowButton
                  key="unbind"
                  ref={unbindAction}
                  label="解除绑定"
                  variant="danger-text"
                  icon={<MdLinkOff />}
                  onClick={unbind}
                  loading={keyBusy === 'unbind'}
                  disabled={keyBusy === 'verify' || !credential}
                >
                  解除绑定
                </RowButton>
                <RowButton
                  key="change"
                  ref={keyAction}
                  label="更换 API Key"
                  icon={<EditGlyph />}
                  onClick={() => show('apikey')}
                  disabled={keyBusy !== null || !credential}
                >
                  更换
                </RowButton>
              </>
            ) : (
              <RowButton
                key="bind"
                ref={keyAction}
                label="绑定 API Key"
                icon={<MdLink />}
                onClick={() => show('apikey')}
                disabled={!credential}
                collapse={false}
              >
                绑定
              </RowButton>
            )
          }
        />
      </SettingsSection>

      <SettingsSection title="隐私" icon={<MdShield size={ICON.control} />}>
        <SettingsDetails label="个人主页公开内容" summary={visibleOnProfile || '上传、收藏、帖子和评论均不展示'}>
          <SettingsPair>
            <SwitchRow
              label="公开我的上传"
              checked={showUploads}
              onChange={(v) => changeSyncedSetting('showUploads', v)}
            />
            <SwitchRow
              label="公开我的收藏"
              description="仅在开启后于个人主页显示公开收藏夹"
              checked={showFaves}
              onChange={(v) => changeSyncedSetting('showFaves', v)}
            />
          </SettingsPair>
          <SettingsPair>
            <SwitchRow label="公开我的帖子" checked={showPosts} onChange={(v) => changeSyncedSetting('showPosts', v)} />
            <SwitchRow
              label="公开我的评论"
              checked={showComments}
              onChange={(v) => changeSyncedSetting('showComments', v)}
            />
          </SettingsPair>
        </SettingsDetails>
        <SwitchRow
          label="隐藏 IP 属地"
          checked={hideIpLocation}
          onChange={(v) => changeSyncedSetting('hideIpLocation', v)}
        />
      </SettingsSection>

      <AssistantSettings />

      <input type="file" ref={avatarInput} onChange={pick('avatar')} accept="image/*" hidden />
      <input type="file" ref={bannerInput} onChange={pick('banner')} accept="image/*" hidden />
      <ImageCropper
        file={avatarPick}
        onClose={() => setAvatarPick(null)}
        onCropped={upload('avatar')}
        aspect={1}
        shape="circle"
        outputWidth={512}
        title="调整头像"
        busy={uploading === 'avatar'}
      />
      <ImageCropper
        file={bannerPick}
        onClose={() => setBannerPick(null)}
        onCropped={upload('banner')}
        aspect={4}
        outputWidth={1600}
        outputHeight={400}
        title="调整主页横幅"
        busy={uploading === 'banner'}
      />

      {opens.username > 0 && (
        <UsernameDialog
          key={opens.username}
          open={open === 'username'}
          token={token}
          current={username}
          onClose={closeDialog}
        />
      )}
      {opens.password > 0 && (
        <PasswordDialog
          key={opens.password}
          open={open === 'password'}
          token={token}
          username={username}
          onClose={closeDialog}
        />
      )}
      {opens.email > 0 && (
        <EmailDialog
          key={opens.email}
          open={open === 'email'}
          token={token}
          email={email}
          initialStep={emailStep}
          onClose={closeDialog}
        />
      )}
      {opens.profile > 0 && (
        <ProfileDialog
          key={opens.profile}
          open={open === 'profile'}
          token={token}
          saved={profile}
          onClose={closeDialog}
        />
      )}
      {opens.apikey > 0 && (
        <ApiKeyDialog
          key={opens.apikey}
          open={open === 'apikey'}
          token={token}
          current={apiKey}
          bound={bound}
          revision={credential?.revision ?? 0}
          onSaved={adoptCredential}
          onConflict={rereadCredential}
          onClose={closeDialog}
        />
      )}
      {confirmDialog}
    </div>
  );
}
