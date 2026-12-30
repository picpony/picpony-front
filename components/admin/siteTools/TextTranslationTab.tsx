'use client';

import { useState } from 'react';
import Badge from '@/components/Badge';
import Button from '@/components/Button';
import { useConfirm } from '@/components/ConfirmDialog';
import { translateText } from '@/lib/api/translate';
import { translateSwitch } from '@/lib/resources';
import { apiErrorMessage, isApiError } from '@/lib/api/errors';
import { useAdminMutation } from '../useAdminMutation';
import * as api from '@/lib/api/adminSiteTools';
import {
  FormProblem,
  lensFields,
  lensPayload,
  textTranslationFields,
  textTranslationPayload,
} from '@/lib/adminSiteTools/model';
import { AdminNote } from '../AdminForm';
import SectionHeader from '../SectionHeader';
import { useAdminQuery } from '../queries';
import type { AdminPanelProps } from '../registry';
import { ConfigEditor, ReadState, protectedPanel } from './common';
import { lensQuery, textTranslationQuery } from './queries';

function Diagnostics({ token, lens = false, ready }: { token: string; lens?: boolean; ready: boolean }) {
  const mutation = useAdminMutation(token);
  const { confirmThen, confirmDialog } = useConfirm();
  const [result, setResult] = useState<{ message: string; ok: boolean } | null>(null);
  const run = (real: boolean) => {
    const key = real ? 'real' : 'health';
    setResult(null);
    void mutation.run(
      async () => {
        try {
          if (lens) {
            const report = await api.probeLens(token, real);
            return {
              ok: true,
              message: real
                ? '测试图已翻译 · JPEG · ' + report.elapsed_ms + ' 毫秒'
                : '服务在线 · ' + report.elapsed_ms + ' 毫秒（未验证密钥）',
            };
          }
          const started = performance.now();
          const answer = await translateText('Hello, little pony!');
          if (!answer?.trim()) throw new Error('未收到译文');
          return { ok: true, message: '翻译成功 · ' + Math.round(performance.now() - started) + ' 毫秒 · ' + answer };
        } catch (err) {
          return { message: apiErrorMessage(err, '测试失败，请检查已保存的配置'), ok: false };
        }
      },
      (v) => setResult(v),
      '测试失败',
      { key },
    );
  };
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        {lens && (
          <Button
            size="xs"
            variant="tonal"
            disabled={mutation.busy}
            loading={mutation.isPending('health')}
            onClick={() => run(false)}
          >
            检查连接
          </Button>
        )}
        <Button
          size="xs"
          variant="tonal"
          disabled={!ready || mutation.busy}
          loading={mutation.isPending('real')}
          onClick={() =>
            confirmThen(
              lens ? '测试图片翻译' : '测试文本翻译',
              lens
                ? '将使用已保存的密钥向 Google Lens 发送一张固定英文测试图，不包含用户图片。'
                : '将使用已保存的 Azure 配置翻译“Hello, little pony!”，会消耗少量翻译额度。',
              () => run(true),
              { tone: 'filled', confirmLabel: '开始测试' },
            )
          }
        >
          {lens ? '测试图片翻译' : '测试文本翻译'}
        </Button>
      </div>
      <div role="status" className="text-body-s wrap-anywhere">
        {result ? (
          <span className={result.ok ? 'text-on-surface-variant' : 'text-error'}>{result.message}</span>
        ) : (
          <span className="text-on-surface-variant">
            {mutation.busy ? '正在测试…' : '测试使用已保存的设置，不会提交当前草稿。'}
          </span>
        )}
      </div>
      {confirmDialog}
    </div>
  );
}

function TextTranslationTab({ token }: AdminPanelProps) {
  const read = useAdminQuery(textTranslationQuery, token);
  const lens = useAdminQuery(lensQuery, token);
  const cfg = lens.data;
  const { confirmThen, confirmDialog } = useConfirm();
  return (
    <div className="space-y-6">
      <SectionHeader
        section="text-translation"
        refreshLabel="刷新设置"
        onRefresh={() => {
          read.refresh();
          lens.refresh();
        }}
        isLoading={read.refreshing || lens.refreshing}
      />
      <ReadState
        title="文本翻译设置加载失败"
        loading={read.loading}
        error={read.error}
        retry={read.retryable ? read.refresh : undefined}
      >
        {read.data && (
          <ConfigEditor
            title="Azure 文本翻译"
            headerActions={
              <Badge tone={read.data.values.enabled && read.data.readable ? 'success' : 'neutral'}>
                {!read.data.readable ? '配置异常' : read.data.values.enabled ? '已开启' : '已关闭'}
              </Badge>
            }
            token={token}
            initial={read.data.values}
            fields={textTranslationFields}
            validate={textTranslationPayload}
            save={(v) => api.saveTextTranslation(token, v)}
            refresh={() => textTranslationQuery.invalidate(token)}
            confirmation={(v) =>
              `确定要保存文本翻译设置吗？${v.clear_key ? '已保存的密钥将被清除，文本翻译将无法使用。' : '全站的文本翻译将使用新设置。'}`
            }
          >
            <AdminNote>
              {!read.data.readable
                ? '密钥无法解密，请检查服务器密钥环。'
                : read.data.hasKey
                  ? `已保存密钥（${read.data.masked}），留空即可保留。`
                  : '尚未保存密钥。'}
            </AdminNote>
            <Diagnostics
              key={read.data.masked + JSON.stringify(read.data.values)}
              token={token}
              ready={read.data.readable && read.data.hasKey && !!read.data.values.enabled}
            />
          </ConfigEditor>
        )}
      </ReadState>
      <ReadState
        title="图片翻译设置加载失败"
        loading={lens.loading}
        error={lens.error}
        retry={lens.retryable ? lens.refresh : undefined}
      >
        {cfg && (
          <ConfigEditor
            title="Google Lens 图片翻译"
            token={token}
            initial={cfg.values}
            fields={lensFields}
            validate={(v) => {
              if (v.revision !== cfg.values.revision)
                throw new FormProblem({ form: '请先载入最新设置，再重新核对修改' });
              return lensPayload(v);
            }}
            save={(v) =>
              api.saveLens(token, v).catch((error: unknown) => {
                if (isApiError(error) && error.status === 409) lensQuery.invalidate(token);
                throw error;
              })
            }
            extraFields={({ values, busy, onChange }) =>
              values.revision !== cfg.values.revision && (
                <div role="alert" className="space-y-2">
                  <AdminNote tone="warning">图片翻译设置已更新。当前草稿基于旧版本，尚未保存。</AdminNote>
                  <Button
                    size="xs"
                    variant="tonal"
                    disabled={busy || lens.refreshing}
                    onClick={() =>
                      confirmThen(
                        '确认载入最新设置',
                        '确定要放弃此图片翻译草稿，载入最新设置吗？未保存的密钥和其他修改将丢失。',
                        () => onChange(cfg.values),
                        { tone: 'danger', confirmLabel: '放弃并载入' },
                      )
                    }
                  >
                    载入最新设置
                  </Button>
                </div>
              )
            }
            refresh={(_, values) => {
              lensQuery.invalidate(token);
              translateSwitch.write({}, values.translate_enabled === true);
            }}
            confirmation={(v) =>
              v.clear_key
                ? '将关闭图片翻译并清除密钥，重新启用时需要再次填写。'
                : '确定保存图片翻译设置吗？减小缓存容量可能会清理旧译图。'
            }
            headerActions={
              <Badge tone={cfg.values.translate_enabled && cfg.readable ? 'success' : 'neutral'}>
                {!cfg.readable ? '配置异常' : cfg.values.translate_enabled ? '已开启' : '已关闭'}
              </Badge>
            }
          >
            <div className="space-y-2">
              <p className="text-body-m wrap-anywhere">
                本机服务 · <span className="font-mono">{cfg.endpoint}</span>
              </p>
              <p className="text-body-s text-on-surface-variant tabular-nums">
                单次处理 1 张 · 已缓存 {cfg.entries} 张 · {(cfg.bytes / 1048576).toFixed(1)} / {cfg.values.cache_mib}{' '}
                MiB
              </p>
              <AdminNote>
                {!cfg.readable
                  ? '密钥无法解密，请检查服务器密钥环。'
                  : cfg.hasKey
                    ? '已保存密钥（' + cfg.masked + '）'
                    : '尚未配置密钥，可先检查服务连接。'}{' '}
                服务地址由服务器指定。
              </AdminNote>
            </div>
            <Diagnostics key={String(cfg.values.revision)} token={token} lens ready={cfg.hasKey && cfg.readable} />
          </ConfigEditor>
        )}
      </ReadState>
      {confirmDialog}
    </div>
  );
}
export default protectedPanel(TextTranslationTab);
