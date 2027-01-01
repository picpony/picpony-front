'use client';

import { MdNotifications, MdVisibility } from '@/components/icons/shell';
import { MdFilterList } from '@/components/icons/settings';
import Button from '@/components/Button';
import ButtonLink from '@/components/ButtonLink';
import Select from '@/components/Select';
import { ICON } from '@/lib/icons';
import { LS_KEYS } from '@/lib/constants';
import { useSession, useStoredBoolean } from '@/lib/hooks';
import { SPOILERS_MIN_AGE, changeSyncedSetting, spoilersBlockedBy, useSyncedSetting } from '@/lib/settingsSync';
import LinesSection from './LinesSection';
import FavoritesSection from './FavoritesSection';
import { SettingsPair } from './SettingsGroup';
import { SettingsRow, SettingsSection, SwitchRow } from './SettingsRow';
import { text } from './useAccount';

/* What each level shows, in the words of the tag groups behind it (`lib/blockFilters.ts`): safe
   drops everything above the safe rating, 中等限制 keeps suggestive pictures and still drops
   explicit, questionable, grotesque and grimdark ones. */
const FILTER_DESCRIPTIONS: Record<string, string> = {
  safe: '只显示安全分级的图片',
  spoilers: '另显示擦边内容，仍拦截限制级与血腥内容',
  developer: '显示全部内容，不做分级筛选',
};

const SPOILERS_BLOCKED: Record<NonNullable<ReturnType<typeof spoilersBlockedBy>>, string> = {
  'signed-out': `中等限制需登录，并在个人资料中设置生日（年满 ${SPOILERS_MIN_AGE} 岁）`,
  'no-birthday': `中等限制需在个人资料中设置生日（年满 ${SPOILERS_MIN_AGE} 岁）`,
  'too-young': `中等限制需年满 ${SPOILERS_MIN_AGE} 岁`,
};

/* No 相关度: it was never a Philomena field, and a default cannot know whether the query it meets
   can be ranked — /search offers 相关性 per query. */
const SORT_OPTIONS = [
  { value: 'created_at', label: '上传时间' },
  { value: 'updated_at', label: '更新时间' },
  { value: 'score', label: '评分' },
  { value: 'wilson_score', label: 'Wilson 评分' },
  { value: 'random', label: '随机' },
];

/**
 * Lead with browsing defaults. Account-only favourites and alerts precede device tuning and diagnostics.
 */
export default function PreferencesPane({
  onOpenAccount,
  semanticAvailable = false,
}: {
  onOpenAccount: (action: 'settings-profile' | 'settings-email') => void;
  semanticAvailable?: boolean;
}) {
  const { user } = useSession();
  const developer = useStoredBoolean(LS_KEYS.developer);
  const filter = useSyncedSetting('contentFilter');
  const showSidebarContentFilter = useSyncedSetting('showSidebarContentFilter');
  const banAnthro = useSyncedSetting('banAnthro');
  const banDiscomfort = useSyncedSetting('banDiscomfort');
  const onlyPony = useSyncedSetting('onlyPony');
  const showTagCounts = useSyncedSetting('showTagCounts');
  const showChineseTags = useSyncedSetting('showChineseTags');
  const semanticSearch = useSyncedSetting('semanticSearch');
  const homeSort = useSyncedSetting('defaultHomeSort');
  const searchSort = useSyncedSetting('defaultSearchSort');
  const notifyMessage = useSyncedSetting('emailNotifMessage');
  const notifyReply = useSyncedSetting('emailNotifReply');
  const email = text(user?.email);

  /* The saved record decides, never a birthday typed into an open editor. */
  const blocked = spoilersBlockedBy(user);

  return (
    <div>
      <SettingsSection title="内容筛选" icon={<MdFilterList size={ICON.control} />}>
        <SettingsRow
          label="内容分级"
          wrap={blocked ? 'md' : '2xs'}
          supporting={
            <>
              <span className="block">{FILTER_DESCRIPTIONS[filter] ?? FILTER_DESCRIPTIONS.safe}</span>
              {blocked && (
                <span className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-pretty">
                  {SPOILERS_BLOCKED[blocked]}
                  {blocked === 'no-birthday' && (
                    <Button
                      variant="text"
                      size="xs"
                      onClick={() => onOpenAccount('settings-profile')}
                      className="-ms-4"
                    >
                      前往个人资料
                    </Button>
                  )}
                </span>
              )}
            </>
          }
          action={
            <Select
              size="sm"
              value={filter}
              onChange={(value) => changeSyncedSetting('contentFilter', value)}
              aria-label="内容分级"
              options={[
                { value: 'safe', label: '完全安全（Safe）' },
                { value: 'spoilers', label: '中等限制（Spoilers）', disabled: blocked !== null },
                ...(developer || filter === 'developer' ? [{ value: 'developer', label: '开发者模式' }] : []),
              ]}
            />
          }
        />
        <SettingsPair>
          <SwitchRow
            label="显示侧边栏分级滑块"
            description={blocked ? '满足「中等限制」条件后显示' : '在首页快速切换内容分级'}
            checked={showSidebarContentFilter}
            onChange={(on) => changeSyncedSetting('showSidebarContentFilter', on)}
          />
          <SwitchRow
            label="屏蔽敏感或不适内容"
            description="隐藏肥胖、惊悚、政治及部分恋物题材"
            checked={banDiscomfort}
            onChange={(on) => changeSyncedSetting('banDiscomfort', on)}
          />
        </SettingsPair>
        <SettingsPair>
          <SwitchRow
            label="隐藏类人生物"
            description="隐藏拟人化与人形化的角色图片"
            checked={banAnthro}
            onChange={(on) => changeSyncedSetting('banAnthro', on)}
          />
          <SwitchRow
            label="只看小马（含类马）"
            description="只显示小马与麒麟、狮鹫、鹰马等同类角色"
            checked={onlyPony}
            onChange={(on) => changeSyncedSetting('onlyPony', on)}
          />
        </SettingsPair>
        {/* Hidden and covered tags are the account's block groups, managed on their own screen. */}
        <SettingsRow
          label="屏蔽组"
          supporting="按标签隐藏图片，或给图片盖上遮罩"
          action={
            <ButtonLink href="/block-groups" aria-label="管理屏蔽组" variant="tonal">
              管理
            </ButtonLink>
          }
        />
      </SettingsSection>

      <SettingsSection title="浏览与搜索" icon={<MdVisibility size={ICON.control} />}>
        <SettingsPair>
          <SettingsRow
            label="首页默认排序"
            action={
              <Select
                size="sm"
                value={homeSort}
                onChange={(value) => changeSyncedSetting('defaultHomeSort', value)}
                aria-label="首页默认排序"
                options={SORT_OPTIONS}
              />
            }
          />
          <SettingsRow
            label="搜索默认排序"
            action={
              <Select
                size="sm"
                value={searchSort}
                onChange={(value) => changeSyncedSetting('defaultSearchSort', value)}
                aria-label="搜索默认排序"
                options={SORT_OPTIONS}
              />
            }
          />
        </SettingsPair>
        {semanticAvailable && (
          <SwitchRow
            label="智能搜索"
            description="允许在搜索页输入自然语言描述匹配标签"
            checked={semanticSearch}
            onChange={(on) => changeSyncedSetting('semanticSearch', on)}
          />
        )}
        <SettingsPair>
          <SwitchRow
            label="显示标签数量"
            description="在标签旁显示图片数量"
            checked={showTagCounts}
            onChange={(on) => changeSyncedSetting('showTagCounts', on)}
          />
          <SwitchRow
            label="显示中文标签（Beta）"
            checked={showChineseTags}
            onChange={(on) => changeSyncedSetting('showChineseTags', on)}
          />
        </SettingsPair>
      </SettingsSection>

      <FavoritesSection />

      {user && 'email' in user && (
        <SettingsSection
          title="邮件通知"
          icon={<MdNotifications size={ICON.control} />}
          subtitle={email ? `发送到 ${email}` : '绑定邮箱后才能接收邮件通知'}
          actions={
            email ? undefined : (
              <Button size="xs" variant="tonal" onClick={() => onOpenAccount('settings-email')}>
                前往绑定邮箱
              </Button>
            )
          }
        >
          <SettingsPair>
            <SwitchRow
              label="有人给我发私信"
              checked={notifyMessage}
              onChange={(on) => changeSyncedSetting('emailNotifMessage', on)}
              disabled={!email}
            />
            <SwitchRow
              label="有人回复我"
              description="包括帖子和评论"
              checked={notifyReply}
              onChange={(on) => changeSyncedSetting('emailNotifReply', on)}
              disabled={!email}
            />
          </SettingsPair>
        </SettingsSection>
      )}

      <LinesSection />
    </div>
  );
}
