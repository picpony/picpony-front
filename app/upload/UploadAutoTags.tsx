'use client';

import { useId } from 'react';
import { MdAutoAwesome, MdCheck, MdRefresh, MdUndo } from 'react-icons/md';
import Button from '@/components/Button';
import ErrorRetry from '@/components/ErrorRetry';
import FollowHeight from '@/components/FollowHeight';
import { apiErrorMessage, isRetryable } from '@/lib/api/errors';
import { canAutoTag } from '@/lib/api/upload';
import { SKIP, useResource } from '@/lib/resource';
import { autoTagStatus } from '@/lib/upload/queries';
import { cancelAutoTags, startAutoTags, undoAutoTags, type AutoTagState } from './uploadStore';

interface Props {
  token: string;
  file: File | null;
  result: AutoTagState | null;
  disabled: boolean;
}

const DISCLOSURE = '点击后，图片将交由模型分析。发布前请核对分级和标签。';
const FIRST_FRAME = '仅分析首帧，请手动核对分级。';

function describe(result: AutoTagState): string {
  switch (result.phase) {
    case 'pending':
      return '正在分析图片…你可以继续编辑分级和标签。停止等待后，已提交的分析仍可能继续。';
    case 'stopped':
      return '已停止等待，已提交的分析仍可能继续。再次打标会重新发送图片。';
    case 'failed':
      return result.retryable ? `${result.message}。重试会再次发送图片供模型分析，发布前请核对。` : result.message;
    case 'empty':
      return `模型没有找到合适的标签，请手动添加。${result.firstFrameOnly ? FIRST_FRAME : ''}`;
    case 'unchanged':
      return result.firstFrameOnly ? `没有可补充的标签。${FIRST_FRAME}` : '没有可补充的标签，请核对分级和标签。';
    case 'undone':
      return result.firstFrameOnly ? `已撤销自动打标。${FIRST_FRAME}` : '已撤销自动打标，仍可手动编辑。';
    case 'applied': {
      if (result.firstFrameOnly) return `已添加 ${result.tags.length} 个标签。${FIRST_FRAME}`;
      if (!result.tags.length) return '已选择分级，发布前请核对。';
      const action = result.rating ? '已选择分级并添加' : '已添加';
      return `${action} ${result.tags.length} 个标签，发布前请核对分级和标签。`;
    }
  }
}

/** Availability is a read. Selecting a file never sends its contents. */
export default function UploadAutoTags({ token, file, result, disabled }: Props) {
  const hintId = useId();
  const pending = result?.phase === 'pending';
  const retry = result?.phase === 'failed' && result.retryable;
  const idle = !result || result.phase === 'stopped';
  const finished = !idle && result.phase !== 'failed' && !pending;
  const eligible = canAutoTag(file);
  const check = eligible && (idle || retry);
  const status = useResource(autoTagStatus, check ? { token } : SKIP);
  const loadError = check && status.data !== true && status.error !== undefined;
  const available = check && status.data === true;
  const unavailable = check && status.data === false;
  let hint = result ? describe(result) : DISCLOSURE;
  if (file && !eligible) hint = '此文件不支持自动打标，请手动填写分级和标签。';
  else if (unavailable && !status.isLoading) hint = '本站暂未开启自动打标，请手动填写分级和标签。';
  else if (check && !available) hint = '正在检查自动打标是否可用…';

  return (
    <FollowHeight className="@container" watch={file ? (loadError ? 'error' : hint) : null}>
      {file &&
        (loadError ? (
          <ErrorRetry
            size="inline"
            title="自动打标状态加载失败"
            message={apiErrorMessage(status.error)}
            onRetry={!disabled && isRetryable(status.error) ? status.refresh : undefined}
          />
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 pt-4">
            <Button
              variant="tonal"
              icon={finished ? <MdCheck /> : retry ? <MdRefresh /> : <MdAutoAwesome />}
              aria-describedby={hintId}
              disabled={disabled || !available}
              loading={pending}
              onClick={() => void startAutoTags(token, file)}
            >
              {finished ? '已分析' : retry ? '重试打标' : '自动打标'}
            </Button>
            <p
              id={hintId}
              role="status"
              className="order-last w-full min-w-0 text-body-s text-on-surface-variant @md:order-none @md:w-auto @md:flex-1"
            >
              {hint}
            </p>
            {unavailable && (
              <Button variant="text" size="xs" disabled={disabled} loading={status.isLoading} onClick={status.refresh}>
                重新检查
              </Button>
            )}
            {pending && (
              <Button variant="text" size="xs" aria-describedby={hintId} onClick={() => cancelAutoTags(token, file)}>
                停止等待
              </Button>
            )}
            {result?.phase === 'applied' && (
              <Button
                variant="text"
                size="xs"
                icon={<MdUndo />}
                disabled={disabled}
                onClick={() => undoAutoTags(token, file)}
              >
                撤销打标
              </Button>
            )}
          </div>
        ))}
    </FollowHeight>
  );
}
