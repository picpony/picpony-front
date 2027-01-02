import { useId, useRef, useState } from 'react';
import { MdClose, MdKeyboardArrowDown, MdKeyboardArrowUp } from 'react-icons/md';
import Badge from '@/components/Badge';
import Button from '@/components/Button';
import { useConfirm } from '@/components/ConfirmDialog';
import IconButton from '@/components/IconButton';
import { Textarea } from '@/components/Input';
import PresenceList from '@/components/PresenceList';
import SectionHeading from '@/components/SectionHeading';
import Select, { type SelectOption } from '@/components/Select';
import { showToast } from '@/components/Toast';
import {
  bindingPrompt,
  modelBindingProblem,
  chatRoutingFor,
  chatRoutingProblem,
  duplicateModelNames,
  modelOption,
  modelStatusBadge,
  moveFallback,
  readyModel,
  selectChatPrimary,
  type ChatRouting,
} from '@/lib/adminSiteTools/model';
import { publishSemanticBinding } from '@/lib/adminSiteTools/propagation';
import * as api from '@/lib/api/adminSiteTools';
import { assistantQuota, assistantRuntime } from '@/lib/assistant/queries';
import { autoTagStatus } from '@/lib/upload/queries';
import { AdminForm, AdminNote, FormActions } from '../AdminForm';
import MutationResult from '../catalogTools/MutationResult';
import { useCatalogMutation } from '../catalogTools/useCatalogMutation';
import { assistantQuery } from './queries';

type Config = Awaited<ReturnType<typeof api.readAssistantConfig>>;
interface Props {
  token: string;
  config: Config;
}

/** Keep an unavailable binding visible but never offer it for a new selection. */
function modelOptions(models: api.AssistantModel[], selected: string | null, names: ReadonlyMap<string, string>) {
  const option = (m: api.AssistantModel) => modelOption(m, names.get(m.id));
  const options: SelectOption[] = models.filter(readyModel).map(option);
  if (selected && !options.some((o) => o.value === selected)) {
    const unavailable = models.find((m) => m.id === selected);
    options.unshift({
      ...(unavailable ? option(unavailable) : { value: selected, label: '模型已删除' }),
      disabled: true,
    });
  }
  return options;
}

/** A draft must not overwrite a newer shared snapshot after a refresh or a write in another tab. */
function useBindingDraft<T>(token: string, revision: number, initial: T) {
  const [draft, setDraft] = useState<{ revision: number; value: T } | null>(null);
  const mutation = useCatalogMutation(token);
  const { confirmThen, confirmDialog } = useConfirm();
  const stale = draft !== null && draft.revision !== revision;
  const locked = mutation.busy || mutation.uncertain;
  const reset = () => {
    mutation.report('');
    setDraft(null);
  };
  return {
    value: draft ? draft.value : initial,
    change: (value: T) => {
      mutation.report('');
      setDraft({ revision, value });
    },
    dirty: draft !== null,
    busy: mutation.busy,
    disabled: locked || stale,
    resetButton: draft && (
      <Button variant="text" disabled={locked} onClick={reset}>
        {stale ? '载入最新配置' : '放弃修改'}
      </Button>
    ),
    feedback: (
      <>
        {stale && <AdminNote tone="warning">配置已更新。请载入最新配置后再修改。</AdminNote>}
        <MutationResult mutation={mutation} />
        {confirmDialog}
      </>
    ),
    submit: <R,>(action: string, message: string, request: () => Promise<R>, committed: (saved: R) => void) => {
      if (locked || stale) return;
      confirmThen(
        `确认${action}`,
        message,
        () =>
          mutation.run(
            request,
            () => {
              reset();
              showToast(`已${action}`, 'success');
            },
            committed,
          ),
        { tone: 'filled' },
      );
    },
  };
}

const CHAT_ROUTING_HINT =
  '每轮最多尝试 3 个就绪模型（含主模型）。优先使用主模型，再按顺序从全部备选中选择可用模型，成功后不再切换。';

export function ChatRoutingSection({ token, config }: Props) {
  const heading = useId();
  const fallbackHeading = useRef<HTMLSpanElement>(null);
  const [pausing, setPausing] = useState(false);
  const saved = chatRoutingFor(config.models);
  const editor = useBindingDraft(token, config.revision, saved);
  const route = editor.value;
  const { primary_model_id: primary, fallback_model_ids: fallbacks } = route;
  const selected = config.models.find((m) => m.id === primary);
  const names = duplicateModelNames(config.models);
  const options = modelOptions(config.models, primary, names);
  const candidates = options.filter((o) => !o.disabled && o.value !== primary && !fallbacks.includes(o.value));
  const problem = chatRoutingProblem(route, config.models);
  const savedProblem = chatRoutingProblem(saved, config.models);
  const paused = saved.primary_model_id === null;
  const updateFallbacks = (ids: string[]) => editor.change({ ...route, fallback_model_ids: ids });
  const save = (next: ChatRouting) => {
    if (chatRoutingProblem(next, config.models)) return;
    const pause = next.primary_model_id === null;
    const primaryName = selected && (names.get(selected.id) ?? selected.name);
    const details = next.fallback_model_ids
      .map((id, i) => (names.has(id) ? `\n备选 ${i + 1}：${names.get(id)}` : ''))
      .join('');
    editor.submit(
      pause ? '暂停对话路由' : '保存对话路由',
      pause
        ? '确定要暂停对话路由吗？保存后将清空主模型与备选顺序，彩彩 AI 将无法处理新对话。自动打标和智能搜索不受影响。'
        : `确定要保存对话路由吗？将使用${primaryName}（${selected?.provider_name}）作为主模型${fallbacks.length ? `，另有 ${fallbacks.length} 个备选模型。${details}\n${CHAT_ROUTING_HINT}` : '，不使用备选模型。'}`,
      () => {
        setPausing(pause);
        return api.saveAssistantChatRoutingConfig(token, config.revision, next, config.models);
      },
      (snapshot) => {
        assistantQuery.write(token, snapshot);
        assistantRuntime.invalidate({ token });
        assistantQuota.invalidate({ token });
      },
    );
  };
  return (
    <AdminForm
      panel
      aria-labelledby={heading}
      onSubmit={() => {
        if (editor.dirty && primary) save(route);
      }}
    >
      <SectionHeading
        as="h3"
        id={heading}
        aside={
          <Badge size="sm" tone={savedProblem ? 'warning' : paused ? 'neutral' : 'success'}>
            {savedProblem ? '有模型未就绪' : paused ? '已暂停' : '已启用'}
          </Badge>
        }
      >
        对话路由
      </SectionHeading>
      <p className="text-body-m text-on-surface-variant">{CHAT_ROUTING_HINT}</p>
      <Select
        label="主模型"
        fieldWidth="medium"
        value={primary ?? ''}
        placeholder="选择主模型"
        options={options}
        disabled={editor.disabled || !options.some((option) => !option.disabled)}
        onChange={(id) => editor.change(selectChatPrimary(route, id, config.models))}
      />
      {!config.models.some(readyModel) && (
        <AdminNote>暂无就绪模型，请先在供应商与模型中启用供应商和模型，并配置可用密钥。</AdminNote>
      )}
      {primary && (
        <div className="space-y-3">
          <SectionHeading level="group" as="h3" className="px-0" aside={`${fallbacks.length} 个`}>
            <span ref={fallbackHeading}>备选模型</span>
          </SectionHeading>
          <PresenceList items={fallbacks} getKey={(id) => id} fallbackFocus={() => fallbackHeading.current}>
            {(entries, ref) => (
              <ol ref={ref} aria-label="备选模型顺序" className="relative">
                {entries.map(({ item: id, key, leaving }, position) => {
                  const index = leaving ? position : fallbacks.indexOf(id);
                  const model = config.models.find((m) => m.id === id);
                  const label = names.get(id) ?? model?.name ?? '已删除的模型';
                  return (
                    <li
                      key={key}
                      data-presence-key={key}
                      inert={leaving}
                      className="m3-row flex flex-wrap items-center gap-x-3 gap-y-1 bg-surface-container px-3 py-2"
                    >
                      <span className="text-label-l tabular-nums text-primary-ink" aria-hidden="true">
                        {index + 1}
                      </span>
                      <div className="min-w-0 flex-1 basis-36 wrap-anywhere">
                        <p className="text-label-l">{label}</p>
                        {model && (
                          <p className="text-body-s text-on-surface-variant">
                            {model.provider_name} · {model.model}
                          </p>
                        )}
                        {model && !readyModel(model) && (
                          <p className="text-body-s text-error">{modelStatusBadge(model.status).label}</p>
                        )}
                      </div>
                      <div className="ml-auto flex items-center gap-2">
                        <IconButton
                          icon={<MdKeyboardArrowUp />}
                          aria-label={`上移 ${label}`}
                          disabled={editor.disabled || index <= 0}
                          onClick={() => editor.change(moveFallback(route, index, -1))}
                        />
                        <IconButton
                          icon={<MdKeyboardArrowDown />}
                          aria-label={`下移 ${label}`}
                          disabled={editor.disabled || index >= fallbacks.length - 1}
                          onClick={() => editor.change(moveFallback(route, index, 1))}
                        />
                        <IconButton
                          icon={<MdClose />}
                          aria-label={`移除 ${label}`}
                          disabled={editor.disabled}
                          onClick={() => updateFallbacks(fallbacks.filter((v) => v !== id))}
                        />
                      </div>
                    </li>
                  );
                })}
              </ol>
            )}
          </PresenceList>
          <Select
            label="添加备选模型"
            fieldWidth="medium"
            helper={candidates.length === 0 ? '没有其他就绪模型可添加。' : undefined}
            value=""
            options={candidates}
            disabled={editor.disabled || candidates.length === 0}
            onChange={(id) => updateFallbacks([...fallbacks, id])}
          />
        </div>
      )}
      {problem && <AdminNote tone="warning">{problem}</AdminNote>}
      {editor.feedback}
      <FormActions>
        {!paused && (
          <Button
            variant="text"
            className="mr-auto"
            disabled={editor.disabled}
            loading={editor.busy && pausing}
            onClick={() => save(selectChatPrimary(route, null, config.models))}
          >
            暂停路由
          </Button>
        )}
        {editor.resetButton}
        <Button
          type="submit"
          loading={editor.busy && !pausing}
          disabled={editor.disabled || !editor.dirty || !primary || !!problem}
        >
          保存对话路由
        </Button>
      </FormActions>
    </AdminForm>
  );
}

const FEATURE_BINDINGS = {
  autoTag: {
    title: '自动打标',
    label: '自动打标模型',
    description: '用户在发布页请求自动打标时，图片会发送给所选供应商。请选择支持图片输入的视觉模型，无需加入对话路由。',
    helper: '仅列出已就绪的模型，请确认模型支持图片输入。',
    promptHint: '图片和首帧要求由系统另附。输出格式固定为 JSON，tags 数组每项包含 name 和 confidence。',
    empty: '暂无就绪模型，请先启用支持图片输入的模型。',
    inactive: '已关闭',
    clear: '关闭自动打标',
    save: '保存自动打标设置',
    confirm: (name: string) => `确定要使用${name}为发布页的图片自动打标吗？请确认该模型支持图片输入。`,
    confirmClear: '确定要关闭自动打标吗？用户将无法在发布页请求模型生成标签。对话路由和智能搜索不受影响。',
    write: api.saveAssistantAutoTagConfig,
  },
  semanticSearch: {
    title: '智能搜索',
    label: '智能搜索模型',
    description: '启用智能解析后，搜索词可能会发送给所选供应商。未绑定模型或所选模型不可用时，仍可使用本机解析。',
    helper: '仅列出已就绪的模型，无需加入对话路由。可在「供应商与模型」中测速。',
    promptHint: '仅用于智能解析。请保留一个 {query} 代表搜索描述，让模型只返回图库查询表达式。',
    empty: '暂无就绪模型，请先在「供应商与模型」中启用供应商和模型，并配置可用密钥。',
    inactive: '未绑定',
    clear: '解绑模型',
    save: '保存智能搜索模型',
    confirm: (name: string) => `确定要将${name}设为智能搜索模型吗？搜索解析方式不变。`,
    confirmClear: '确定要解绑智能搜索模型吗？搜索解析方式不变，仍可使用本机解析。',
    write: api.saveAssistantSemanticSearchConfig,
  },
};

export function FeatureBindingSection({ token, config, feature }: Props & { feature: keyof typeof FEATURE_BINDINGS }) {
  const heading = useId();
  const { harness, models } = config;
  const binding = FEATURE_BINDINGS[feature];
  const savedId = harness[`${feature}ModelId`];
  const savedPrompt = harness[`${feature}Prompt`] ?? '';
  const defaultPrompt = harness[`${feature}DefaultPrompt`] ?? '';
  const hasPrompt = !!savedPrompt && !!defaultPrompt;
  const editor = useBindingDraft(token, config.revision, { id: savedId, prompt: savedPrompt });
  const { id, prompt } = editor.value;
  const { value, count, error } = bindingPrompt(prompt, feature === 'semanticSearch');
  const nextPrompt = value === defaultPrompt.trim() ? '' : value;
  const promptChanged = hasPrompt && (nextPrompt || defaultPrompt) !== savedPrompt;
  const modelChanged = id !== savedId;
  const selected = models.find((m) => m.id === id);
  const names = duplicateModelNames(models);
  const savedName = names.get(savedId ?? '') ?? harness[`${feature}ModelName`];
  const problem = modelBindingProblem(id, models, savedId);
  const canSave = (modelChanged || promptChanged) && !problem && !error && !editor.disabled;
  const status = harness[`${feature}Status`];
  const inactive = status === 'not_configured';
  const ready = harness[`${feature}Ready`] && status === 'ready';
  const hasChoices = models.some(readyModel);
  const save = () => {
    if (!canSave) return;
    const promptAction = nextPrompt ? `保存${binding.title}提示词` : `恢复${binding.title}默认提示词`;
    let message = `确定要${promptAction}吗？`;
    if (modelChanged) {
      message = selected
        ? binding.confirm(`${names.get(selected.id) ?? selected.name}（${selected.provider_name}）`)
        : binding.confirmClear;
      if (promptChanged) message += `同时${promptAction}。`;
    }
    editor.submit(
      modelChanged ? (id ? binding.save : binding.clear) : promptAction,
      message,
      () => binding.write(token, config.revision, id, models, promptChanged ? nextPrompt : undefined, savedId),
      (saved) => {
        assistantQuery.write(token, (current) => ({
          ...(current ?? config),
          revision: saved.revision,
          harness: saved,
        }));
        if (!modelChanged) return;
        if (feature === 'autoTag') autoTagStatus.invalidate({ token });
        else publishSemanticBinding(saved, models);
      },
    );
  };
  return (
    <AdminForm panel aria-labelledby={heading} onSubmit={save}>
      <SectionHeading
        as="h3"
        id={heading}
        aside={
          <Badge size="sm" tone={ready ? 'success' : inactive ? 'neutral' : 'warning'}>
            {ready ? '已就绪' : inactive ? binding.inactive : '未就绪'}
          </Badge>
        }
      >
        {binding.title}
      </SectionHeading>
      <p className="text-body-m text-on-surface-variant">{binding.description}</p>
      {!inactive && !ready && (
        <AdminNote tone="warning">
          当前{binding.label}
          {savedName ? ` ${savedName} ` : ''}不可用：
          {modelStatusBadge(status).label}。请修复配置、更换模型或{binding.clear}。
        </AdminNote>
      )}
      <Select
        label={binding.label}
        fieldWidth="medium"
        error={problem}
        helper={hasChoices ? binding.helper : binding.empty}
        value={id ?? ''}
        disabled={editor.disabled || (!id && !hasChoices)}
        options={[{ value: '', label: binding.clear }, ...modelOptions(models, id, names)]}
        onChange={(value) => editor.change({ id: value || null, prompt })}
      />
      {hasPrompt && (
        <Textarea
          label={`${binding.title}提示词`}
          className="font-mono"
          rows={9}
          value={prompt}
          readOnly={editor.disabled}
          spellCheck={false}
          helper={value ? binding.promptHint : '留空并保存后恢复默认提示词。'}
          count={count}
          error={error}
          onChange={(e) => editor.change({ id, prompt: e.target.value })}
        />
      )}
      {editor.feedback}
      <FormActions>
        {hasPrompt && (
          <Button
            variant="text"
            className="mr-auto"
            disabled={editor.disabled || prompt === defaultPrompt}
            onClick={() => editor.change({ id, prompt: defaultPrompt })}
          >
            恢复默认
          </Button>
        )}
        {editor.resetButton}
        <Button type="submit" loading={editor.busy} disabled={!canSave}>
          {binding.save}
        </Button>
      </FormActions>
    </AdminForm>
  );
}
