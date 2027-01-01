'use client';

import { useEffect, useRef, useState, type Ref } from 'react';
import { MdRefresh } from '@/components/icons/common';
import { MdClose, MdVisibility, MdVisibilityOff } from '@/components/icons/shell';
import { MdPets } from '@/components/icons/settings';
import Button from '@/components/Button';
import IconButton from '@/components/IconButton';
import SearchInput from '@/components/SearchInput';
import Card from '@/components/Card';
import PresenceList from '@/components/PresenceList';
import Chip from '@/components/Chip';
import CheckGlyph from '@/components/CheckGlyph';
import { PageLoadingIndicator } from '@/components/LoadingIndicator';
import Pagination from '@/components/Pagination';
import ErrorRetry from '@/components/ErrorRetry';
import EmptyState from '@/components/EmptyState';
import SignInRequired from '@/components/SignInRequired';
import { showToast } from '@/components/Toast';
import { useTooltip } from '@/components/Tooltip';
import { SettingsSection, SettingsRow, ROW_STACK_CLASS } from '@/app/settings/SettingsRow';
import { useSession, readToken } from '@/lib/hooks';
import { useMotionTier } from '@/lib/appearance';
import { ponyCatalog, myPonies } from '@/lib/desktopPonies/queries';
import { filterPonies, PONY_PAGE_SIZE, ponyNameParts, samePonySelection } from '@/lib/desktopPonies/chooser';
import { useResource, SKIP } from '@/lib/resource';
import { MAX_PONIES, saveMyPonies, type PonyCatalog, type PonyChoice } from '@/lib/api/desktopPonies';
import { apiErrorMessage, isRetryable } from '@/lib/api/errors';
import { ICON } from '@/lib/icons';
import { clamp, cn } from '@/lib/utils';
import PonyPreview from './PonyPreview';
import { setPreviewPaused, usePreviewPaused } from './previewPause';
import styles from './PoniesSettings.module.css';

/** A run of choices costs one write: the selection is saved once it has been still this long. */
const SAVE_AFTER_MS = 700;

export default function PoniesSettings({ active }: { active: boolean }) {
  const { token, ready } = useSession();
  /* Public catalogue read decides whether desktop ponies are enabled site-wide for both signed-in
     and signed-out visitors; hides the section until confirmed enabled so disabled sites never
     flash a sign-in prompt or placeholder. */
  const catalog = useResource(ponyCatalog, {});
  /* Settings panes stay mounted. Leaving this tab must release the frame just like navigating away. */
  useEffect(() => {
    if (!active) return;
    return () => setPreviewPaused(false);
  }, [active, token, catalog.data?.enabled]);
  if (catalog.data?.enabled !== true) return null;
  return (
    <PonySelection
      key={token ?? 'guest'}
      token={token}
      ready={ready}
      catalog={catalog.data}
      catalogLoading={catalog.isLoading}
      refreshCatalog={catalog.refresh}
    />
  );
}

type SaveState = 'idle' | 'pending' | 'saving' | 'saved' | 'error';

/**
 * 桌面小马, built the way the rest of /settings is: one grouped run of rows — who is with you, then
 * the catalogue to choose from — and **a choice takes effect as it is made**, like every switch on
 * the page. It used to be one elevated card with a chip per chosen pony repeating the grid's own
 * selection, a 56dp search field beside a 32dp chip, and a sticky 保存选择 bar that covered the
 * pager across a band of scroll; a pony changed on the page only once that button was found.
 *
 * Saving is debounced and serialised: a run of taps sends one `save_my_ponies`, a change made while
 * one is in flight is sent after it, and the runtime takes the saved selection from the same
 * resource and applies it in place (`PoniesRuntime`). A failure keeps the choice on screen and
 * offers 重试; it is never rolled back behind the user's back. Clearing the whole selection — the
 * one change a single tap cannot undo — is offered back through the toast's 撤销.
 */
function PonySelection({
  token,
  ready,
  catalog,
  catalogLoading,
  refreshCatalog,
}: {
  token: string | null;
  ready: boolean;
  catalog: PonyCatalog;
  catalogLoading: boolean;
  refreshCatalog: () => void;
}) {
  /* Signed out the section is a sign-in prompt, and reads no account selection. */
  const selection = useResource(myPonies, token ? { token } : SKIP);
  const ambient = useMotionTier('ambient');
  const previewPaused = usePreviewPaused();
  const [draft, setDraft] = useState<string[] | null>(null);
  const [query, setQuery] = useState('');
  const [onlySelected, setOnlySelected] = useState(false);
  const [page, setPage] = useState(1);
  const [saveState, setSaveState] = useState<SaveState>('idle');
  const [saveError, setSaveError] = useState<unknown>();
  /** The selection still to be written; null once the server has it. */
  const latest = useRef<string[] | null>(null);
  const timer = useRef(0);
  const saving = useRef(false);
  const search = useRef<HTMLInputElement>(null);
  const saved = selection.data ?? [];
  /* A saved draft gives way only once the resource shows it: `write` publishes on a paint boundary,
     so clearing the draft as the save landed showed the previous selection for one frame — the
     lineup reverted and replayed its motion 0.7s after the choice (M1-040). */
  if (draft && saveState === 'saved' && selection.data && samePonySelection(selection.data, draft)) setDraft(null);
  const chosen = draft ?? saved;
  const canEdit = !!token && selection.data !== undefined;
  const ponies = catalog.ponies;
  const matches = filterPonies(ponies, query, onlySelected, chosen);
  const pages = Math.max(1, Math.ceil(matches.length / PONY_PAGE_SIZE));
  const currentPage = clamp(page, 1, pages);
  const pageChoices = matches.slice((currentPage - 1) * PONY_PAGE_SIZE, currentPage * PONY_PAGE_SIZE);
  const atLimit = chosen.length >= MAX_PONIES;
  const offline = chosen.filter((name) => !ponies.some((pony) => pony.name === name));

  async function flush() {
    window.clearTimeout(timer.current);
    timer.current = 0;
    if (!token || readToken() !== token || saving.current) return; // an in-flight save sends the rest when it lands
    const next = latest.current;
    if (!next) return;
    saving.current = true;
    setSaveState('saving');
    setSaveError(undefined);
    /* The request alone inside the `try`: the React Compiler lowers neither a `finally` nor a
       conditional inside a `try`, and either would skip this whole component. */
    let failed = false;
    let failure: unknown;
    try {
      await saveMyPonies(token, next);
    } catch (error) {
      failed = true;
      failure = error;
    }
    saving.current = false;
    const mine = readToken() === token;
    if (mine && failed) {
      setSaveError(failure);
      setSaveState('error');
    } else if (mine) {
      myPonies.write({ token }, next);
      if (latest.current && samePonySelection(latest.current, next)) {
        latest.current = null;
        setSaveState('saved');
      }
    }
    /* A newer selection arrived while this one was on the wire: send it now. The same one that
       just failed waits for 重试 — retrying it in a loop would hammer a backend that said no. */
    const pending = latest.current;
    if (pending && !(failed && samePonySelection(pending, next)) && readToken() === token && !timer.current)
      void flush();
  }
  function change(next: string[]) {
    if (!canEdit || next.length > MAX_PONIES) return;
    /* Back to what the server holds: nothing to send — unless a save is on the wire, which will
       overwrite it and has to be followed by this one. */
    const settled = samePonySelection(next, saved) && !saving.current;
    latest.current = settled ? null : next;
    setDraft(settled ? null : next);
    setSaveError(undefined);
    window.clearTimeout(timer.current);
    timer.current = 0;
    if (settled) {
      setSaveState('idle');
      return;
    }
    setSaveState('pending');
    timer.current = window.setTimeout(() => void flush(), SAVE_AFTER_MS);
  }
  /* The toast's 撤销 runs after this render's closures have gone stale. */
  const changeLatest = useRef(change);
  useEffect(() => {
    changeLatest.current = change;
  });
  function replaceAll(next: string[], message: string) {
    const before = chosen;
    change(next);
    showToast(message, 'success', {
      action: { label: '撤销', onClick: () => changeLatest.current(before) },
    });
  }
  function toggle(name: string) {
    if (chosen.includes(name)) {
      change(chosen.filter((item) => item !== name));
      return;
    }
    if (atLimit) {
      showToast('已选满，请先移除一个角色', 'info');
      return;
    }
    change([...chosen, name]);
  }
  /* Leaving the page with a choice still waiting sends it rather than dropping it. Through a ref:
     the unmount cleanup must reach the flush of the last render, not of the first. */
  const flushLatest = useRef(flush);
  useEffect(() => {
    flushLatest.current = flush;
  });
  useEffect(() => {
    const pending = timer;
    return () => {
      if (pending.current) void flushLatest.current();
    };
  }, []);

  /* A failed read blocks the section only while there is nothing to show; a refresh that fails
     under a shown selection leaves it in place, as every read in the app does. */
  const problem = selection.data === undefined ? selection.error : undefined;
  const refresh = () => {
    refreshCatalog();
    selection.refresh();
  };
  const loading = selection.data === undefined;
  const saveLabel =
    saveState === 'pending' || saveState === 'saving' ? '正在保存…' : saveState === 'saved' ? '已保存' : '';
  function lineupHint() {
    if (saveState === 'error') {
      return (
        <span role="alert" className="text-error">
          未能保存：{apiErrorMessage(saveError)}
        </span>
      );
    }
    if (offline.length) return `${offline.join('、')}已下线，不会出现在页面上`;
    if (ambient !== 'standard') return `装饰动效已${ambient === 'off' ? '关闭' : '减弱'}，桌面小马暂停显示`;
    if (!chosen.length) return `从下方选择最多 ${MAX_PONIES} 个角色陪你浏览`;
    if (previewPaused) return '暂时隐藏，离开此标签后恢复';
    if (atLimit) return '已选满，点击已选角色即可移除';
    return (
      <>
        <span className="pointer-coarse:hidden">点击小马查看台词，拖动调整位置</span>
        <span className="pointer-fine:hidden">轻触已选角色即可移除</span>
      </>
    );
  }
  const action =
    saveState === 'error' ? (
      <Button variant="tonal" size="xs" onClick={() => void flush()}>
        重试
      </Button>
    ) : offline.length ? (
      <Button
        variant="text"
        size="xs"
        disabled={!canEdit}
        onClick={() =>
          replaceAll(
            chosen.filter((name) => !offline.includes(name)),
            '已移除下线角色',
          )
        }
      >
        移除已下线
      </Button>
    ) : chosen.length ? (
      <Button variant="text" size="xs" disabled={!canEdit} onClick={() => replaceAll([], '已清空桌面小马')}>
        清空
      </Button>
    ) : undefined;

  const refreshing = catalogLoading || selection.isLoading;
  return (
    <SettingsSection
      title="桌面小马"
      icon={<MdPets size={ICON.control} />}
      actions={
        token ? (
          <>
            {ambient === 'standard' && (chosen.length > 0 || previewPaused) && (
              <IconButton
                aria-label={previewPaused ? '显示桌面小马' : '暂时隐藏桌面小马'}
                selected={previewPaused}
                onClick={() => setPreviewPaused(!previewPaused)}
                icon={previewPaused ? <MdVisibility /> : <MdVisibilityOff />}
              />
            )}
            <IconButton aria-label="刷新桌面小马" loading={refreshing} onClick={refresh} icon={<MdRefresh />} />
          </>
        ) : undefined
      }
      status={
        problem !== undefined && (
          <ErrorRetry
            size="inline"
            title="桌面小马加载失败"
            message={apiErrorMessage(problem)}
            onRetry={isRetryable(problem) ? refresh : undefined}
          />
        )
      }
    >
      {ready && !token ? (
        <SignInRequired size="inline" description="登录后即可选择并保存桌面小马" />
      ) : loading && problem === undefined ? (
        <ChooserSkeleton />
      ) : problem !== undefined ? null : !ponies.length ? (
        <EmptyState title="暂无可选角色" size="inline" />
      ) : (
        <>
          <SettingsRow
            label={
              <span className="tabular-nums">
                已选 {chosen.length} / {MAX_PONIES}
              </span>
            }
            badge={
              <span role="status" className="text-body-s text-on-surface-variant">
                {saveLabel}
              </span>
            }
            supporting={lineupHint()}
            action={action}
          >
            <Lineup
              names={chosen}
              ponies={ponies}
              disabled={!canEdit}
              fallbackFocus={() => search.current}
              onRemove={toggle}
            />
          </SettingsRow>
          <div className={cn(ROW_STACK_CLASS, styles.chooser)}>
            <div className="flex items-center gap-3">
              <SearchInput
                ref={search}
                value={query}
                placeholder="搜索角色名称…"
                aria-label="搜索桌面小马"
                className="min-w-0 flex-1"
                onChange={(value) => {
                  setQuery(value);
                  setPage(1);
                }}
              />
              <Chip
                variant="filter"
                selected={onlySelected}
                onClick={() => {
                  setOnlySelected((value) => !value);
                  setPage(1);
                }}
              >
                只看已选
              </Chip>
            </div>
            {matches.length > 0 && (
              <p className="flex items-center justify-between gap-3 text-body-s text-on-surface-variant">
                <span className="tabular-nums">
                  {query.trim() ? `找到 ${matches.length} 个角色` : onlySelected ? '已选的角色' : '全部角色'}
                </span>
                {pages > 1 && (
                  <span className="tabular-nums">{`${(currentPage - 1) * PONY_PAGE_SIZE + 1}–${Math.min(currentPage * PONY_PAGE_SIZE, matches.length)} / ${matches.length}`}</span>
                )}
              </p>
            )}
            <PresenceList
              items={pageChoices}
              getKey={(pony) => pony.name}
              variant="grid"
              resetKey={JSON.stringify([query, onlySelected, currentPage])}
              fallbackFocus={() => search.current}
            >
              {(entries, ref) => (
                <div className={pages > 1 ? styles.page : undefined}>
                  <div ref={ref} className={styles.grid} role="group" aria-label="桌面小马角色">
                    {entries.map(({ item: pony, key, leaving }) => (
                      <PonyCard
                        key={key}
                        pony={pony}
                        leaving={leaving}
                        selected={leaving || chosen.includes(pony.name)}
                        onToggle={toggle}
                      />
                    ))}
                    {!matches.length && (
                      <div className="col-span-full">
                        <EmptyState
                          size="inline"
                          title={onlySelected && !chosen.length ? '尚未选择角色' : '无匹配角色'}
                          description={query.trim() ? '可尝试输入角色的中文或英文名称' : undefined}
                          action={
                            <Button
                              variant="text"
                              onClick={() => {
                                setQuery('');
                                setOnlySelected(false);
                                setPage(1);
                                search.current?.focus();
                              }}
                            >
                              查看全部角色
                            </Button>
                          }
                        />
                      </div>
                    )}
                  </div>
                </div>
              )}
            </PresenceList>
            {pages > 1 && (
              <Pagination
                currentPage={currentPage}
                totalPages={pages}
                onPageChange={setPage}
                scrollToTop={false}
                siblings={1}
                className="mt-0"
              />
            )}
          </div>
        </>
      )}
    </SettingsSection>
  );
}

function PonyCard({
  pony,
  selected,
  leaving,
  onToggle,
}: {
  pony: PonyChoice;
  selected: boolean;
  leaving: boolean;
  onToggle: (name: string) => void;
}) {
  const { name, variant } = ponyNameParts(pony.name);
  const { anchorRef, anchorProps, tooltip } = useTooltip(leaving ? undefined : pony.name);
  return (
    <>
      <Card
        ref={anchorRef}
        {...anchorProps}
        interactive
        variant="filled"
        padding="sm"
        className={styles.choice}
        data-presence-key={pony.name}
        inert={leaving || undefined}
        aria-pressed={selected}
        aria-label={pony.name}
        onClick={() => onToggle(pony.name)}
      >
        <span className={styles.mark} aria-hidden="true">
          <CheckGlyph className="size-4" />
        </span>
        <PonyPreview key={pony.path} pony={pony} />
        <span
          className={cn('line-clamp-2 w-full wrap-anywhere', selected ? 'text-label-l-emphasized' : 'text-label-l')}
        >
          {name}
        </span>
        <span className={cn('min-h-5 w-full truncate text-body-s', !selected && 'text-on-surface-variant')}>
          {variant || ' '}
        </span>
      </Card>
      {tooltip}
    </>
  );
}

function LineupSlot({
  name,
  pony,
  leaving,
  disabled,
  onRemove,
}: {
  name: string;
  pony?: PonyChoice;
  leaving: boolean;
  disabled: boolean;
  onRemove: (name: string) => void;
}) {
  const { anchorRef, anchorProps, tooltip } = useTooltip(disabled || leaving ? undefined : `移除 ${name}`);
  return (
    <>
      <button
        ref={anchorRef as Ref<HTMLButtonElement>}
        {...anchorProps}
        type="button"
        data-presence-key={name}
        data-slot={leaving ? undefined : name}
        data-leaving={leaving ? name : undefined}
        data-filled=""
        data-ripple=""
        disabled={disabled || leaving}
        aria-label={`移除 ${name}`}
        onClick={() => onRemove(name)}
        className={cn(
          styles.slot,
          'state-layer cursor-pointer border-0 p-0 focus-visible:outline-hidden focus-visible:ring-2 focus-ring disabled:cursor-default',
        )}
      >
        <PonyPreview pony={pony} compact />
        <span className={styles.remove} aria-hidden="true">
          <MdClose size={ICON.dense} />
        </span>
      </button>
      {tooltip}
    </>
  );
}

/**
 * Who is with you: six places, filled in the order the ponies were chosen, so the limit is seen
 * rather than read. A pony that joins lands in its place; when one leaves, the ones after it close
 * the gap rather than jumping into it.
 */
function Lineup({
  names,
  ponies,
  disabled,
  fallbackFocus,
  onRemove,
}: {
  names: readonly string[];
  ponies: readonly PonyChoice[];
  disabled: boolean;
  fallbackFocus: () => HTMLElement | null;
  onRemove: (name: string) => void;
}) {
  return (
    <div className="relative">
      <div className={styles.lineup} aria-hidden="true">
        {Array.from({ length: MAX_PONIES }, (_, index) => (
          <span key={index} className={styles.slot} />
        ))}
      </div>
      <PresenceList items={names} getKey={(name) => name} variant="grid" fallbackFocus={fallbackFocus}>
        {(entries, ref) => (
          <div ref={ref} className={cn('absolute inset-0', styles.lineup)} role="group" aria-label="已选桌面小马">
            {entries.map(({ item: name, key, leaving }) => (
              <LineupSlot
                key={key}
                name={name}
                pony={ponies.find((item) => item.name === name)}
                leaving={leaving}
                disabled={disabled}
                onRemove={onRemove}
              />
            ))}
          </div>
        )}
      </PresenceList>
    </div>
  );
}

/** Placeholder while the dynamic desktop pony catalog and user selection load. */
function ChooserSkeleton() {
  return <PageLoadingIndicator size="pane" indicatorSize="lg" holdFooter label="正在加载桌面小马…" />;
}
