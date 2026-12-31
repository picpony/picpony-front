'use client';

import { useId, useState } from 'react';
import Button from '@/components/Button';
import { useConfirm } from '@/components/ConfirmDialog';
import SectionHeading from '@/components/SectionHeading';
import { showToast } from '@/components/Toast';
import { fieldsPayload, type FieldSpec, type Values } from '@/lib/adminSiteTools/model';
import { getGlossaryCachePolicy, saveGlossaryCachePolicy } from '@/lib/api/admin';
import { catalogWrite } from '@/lib/api/adminCatalogTools';
import { ApiError } from '@/lib/api/errors';
import { MAX_HIT_SECONDS, MAX_MISS_SECONDS, validGlossaryPolicy, type GlossaryPolicy } from '@/lib/glossaryPolicy';
import { adoptGlossaryPolicy } from '@/lib/tagTranslations';
import { AdminForm, AdminNote, FormActions } from '../AdminForm';
import MutationResult from '../catalogTools/MutationResult';
import { useCatalogMutation } from '../catalogTools/useCatalogMutation';
import { defineAdminQuery, useAdminQuery } from '../queries';
import { fieldErrors, ReadState, SettingsFields } from '../siteTools/common';

const fields: FieldSpec[] = [
  {
    key: 'hit_seconds',
    label: '已翻译缓存（秒）',
    kind: 'number',
    min: 0,
    max: MAX_HIT_SECONDS,
    helper: '0 表示不复用缓存，最多 90 天',
  },
  {
    key: 'miss_seconds',
    label: '未翻译缓存（秒）',
    kind: 'number',
    min: 0,
    max: MAX_MISS_SECONDS,
    helper: '0 表示每次重新查译，最多 7 天',
  },
];

const query = defineAdminQuery('glossary-cache', async (token, signal) => {
  const policy = await getGlossaryCachePolicy(token, signal);
  if (!validGlossaryPolicy(policy)) throw new ApiError('invalid');
  return policy;
});

async function writePolicy(token: string, policy: GlossaryPolicy) {
  try {
    return await catalogWrite(async () => {
      const saved = await saveGlossaryCachePolicy(token, policy);
      if (
        !validGlossaryPolicy(saved) ||
        saved.revision !== policy.revision + 1 ||
        saved.hit_seconds !== policy.hit_seconds ||
        saved.miss_seconds !== policy.miss_seconds
      ) {
        throw new ApiError('invalid');
      }
      return saved;
    });
  } catch (error) {
    // Re-read for comparison after a conflict or a lost acknowledgement. Never repeat the PUT.
    query.expire(token);
    throw error;
  }
}

export default function CachePolicy({ token }: { token: string }) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<{ revision: number; values: Values } | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const read = useAdminQuery(query, open ? token : '');
  const policy = read.data;
  const mutation = useCatalogMutation(token);
  const { confirmThen, confirmDialog } = useConfirm();
  const heading = useId();
  const stale = draft !== null && draft.revision !== policy?.revision;
  const locked = mutation.busy || mutation.uncertain || read.refreshing;
  const reset = () => {
    setDraft(null);
    setErrors({});
    mutation.report('');
  };

  const submit = (refresh: boolean) => {
    if (!policy || locked || stale || (refresh && draft)) return;
    let next = policy;
    if (draft) {
      try {
        const values = fieldsPayload(fields, draft.values);
        next = {
          hit_seconds: Number(values.hit_seconds),
          miss_seconds: Number(values.miss_seconds),
          revision: draft.revision,
        };
      } catch (error) {
        setErrors(fieldErrors(error));
        return;
      }
    }
    confirmThen(
      refresh ? '确认刷新全站查译缓存' : '确认保存标签查译缓存',
      refresh
        ? '确定要刷新全站查译缓存吗？不会修改词库或缓存时间。其他在线页面通常会在 15 秒内更新，离线页面会在联网后更新。'
        : '确定要保存缓存时间并刷新全站查译缓存吗？时间越短，重新查译的请求越多。',
      () =>
        mutation.run(
          () => writePolicy(token, next),
          () => {
            reset();
            showToast(refresh ? '已刷新全站查译缓存' : '已保存缓存设置并刷新全站查译缓存', 'success');
          },
          (saved) => {
            adoptGlossaryPolicy(saved);
            query.write(token, saved, { fresh: true });
          },
          refresh ? 'refresh' : 'save',
        ),
      { tone: 'filled' },
    );
  };

  return (
    <div className="space-y-3">
      <Button size="xs" variant="text" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? '收起查译缓存设置' : '查译缓存设置'}
      </Button>
      {open && (
        <ReadState title="查译缓存设置加载失败" loading={read.loading} error={read.error} retry={read.refresh}>
          {policy && (
            <AdminForm panel onSubmit={() => submit(false)} aria-labelledby={heading}>
              <SectionHeading as="h3" id={heading}>
                标签查译缓存
              </SectionHeading>
              <AdminNote>仅影响标签译名和分类。每次保存都会刷新全站缓存，当前版本为 {policy.revision}。</AdminNote>
              <SettingsFields
                fields={fields}
                values={
                  draft?.values ?? {
                    hit_seconds: String(policy.hit_seconds),
                    miss_seconds: String(policy.miss_seconds),
                  }
                }
                busy={locked || stale}
                errors={errors}
                onChange={(values) => {
                  setDraft({ revision: policy.revision, values });
                  setErrors({});
                  mutation.report('');
                }}
              />
              {stale && <AdminNote tone="warning">缓存设置已更新，请载入最新配置后再修改。</AdminNote>}
              <MutationResult mutation={mutation} />
              <FormActions>
                {draft ? (
                  <Button variant="text" disabled={locked} onClick={reset}>
                    {stale ? '载入最新配置' : '放弃修改'}
                  </Button>
                ) : (
                  <Button
                    variant="tonal"
                    disabled={locked}
                    loading={mutation.busyRow === 'refresh'}
                    onClick={() => submit(true)}
                  >
                    立即刷新
                  </Button>
                )}
                <Button type="submit" variant="filled" disabled={locked || stale} loading={mutation.busyRow === 'save'}>
                  保存标签查译缓存
                </Button>
              </FormActions>
            </AdminForm>
          )}
        </ReadState>
      )}
      {confirmDialog}
    </div>
  );
}
