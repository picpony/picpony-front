'use client';
import { useState } from 'react';
import Button from '@/components/Button';
import { useConfirm } from '@/components/ConfirmDialog';
import { api } from '@/lib/api/http';
import { adminWrite } from '@/lib/adminMutations';
import { adoptGlossaryPolicy, type GlossaryPolicy } from '@/lib/glossaryPolicy';
import { useAdminMutation } from '../useAdminMutation';
import { defineAdminQuery, useAdminQuery } from '../queries';
import { ConfigEditor, ReadState } from '../siteTools/common';
import { AdminNote } from '../AdminForm';
import { fieldsPayload, type FieldSpec, type Values } from '@/lib/adminSiteTools/model';
const fields: FieldSpec[] = [
  {
    key: 'hit_seconds',
    label: '已翻译缓存（秒）',
    kind: 'number',
    min: 0,
    max: 7776000,
    helper: '0 表示不复用缓存，最多 90 天',
  },
  {
    key: 'miss_seconds',
    label: '未翻译缓存（秒）',
    kind: 'number',
    min: 0,
    max: 604800,
    helper: '0 表示每次重新查译，最多 7 天',
  },
];
const query = defineAdminQuery('glossary-cache', async (token, signal) => {
  const p = await api<GlossaryPolicy>('GET', '/admin/dictionary/cache-policy', { token, signal, cache: 'no-store' });
  return { ...p, values: { hit_seconds: String(p.hit_seconds), miss_seconds: String(p.miss_seconds) } as Values };
});
export default function CachePolicy({ token }: { token: string }) {
  const read = useAdminQuery(query, token);
  const mutation = useAdminMutation(token);
  const { confirmThen, confirmDialog } = useConfirm();
  const [open, setOpen] = useState(false);
  const save = (body: object) =>
    adminWrite<GlossaryPolicy>('PUT', '/admin/dictionary/cache-policy', { token, json: body });
  return (
    <div className="space-y-3">
      <Button size="xs" variant="text" onClick={() => setOpen(!open)}>
        {open ? '收起查译缓存设置' : '查译缓存设置'}
      </Button>
      {open && (
        <ReadState title="查译缓存设置加载失败" loading={read.loading} error={read.error} retry={read.refresh}>
          {read.data && (
            <ConfigEditor
              key={read.data.revision}
              title="标签查译缓存"
              token={token}
              initial={read.data.values}
              fields={fields}
              validate={(v) => fieldsPayload(fields, v)}
              save={(v) => save({ ...fieldsPayload(fields, v), expected_revision: read.data!.revision })}
              refresh={(p) => {
                adoptGlossaryPolicy(p);
                query.invalidate(token);
              }}
              confirmation={() => '确定更新缓存时间并使全站旧查译缓存失效吗？较短的时间会增加服务器请求。'}
              headerActions={
                <Button
                  variant="tonal"
                  size="xs"
                  loading={mutation.busy}
                  disabled={read.refreshing}
                  onClick={() =>
                    confirmThen(
                      '立即刷新全站查译缓存',
                      '使所有新版客户端的旧查译缓存失效。当前页面立即刷新，其他在线页面通常在 15 秒内或重新进入时刷新；离线浏览器联网后生效。不会修改词库数据。',
                      () =>
                        void mutation.run(
                          () =>
                            save({
                              hit_seconds: read.data!.hit_seconds,
                              miss_seconds: read.data!.miss_seconds,
                              expected_revision: read.data!.revision,
                            }),
                          (p) => {
                            adoptGlossaryPolicy(p);
                            query.invalidate(token);
                          },
                          '刷新缓存失败',
                        ),
                      { tone: 'filled', confirmLabel: '立即刷新' },
                    )
                  }
                >
                  立即刷新
                </Button>
              }
            >
              <AdminNote>
                仅影响标签中文与分类缓存，不影响原图、账号或浏览器其他设置。每次保存都会更新全站缓存版本。
              </AdminNote>
            </ConfigEditor>
          )}
        </ReadState>
      )}
      {confirmDialog}
    </div>
  );
}
