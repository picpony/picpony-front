'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { MdAdd, MdBookmarks } from 'react-icons/md';
import Button from '@/components/Button';
import { useConfirm } from '@/components/ConfirmDialog';
import EmptyState from '@/components/EmptyState';
import ErrorRetry from '@/components/ErrorRetry';
import { GroupRowsSkeleton } from '@/components/groups/GroupRow';
import { PageLoadingIndicator } from '@/components/LoadingIndicator';
import PageHeader from '@/components/PageHeader';
import PresenceList from '@/components/PresenceList';
import SignInRequired from '@/components/SignInRequired';
import Skeleton from '@/components/Skeleton';
import { showToast } from '@/components/Toast';
import PresenceBlock from '@/components/PresenceBlock';
import { apiErrorMessage, isRetryable } from '@/lib/api/errors';
import { createShareLink } from '@/lib/api/share';
import { deleteTagGroup, MAX_TAG_GROUPS, saveTagGroup, type TagGroup } from '@/lib/api/tagGroups';
import { readToken, readUserInfo, useSession } from '@/lib/hooks';
import { ICON } from '@/lib/icons';
import { SKIP, useResource } from '@/lib/resource';
import { shareableGroups, tagGroups } from '@/lib/resources';
import { orderedGroups, toggleGroupPin } from '@/lib/searchShortcuts';
import { SHARED_BY_PARAM } from '@/lib/searchState';
import {
  changeShortcutSettings,
  readSyncedSetting,
  useAccountSettingsReady,
  useSyncedSetting,
} from '@/lib/settingsSync';
import { settle } from '@/lib/settle';
import { cn, copyText } from '@/lib/utils';
import TagGroupRow, { tagGroupSearchHref } from './TagGroupRow';
import TagGroupEditor, { draftOf, type TagGroupDraft, type TagGroupInput } from './TagGroupEditor';

/** What the link preview and the recipient's notice call a sharer with no name. */
const ANONYMOUS = '匿名用户';

/** Write the list in place; the forum's list of the user's own groups changes with it. */
function writeGroups(token: string, update: (groups: TagGroup[]) => TagGroup[]) {
  tagGroups.write({ token }, (previous) => update(previous ?? []));
  shareableGroups.invalidate({ token });
}

/**
 * 标签组 — the original front end's 自定义标签收藏组: named sets of tags kept on the account, each
 * searched as one (搜索这组标签) or shared as a link that opens that search for somebody else. Up
 * to 50 groups of 50 tags. The forum's 标签组分享 imports other people's groups into this list.
 */
export default function TagGroupsPage() {
  const { token, ready } = useSession();
  const { confirm, confirmDialog } = useConfirm();
  const read = useResource(tagGroups, token ? { token } : SKIP);
  const order = useSyncedSetting('tagGroupOrder');
  const pinned = useSyncedSetting('searchGroupIds');
  const preferencesReady = useAccountSettingsReady(token);
  const groups = read.data && orderedGroups(read.data, preferencesReady ? order : []);
  const ids = preferencesReady ? (groups?.map((group) => group.id) ?? []) : [];
  const count = groups?.length ?? 0;
  const full = count >= MAX_TAG_GROUPS;

  const [editorOpen, setEditorOpen] = useState(false);
  const [draft, setDraft] = useState<TagGroupDraft>(() => draftOf(null));
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState<ReadonlySet<number>>(() => new Set());
  const [sharing, setSharing] = useState<number | null>(null);
  const sharePending = useRef(false);
  const shareRequest = useRef<AbortController | null>(null);
  useEffect(() => () => shareRequest.current?.abort(), []);
  const presence = useRef<PresenceList<TagGroup>>(null);
  const listBox = useRef<HTMLDivElement>(null);

  /* An empty state that replaces the last row answers the press that removed it: the pane-swap
     clock, not an entrance of its own (whose staggered start holds its heading hidden — where the
     removed row's focus lands). /block-groups' arrangement. */
  const [hadRows, setHadRows] = useState(false);
  if (!hadRows && groups && groups.length > 0) setHadRows(true);
  const emptyAfterRows = hadRows && groups !== undefined && groups.length === 0;

  const saveOrder = (next: number[]) => {
    if (!token || readToken() !== token || !preferencesReady) return;
    if (!changeShortcutSettings({ tagGroupOrder: next }))
      showToast('无法保存标签组顺序，请检查浏览器存储权限', 'error');
  };

  const togglePin = (id: number) => {
    if (!token || !groups || readToken() !== token || !preferencesReady) return;
    const current = readSyncedSetting('searchGroupIds');
    const remove = current.includes(id);
    if (!changeShortcutSettings({ searchGroupIds: toggleGroupPin(groups, current, id) })) {
      showToast('无法保存快捷标签，请检查浏览器存储权限', 'error');
      return;
    }
    showToast(remove ? '已从搜索页移除' : '已添加到搜索页', 'success');
  };

  const openEditor = useCallback((group: TagGroup | null) => {
    setDraft(draftOf(group));
    setEditorOpen(true);
  }, []);

  const save = async (input: TagGroupInput) => {
    if (!token || saving || readToken() !== token) return;
    setSaving(true);
    /* An edit carries the version the list holds; a group changed elsewhere since is refused. */
    const revision = input.id
      ? tagGroups.peek({ token }).data?.find((group) => group.id === input.id)?.revision
      : undefined;
    const saved = await settle(saveTagGroup(token, { ...input, revision }));
    if (!saved.ok) {
      if (readToken() === token) showToast(apiErrorMessage(saved.error, '保存失败'), 'error');
    } else if (readToken() === token) {
      if (input.id) {
        const { revision: next } = saved.value;
        writeGroups(token, (list) =>
          list.map((group) =>
            group.id === input.id ? { ...group, name: input.name, tags: [...input.tags], revision: next } : group,
          ),
        );
        tagGroups.expire({ token });
      } else {
        /* A new group waits for the list, so the card arrives as the dialog leaves. */
        await tagGroups.read({ token }, { force: true }).catch(() => tagGroups.expire({ token }));
        shareableGroups.invalidate({ token });
      }
      if (readToken() !== token) {
        setSaving(false);
        return;
      }
      setEditorOpen(false);
      showToast(input.id ? '已保存标签组' : '已创建标签组', 'success');
    }
    setSaving(false);
  };

  const remove = useCallback(
    async (group: TagGroup) => {
      if (!token || readToken() !== token || deleting.has(group.id)) return;
      if (
        !(await confirm({
          title: '确认删除',
          message: `确定要删除标签组「${group.name || '未命名标签组'}」吗？`,
          tone: 'danger',
        }))
      )
        return;
      if (readToken() !== token) return;
      setDeleting((previous) => new Set(previous).add(group.id));
      const deleted = await settle(deleteTagGroup(token, group.id));
      if (readToken() === token) {
        if (deleted.ok) {
          /* The user's removal: the list places a focus the confirmation has not returned yet. */
          presence.current?.claimFocus([group.id]);
          writeGroups(token, (list) => list.filter((item) => item.id !== group.id));
          const cleaned = changeShortcutSettings({
            tagGroupOrder: readSyncedSetting('tagGroupOrder').filter((id) => id !== group.id),
            searchGroupIds: readSyncedSetting('searchGroupIds').filter((id) => id !== group.id),
          });
          tagGroups.expire({ token });
          if (cleaned) showToast('已删除标签组', 'success');
          else showToast('标签组已删除，但无法更新本地快捷标签', 'warning');
        } else {
          showToast(apiErrorMessage(deleted.error, '删除失败'), 'error');
        }
      }
      setDeleting((previous) => {
        const next = new Set(previous);
        next.delete(group.id);
        return next;
      });
    },
    [token, confirm, deleting],
  );

  /**
   * 分享 — the original's contract: a link to the group's search (`createShareLink`), naming who
   * shared it, copied. A copy the browser refuses once the link has been made
   * (the gesture can be spent by then) is offered again as the toast's 复制.
   */
  const share = useCallback(
    async (group: TagGroup) => {
      if (!token || readToken() !== token || sharePending.current || group.tags.length === 0) return;
      sharePending.current = true;
      shareRequest.current?.abort();
      const controller = new AbortController();
      shareRequest.current = controller;
      const current = () =>
        !controller.signal.aborted && readToken() === token && window.location.pathname === '/tag-groups';
      setSharing(group.id);
      const username = readUserInfo()?.username;
      const sharer = (typeof username === 'string' && username.trim()) || ANONYMOUS;
      const target = new URL(tagGroupSearchHref(group.tags), window.location.origin);
      target.searchParams.set(SHARED_BY_PARAM, sharer);
      const link = await settle(
        createShareLink(
          {
            targetUrl: target.href,
            title: `分享标签组：${group.name || '未命名标签组'}`,
            desc: `包含标签：${group.tags.join('、')}\n点击链接即可在 PicPony 中搜索此标签组`,
          },
          { token, signal: controller.signal },
        ),
      );
      sharePending.current = false;
      setSharing(null);
      if (!current()) return;
      if (!link.ok) {
        showToast(apiErrorMessage(link.error, '分享失败'), 'error');
        return;
      }
      const url = link.value.url;
      const copyLink = async () => {
        if (!current() || !(await copyText(url)) || !current()) return false;
        showToast('已复制分享链接', 'success');
        return true;
      };
      if ((await copyLink()) || !current()) return;
      showToast('已生成分享链接', 'info', {
        action: {
          label: '复制',
          onClick: () => {
            void copyLink().then((copied) => {
              if (!copied && current()) showToast('复制失败，请检查剪贴板权限', 'error');
            });
          },
        },
      });
    },
    [token],
  );

  const signedIn = ready && Boolean(token);
  const loading = signedIn && groups === undefined && read.error === undefined;
  const header = (
    <PageHeader
      title="标签组"
      subtitle={
        loading ? (
          <Skeleton className="h-5 w-40" />
        ) : signedIn && groups ? (
          full ? (
            `已创建 ${count} / ${MAX_TAG_GROUPS} 个标签组（已达上限）`
          ) : (
            `已创建 ${count} / ${MAX_TAG_GROUPS} 个标签组`
          )
        ) : undefined
      }
      actions={
        signedIn && groups && count > 0 ? (
          /* While empty, the empty state carries 新建 — one primary action, not two. */
          <Button variant="filled" icon={<MdAdd />} disabled={full} onClick={() => openEditor(null)}>
            新建
          </Button>
        ) : undefined
      }
    />
  );

  let body;
  if (!ready) {
    body = <PageLoadingIndicator size="page" holdFooter delay={160} label="正在读取登录状态…" />;
  } else if (loading) {
    body = <GroupRowsSkeleton />;
  } else if (!token) {
    body = <SignInRequired description="登录后即可创建和管理标签组" />;
  } else if (!groups) {
    body = (
      <ErrorRetry
        title="标签组加载失败"
        message={apiErrorMessage(read.error)}
        onRetry={isRetryable(read.error) ? read.refresh : undefined}
      />
    );
  } else {
    body = (
      /* One run of the grouped list, /block-groups' arrangement (D1-009, M1-023): a deleted row
         fades where it stood while the ones under it close the gap, a created one arrives in its
         own place, and the list stays mounted while it is empty so the first row has somewhere to
         arrive into. */
      <PresenceList
        ref={presence}
        items={groups}
        getKey={(group) => group.id}
        variant="list"
        resetKey={token}
        /* The last row's focus lands on the empty state taking its place: its heading. */
        fallbackFocus={() => listBox.current?.querySelector<HTMLElement>(':scope > div h2') ?? null}
      >
        {(entries, ref) => (
          /* Positioned for the empty state, which leaves where it stood as the first row arrives. */
          <div ref={listBox} className="relative">
            <ul ref={ref} className="m3-sortable-rows relative flex flex-col">
              {entries.map(({ item: group, key, leaving }) => (
                <TagGroupRow
                  key={key}
                  data-presence-key={key}
                  group={group}
                  ids={ids}
                  pinned={preferencesReady && pinned.includes(group.id)}
                  onPin={preferencesReady ? togglePin : undefined}
                  onOrder={saveOrder}
                  sharing={!leaving && sharing === group.id}
                  deleting={leaving || deleting.has(group.id)}
                  onShare={share}
                  onEdit={openEditor}
                  onDelete={remove}
                />
              ))}
            </ul>
            <PresenceBlock show={groups.length === 0}>
              <div className={cn(emptyAfterRows && 'animate-list-swap')}>
                <EmptyState
                  entrance={!emptyAfterRows}
                  icon={<MdBookmarks size={ICON.display} />}
                  title="暂无标签组"
                  description="将常用标签归为一组，便于一键搜索"
                  action={
                    <Button variant="filled" icon={<MdAdd />} onClick={() => openEditor(null)}>
                      新建标签组
                    </Button>
                  }
                />
              </div>
            </PresenceBlock>
          </div>
        )}
      </PresenceList>
    );
  }

  return (
    <div className="mx-auto max-w-4xl">
      {header}
      {body}
      {token && (
        <TagGroupEditor
          isOpen={editorOpen}
          initial={draft}
          saving={saving}
          onSave={(input) => void save(input)}
          onClose={() => setEditorOpen(false)}
        />
      )}
      {confirmDialog}
    </div>
  );
}
