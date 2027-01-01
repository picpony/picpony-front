'use client';

import { useState } from 'react';
import { EditGlyph } from '@/components/icons/adjustGlyphs';
import { MdStar } from '@/components/icons/settings';
import { SKIP, useResource } from '@/lib/resource';
import { faveFolders } from '@/lib/resources';
import { folderLabel } from '@/lib/favorites';
import { isRetryable } from '@/lib/api/errors';
import { useDefaultFaveFolder } from '@/lib/favoritesSettings';
import { ICON } from '@/lib/icons';
import { useSession } from '@/lib/hooks';
import { useExitAnimation } from '@/lib/overlay';
import { SPRING_MS } from '@/lib/spring';
import { changeSyncedSetting, useSyncedSetting } from '@/lib/settingsSync';
import { FolderChoiceDialog } from '@/components/favorites/FolderDialogs';
import { SettingsPair } from './SettingsGroup';
import { RowButton, SettingsRow, SettingsSection, SwitchRow } from './SettingsRow';

/**
 * The three `收藏` settings are available only when signed in. They follow the account
 * (C3, `account` scope) and reset on sign-out.
 *
 * - **一键收藏** (`defaultFaveToMain`): a press on 收藏 favourites into the default folder at once;
 *   off, each press asks which folders (收藏到…).
 * - **默认收藏夹** (`defaultFaveFolder`): which folder that is — the main folder until one is
 *   chosen, here or from a folder's own ⋮ (设为默认收藏夹).
 * - **显示隐私空间** (`showPrivacyFaves`): offers the 隐私空间 tab in 我的收藏.
 *
 * The privacy space has its own settings for auto-privacy and how long it stays unlocked.
 * A folder's visibility on the profile depends on both `公开我的收藏` under `账户` and the
 * folder's `在个人主页公开` setting.
 */
export default function FavoritesSection() {
  const { token } = useSession();
  return token ? <AccountFavorites key={token} token={token} /> : null;
}

function AccountFavorites({ token }: { token: string }) {
  const oneTap = useSyncedSetting('defaultFaveToMain');
  const showPrivacy = useSyncedSetting('showPrivacyFaves');
  const [choosing, setChoosing] = useState(false);
  // The picker owns its onExited. Match both Modal and Sheet’s exit hold so SKIP only
  // clears the list once it is out of sight; a different account starts with no picker.
  const visible = useExitAnimation(choosing, SPRING_MS.defaultEffects);
  const list = useResource(faveFolders, visible ? { token } : SKIP);
  const folders = list.data?.folders;
  const resolved = useDefaultFaveFolder(token, folders);

  return (
    <SettingsSection title="收藏" icon={<MdStar size={ICON.control} />}>
      <SettingsPair>
        <SwitchRow
          label="一键收藏"
          description="开启后点击收藏将直接存入默认收藏夹"
          checked={oneTap}
          onChange={(on) => changeSyncedSetting('defaultFaveToMain', on)}
        />
        <SettingsRow
          label="默认收藏夹"
          supporting={`「${resolved.name}」`}
          action={
            <RowButton label="选择默认收藏夹" icon={<EditGlyph />} onClick={() => setChoosing(true)} collapse={false}>
              选择
            </RowButton>
          }
        />
      </SettingsPair>
      <SwitchRow
        label="显示隐私空间"
        checked={showPrivacy}
        onChange={(on) => changeSyncedSetting('showPrivacyFaves', on)}
      />
      <FolderChoiceDialog
        open={choosing}
        title="默认收藏夹"
        folders={folders ?? []}
        loading={!folders && !list.error}
        error={list.error}
        onRetry={isRetryable(list.error) ? list.refresh : undefined}
        value={resolved.id}
        onClose={() => setChoosing(false)}
        onConfirm={(id) => {
          const folder = folders?.find((each) => each.id === id);
          if (folder) changeSyncedSetting('defaultFaveFolder', { id: folder.id, name: folderLabel(folder) });
          setChoosing(false);
        }}
      />
    </SettingsSection>
  );
}
