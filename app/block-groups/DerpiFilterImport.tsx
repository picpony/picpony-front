'use client';

import { useLayoutEffect, useRef, useState } from 'react';
import { MdFilterAlt, MdKey } from 'react-icons/md';
import Button from '@/components/Button';
import ButtonLink from '@/components/ButtonLink';
import EmptyState from '@/components/EmptyState';
import ErrorRetry from '@/components/ErrorRetry';
import { PageLoadingIndicator } from '@/components/LoadingIndicator';
import Modal from '@/components/Modal';
import StatusView from '@/components/StatusView';
import { settingsHref } from '@/app/settings/tabs';
import { apiErrorMessage, isRetryable } from '@/lib/api/errors';
import { MAX_GROUP_NAME, MAX_TAGS_PER_LIST, type DerpiFilterSummary, type ImportedFilter } from '@/lib/api/blockGroups';
import { ICON } from '@/lib/icons';
import { apiKeyPrompt, derpiCredential } from '@/lib/derpiCredential';
import { useSession } from '@/lib/hooks';
import { SKIP, useResource } from '@/lib/resource';
import { derpiFilters, derpiFilterTags, isCurrentDerpiCredential } from '@/lib/resources';
import { settle } from '@/lib/settle';

/** What an import makes of a filter: its two lists, capped at a group's own bound, and the name. */
export interface FilterImport {
  name: string;
  hidden: string[];
  spoilered: string[];
  /** Tags the caps left out, to say so. */
  dropped: number;
}

export function importOf(filter: ImportedFilter): FilterImport {
  const name = Array.from(filter.name.trim() || 'Derpibooru 过滤器')
    .slice(0, MAX_GROUP_NAME)
    .join('');
  const hidden = filter.hidden.slice(0, MAX_TAGS_PER_LIST);
  const spoilered = filter.spoilered.slice(0, MAX_TAGS_PER_LIST);
  return {
    name,
    hidden,
    spoilered,
    dropped: filter.hidden.length - hidden.length + (filter.spoilered.length - spoilered.length),
  };
}

interface DerpiFilterImportProps {
  isOpen: boolean;
  onClose: () => void;
  /** Whether a new group fits under the limit. */
  canCreate: boolean;
  /** Saves the import as a new group; resolves once it is on the list (throws on a refusal). */
  onImport: (result: FilterImport) => Promise<void>;
}

function FilterRows() {
  return <PageLoadingIndicator size="inline" indicatorSize="md" label="正在加载过滤规则…" className="min-h-36" />;
}

/**
 * 从 Derpibooru 导入 — the original front end's import: the filters the bound API key's account
 * made, each one turned into a new 屏蔽组 (its hidden tags and spoilered tags, ids resolved to
 * names, plus the plain tags its expressions name). A filter that is only expressions and
 * wildcards has nothing a block group can hold, and says so rather than making an empty group.
 */
export default function DerpiFilterImport({ isOpen, onClose, canCreate, onImport }: DerpiFilterImportProps) {
  const { user } = useSession();
  const credential = derpiCredential(user);
  const prompt = apiKeyPrompt(user?.upstream_credential_status, '需在设置中绑定 Derpibooru API Key，以读取你的过滤器');
  const read = useResource(derpiFilters, isOpen && credential ? credential : SKIP);
  const scope = isOpen && credential ? JSON.stringify([credential.token, credential.revision]) : null;
  const [attempt, setAttempt] = useState<{ scope: string; id: number; message?: string } | null>(null);
  if (attempt && attempt.scope !== scope) setAttempt(null);
  const importing = attempt && !attempt.message ? attempt.id : null;
  const pending = useRef<typeof attempt>(null);
  useLayoutEffect(
    () => () => {
      pending.current = null;
    },
    [scope],
  );

  const run = async (filter: DerpiFilterSummary) => {
    if (!scope || !credential || pending.current || !canCreate || !isCurrentDerpiCredential(credential)) return;
    const request = { scope, id: filter.id };
    pending.current = request;
    setAttempt(request);
    // A second import must use the current filter, not a retained answer undergoing revalidation.
    const detail = await settle(derpiFilterTags.read({ ...credential, id: filter.id }, { force: true }));
    if (pending.current !== request) return;
    if (!isCurrentDerpiCredential(credential)) {
      pending.current = null;
      setAttempt(null);
      return;
    }
    let message: string | undefined;
    if (!detail.ok) {
      message = apiErrorMessage(detail.error, '导入失败');
    } else {
      const result = importOf(detail.value);
      if (result.hidden.length === 0 && result.spoilered.length === 0) {
        message = '此过滤器仅包含搜索表达式或通配符，没有可导入的标签';
      } else {
        const imported = await settle(onImport(result));
        if (!imported.ok) message = apiErrorMessage(imported.error, '导入失败');
      }
    }
    if (pending.current !== request) return;
    pending.current = null;
    setAttempt(message ? { ...request, message } : null);
  };

  let body;
  if (prompt) {
    body = (
      <StatusView
        size="pane"
        icon={<MdKey size={ICON.display} />}
        {...prompt}
        action={
          <ButtonLink href={settingsHref('account')} onClick={onClose} variant="filled">
            前往设置
          </ButtonLink>
        }
      />
    );
  } else if (read.data === undefined && read.error === undefined) {
    body = <FilterRows />;
  } else if (read.data === undefined) {
    body = (
      <ErrorRetry
        size="pane"
        title="过滤器加载失败"
        message={apiErrorMessage(read.error)}
        onRetry={isRetryable(read.error) ? read.refresh : undefined}
      />
    );
  } else if (read.data.length === 0) {
    body = <EmptyState size="pane" icon={<MdFilterAlt size={ICON.display} />} title="暂无可导入的过滤器" />;
  } else {
    body = (
      <div>
        {!canCreate && (
          <p className="mb-3 px-1 text-body-m text-error" role="alert">
            屏蔽组已达上限，请删除部分后导入
          </p>
        )}
        <div role="list">
          {read.data.map((filter) => (
            <div role="listitem" key={filter.id} className="m3-row bg-surface-container-highest p-4">
              <div className="flex items-center gap-4">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-label-l text-on-surface" title={filter.name}>
                    {filter.name}
                  </p>
                  <p className="mt-0.5 line-clamp-2 wrap-anywhere text-body-s text-on-surface-variant">
                    {filter.description || '暂无简介'}
                  </p>
                </div>
                <Button
                  size="xs"
                  variant="tonal"
                  loading={importing === filter.id}
                  disabled={!canCreate || (importing !== null && importing !== filter.id)}
                  onClick={() => void run(filter)}
                >
                  导入
                </Button>
              </div>
              {attempt?.id === filter.id && attempt.message && (
                <p className="mt-2 text-body-s text-error" role="alert">
                  {attempt.message}
                </p>
              )}
            </div>
          ))}
        </div>
      </div>
    );
  }

  return (
    <Modal
      isOpen={isOpen}
      onClose={() => {
        if (importing === null) onClose();
      }}
      title="从 Derpibooru 导入"
      aria-describedby="derpi-import-intro"
      maxWidth="lg"
    >
      <p id="derpi-import-intro" className="mb-4 text-body-m text-on-surface-variant">
        选择 Derpibooru 过滤器，将其隐藏与遮挡标签导入为新的屏蔽组
      </p>
      {body}
    </Modal>
  );
}
