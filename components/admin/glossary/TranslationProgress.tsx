'use client';
import { useState } from 'react';
import Button from '@/components/Button';
import ProgressBar from '@/components/ProgressBar';
import SectionHeading from '@/components/SectionHeading';
import { formatCount } from '@/lib/format';
import { translatedShare } from './model';
import { type DictionaryStats, readTranslationLeaders } from '@/lib/api/picpony';
import { useResource, SKIP, defineResource } from '@/lib/resource';
import ErrorRetry from '@/components/ErrorRetry';
import { apiErrorMessage } from '@/lib/api/errors';
const fullRanking = defineResource<string, DictionaryStats['leaderboard']>({
  name: 'glossary-full-ranking',
  key: (revision) => revision,
  ttl: 30000,
  maxEntries: 1,
  fetch: (_, signal) => readTranslationLeaders(signal),
});
export default function TranslationProgress({
  stats,
  onTranslator,
}: {
  stats: DictionaryStats;
  onTranslator: (username: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [limit, setLimit] = useState(20);
  const popular = stats.ten_plus;
  const ratio = translatedShare(popular) ?? 0;
  const all = useResource(fullRanking, open ? JSON.stringify([stats.translated, stats.leaderboard]) : SKIP);
  const leaders = open && all.data ? all.data : (stats.leaderboard ?? []);
  return (
    <div className="space-y-3 pt-3">
      {popular && (
        <>
          <SectionHeading
            aside={
              <span className="tabular-nums">
                {formatCount(popular.translated)} / {formatCount(popular.total)} · {ratio.toFixed(2)}%
              </span>
            }
          >
            10 图及以上标签
          </SectionHeading>
          <ProgressBar label="10 图及以上标签翻译进度" value={ratio} />
          <p className="text-body-s text-on-surface-variant">
            此项不含画师与 OC 标签。两项进度均按全库统计，不受当前筛选影响。
          </p>
        </>
      )}
      <SectionHeading
        actions={
          <Button
            size="xs"
            variant="text"
            aria-expanded={open}
            onClick={() => {
              setOpen(!open);
              setLimit(20);
            }}
          >
            {open ? '收起排行' : '展开排行'}
          </Button>
        }
      >
        翻译贡献榜
      </SectionHeading>
      <p className="text-body-s text-on-surface-variant">
        按已翻译标签的最后编辑人计数。点击译者查看其词条，默认展示前 10 名。
      </p>
      {open && all.isLoading && <p role="status">正在读取完整排行…</p>}
      {open && !!all.error && (
        <ErrorRetry size="inline" title="完整排行读取失败" message={apiErrorMessage(all.error)} onRetry={all.refresh} />
      )}
      {!leaders.length ? (
        <p className="text-body-s">暂无贡献记录</p>
      ) : (
        <ol className="grid min-w-0 gap-2 @lg/glossary:grid-cols-2">
          {leaders.slice(0, open ? limit : 10).map((person, i) => (
            <li
              key={person.user_id}
              className="flex min-w-0 items-center gap-3 rounded-lg bg-surface-container-low px-3 py-2"
            >
              <span className="text-label-l text-primary tabular-nums">{i + 1}</span>
              <div className="min-w-0 flex-1">
                <Button
                  variant="text"
                  size="xs"
                  aria-label={'查看译者 ' + person.username}
                  onClick={() => onTranslator(person.username)}
                >
                  <span className="min-w-0 whitespace-normal wrap-anywhere">{person.username}</span>
                </Button>
              </div>
              <span className="text-label-l tabular-nums">{formatCount(person.count)} 条</span>
            </li>
          ))}
        </ol>
      )}
      {open && limit < leaders.length && (
        <Button size="xs" variant="tonal" onClick={() => setLimit(limit + 20)}>
          显示更多贡献者
        </Button>
      )}
    </div>
  );
}
