'use client';
import { useState } from 'react';
import { useTextTranslation } from '@/lib/translation';
import { MdTranslate, MdArrowUpward, MdClose } from 'react-icons/md';
import { SKIP, useResource, defineResource } from '@/lib/resource';
import { getTagTranslations } from '@/lib/api/picpony';
import { searchDerpiTags, type DerpiTag } from '@/lib/api/derpi';
import { apiErrorMessage } from '@/lib/api/errors';
import Button from '@/components/Button';
import IconButton from '@/components/IconButton';
import ErrorRetry from '@/components/ErrorRetry';
import {
  translationTerms,
  referenceNames,
  replaceName,
  parseTranslations,
  withSuggestion,
  type TagForm,
} from './model';

const terms = defineResource<string[], Record<string, string>>({
  name: 'glossary-word-reference',
  key: (words) => JSON.stringify(words),
  ttl: 30000,
  maxEntries: 8,
  fetch: async (words, signal) => (await getTagTranslations(words, signal)).translations,
});
const source = defineResource<string, DerpiTag | null>({
  name: 'glossary-derpi-reference',
  key: (en) => en,
  ttl: 60000,
  maxEntries: 8,
  fetch: async (en, signal) =>
    (await searchDerpiTags(en, signal)).tags.find((t) => t.name.trim().toLowerCase() === en) ?? null,
});
function TranslateNote({
  value,
  form,
  busy,
  onChange,
}: {
  value: string;
  form: TagForm;
  busy: boolean;
  onChange: (next: Partial<TagForm>) => void;
}) {
  const [error, setError] = useState('');
  const reply = useTextTranslation(value, setError);
  return (
    <div className="space-y-2">
      <Button
        size="xs"
        variant="text"
        disabled={busy}
        loading={reply.busy}
        onClick={() => {
          setError('');
          reply.toggle();
        }}
      >
        {reply.translation ? '收起译文' : '翻译说明'}
      </Button>
      {value.length > 4000 && <p className="text-body-s text-on-surface-variant">仅翻译前 4,000 个字符</p>}
      {error && (
        <p role="alert" className="text-body-s text-error">
          {error}
        </p>
      )}
      {reply.translation && (
        <>
          <p className="whitespace-pre-wrap text-body-m wrap-anywhere">{reply.translation}</p>
          <Button
            size="xs"
            variant="tonal"
            disabled={busy || form.description.includes(reply.translation)}
            onClick={() =>
              onChange({ description: [form.description, reply.translation].filter(Boolean).join('\n\n') })
            }
          >
            追加译文
          </Button>
        </>
      )}
    </div>
  );
}

export default function TranslationDesk({
  form,
  busy,
  onChange,
}: {
  form: TagForm;
  busy: boolean;
  onChange: (next: Partial<TagForm>) => void;
}) {
  const [open, setOpen] = useState(false);
  const [external, setExternal] = useState(false);
  const en = form.en.trim().toLowerCase();
  const lookup = useResource(source, open && external && en ? en : SKIP);
  const tag = lookup.data;
  const related = referenceNames(tag);
  const words = translationTerms(en, related);
  const refs = useResource(terms, open && words.length ? words : SKIP);
  const { cn, aliases } = parseTranslations(form.translations);
  const names = cn ? [cn, ...aliases] : [];
  const description = typeof tag?.description === 'string' ? tag.description.trim() : '';
  const short = typeof tag?.short_description === 'string' ? tag.short_description.trim() : '';
  const target = typeof tag?.aliased_tag === 'string' ? tag.aliased_tag : '';
  const add = (v: string) => onChange({ translations: withSuggestion(form.translations, v) });
  return (
    <section className="min-w-0 space-y-3" aria-label="小编翻译辅助">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="xs"
          variant="tonal"
          icon={<MdTranslate />}
          aria-expanded={open}
          disabled={busy || !en}
          onClick={() => setOpen(!open)}
        >
          {open ? '收起翻译辅助' : '翻译辅助'}
        </Button>
        {open && <span className="text-body-s text-on-surface-variant">仅修改草稿，保存后生效</span>}
      </div>
      {open && (
        <div className="space-y-3 rounded-xl bg-surface-container-low p-3">
          <div className="space-y-2">
            <h4 className="text-title-s">译名顺序</h4>
            {names.length === 0 && (
              <p className="text-body-s text-on-surface-variant">可从下方参考添加译名，第一项为主译名。</p>
            )}
            {names.map((v, i) => (
              <div key={v} className="flex min-w-0 items-center gap-2">
                <span className="shrink-0 text-label-l text-on-surface-variant">{i ? '别名' : '主译名'}</span>
                <span className="min-w-0 flex-1 text-body-m wrap-anywhere">{v}</span>
                {i > 0 && (
                  <IconButton
                    size="sm"
                    aria-label={'设为主译名 ' + v}
                    disabled={busy}
                    onClick={() => onChange({ translations: replaceName(names, i, true) })}
                    icon={<MdArrowUpward />}
                  />
                )}
                <IconButton
                  size="sm"
                  aria-label={'移除译名 ' + v}
                  disabled={busy}
                  onClick={() => onChange({ translations: replaceName(names, i, false) })}
                  icon={<MdClose />}
                />
              </div>
            ))}
          </div>
          <div className="space-y-2">
            <h4 className="text-title-s">拆词与关联译名</h4>
            {refs.error ? (
              <ErrorRetry
                size="inline"
                title="词库参考读取失败"
                message={apiErrorMessage(refs.error)}
                onRetry={refs.refresh}
              />
            ) : refs.isLoading ? (
              <p role="status">正在查询词库…</p>
            ) : (
              <div className="flex flex-wrap gap-2">
                {words.map((word) => {
                  const value = refs.data && Object.hasOwn(refs.data, word) ? refs.data[word] : undefined;
                  return value && typeof value === 'string' ? (
                    <Button
                      key={word}
                      size="xs"
                      variant="tonal"
                      disabled={busy || names.includes(value)}
                      onClick={() => add(value)}
                    >
                      <span className="whitespace-normal wrap-anywhere">{word + ' · ' + value}</span>
                    </Button>
                  ) : (
                    <span key={word} className="text-body-s text-on-surface-variant wrap-anywhere">
                      {word} · 暂无译名
                    </span>
                  );
                })}
              </div>
            )}
          </div>
          <Button size="xs" variant="text" aria-expanded={external} onClick={() => setExternal(!external)}>
            {external ? '收起 Derpibooru 参考' : '查看 Derpibooru 参考'}
          </Button>
          {external &&
            (lookup.error ? (
              <ErrorRetry
                size="inline"
                title="标签资料读取失败"
                message={apiErrorMessage(lookup.error)}
                onRetry={lookup.refresh}
              />
            ) : lookup.isLoading ? (
              <p role="status">正在查找同名标签…</p>
            ) : !tag ? (
              <p className="text-body-s">搜索结果中没有同名标签</p>
            ) : (
              <div className="space-y-2 text-body-m wrap-anywhere">
                <p className="text-title-s">
                  {tag.name} · {tag.images.toLocaleString()} 张图
                </p>
                {target && <p>指向标签：{target}</p>}
                {related.length > 0 && (
                  <p className="text-body-s text-on-surface-variant">关联名称：{related.join('、')}</p>
                )}
                {[...new Set([short, description].filter(Boolean))].map((v, i) => (
                  <div key={i} className="space-y-1">
                    <p className="whitespace-pre-wrap">{v}</p>
                    <Button
                      size="xs"
                      variant="tonal"
                      disabled={busy || form.description.includes(v)}
                      onClick={() => onChange({ description: [form.description, v].filter(Boolean).join('\n\n') })}
                    >
                      {v === short ? '追加短说明' : '追加详细说明'}
                    </Button>
                    <TranslateNote key={v} value={v} form={form} busy={busy} onChange={onChange} />
                  </div>
                ))}
              </div>
            ))}
        </div>
      )}
    </section>
  );
}
