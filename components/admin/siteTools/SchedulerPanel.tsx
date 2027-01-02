'use client';

import { type ReactNode, useEffect, useId, useState } from 'react';
import LinkCheck from './LinkCheck';
import Collapse from '@/components/Collapse';
import { MdExpandMore } from '@/components/icons/common';
import { Input } from '@/components/Input';
import Button from '@/components/Button';
import Select from '@/components/Select';
import ToggleSwitch from '@/components/ToggleSwitch';
import SectionHeading from '@/components/SectionHeading';
import { useConfirm } from '@/components/ConfirmDialog';
import { showToast } from '@/components/Toast';
import { ApiError, apiErrorStatus } from '@/lib/api/errors';
import { catalogWrite, CatalogOutcomeUnknown } from '@/lib/api/adminCatalogTools';
import { saveScheduler } from '@/lib/api/adminSiteTools';
import { readToken } from '@/lib/hooks';
import { formatDateTime } from '@/lib/format';
import { randomId } from '@/lib/utils';
import { acceptSchedule } from '@/lib/scheduleState';
import {
  checkPlan,
  configureKeys,
  hasKeyRoutes,
  publicOrigin,
  trustedNode,
  keyLabel,
  keyTargets,
  describe,
  editNode,
  rate,
  outcomeLabel,
  type Dashboard,
} from '@/lib/routeDashboard';
import {
  defaults,
  relayDefaults,
  initialPlan,
  modes,
  newNode,
  operations,
  seconds,
  simulate,
  type Plan,
  type Rules,
  type Fault,
  type RouteNode,
  type Operation,
  type Schedule,
} from '@/lib/routePlan';
import { AdminForm, AdminNote, FormActions, FormGrid } from '../AdminForm';
import MutationResult from '../catalogTools/MutationResult';
import { useCatalogMutation } from '../catalogTools/useCatalogMutation';
import RefreshButton from '../RefreshButton';
import { useAdminQuery } from '../queries';
import { ReadState } from './common';
import { schedulerQueries } from './queries';

const ops = { search: '图片搜索', image: '图片详情', tags: '标签搜索' };
const groups = ['主力', '备用', '最终备用'];
const keys = Object.keys(defaults) as Fault[];
const names = { network: '网络连接', timeout: '超时', invalid: '响应格式' };
const label = (k: Fault) => (k === 'network' || k === 'timeout' || k === 'invalid' ? names[k] : 'HTTP ' + k);
const options = (list: string[]) => list.map((label, i) => ({ label, value: String(i) }));
const box = 'space-y-4 rounded-md bg-surface-container-low p-4 forced-boundary';
const row = 'flex flex-wrap items-center gap-2';
function OptionsPanel({ label, children }: { label: string; children: ReactNode }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  return (
    <div>
      <Button
        size="xs"
        variant="text"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
        trailingIcon={<MdExpandMore className={open ? 'rotate-180' : ''} />}
      >
        {label}
      </Button>
      <Collapse open={open} id={id}>
        <div className="space-y-4 pt-3">{children}</div>
      </Collapse>
    </div>
  );
}
function NumberField({
  title,
  value,
  set,
  min = 1,
  max = 86400,
}: {
  title: string;
  value: number;
  set: (v: number) => void;
  min?: number;
  max?: number;
}) {
  return (
    <Input
      type="number"
      min={min}
      max={max}
      label={title}
      value={value || value === 0 ? String(value) : ''}
      onChange={(e) => set(e.target.valueAsNumber)}
    />
  );
}
function RulesEditor({ values, update, base }: { values: Rules; update: (v: Rules) => void; base: Rules }) {
  return (
    <FormGrid from="xs">
      {keys.map((k) => (
        <Input
          key={k}
          label={label(k) + ' · 秒'}
          type="number"
          min={k === '500' ? 1200 : k === '501' ? 60 : 1}
          max={86400}
          value={values[k] ?? ''}
          helper={'留空继承 ' + base[k] + ' 秒'}
          onChange={(e) => {
            const copy = { ...values };
            if (e.target.value === '') delete copy[k];
            else copy[k] = Number(e.target.value);
            update(copy);
          }}
        />
      ))}
    </FormGrid>
  );
}
function Metrics({ data }: { data: Dashboard }) {
  const m = describe(data.counts);
  const title = (id: string) => data.plan?.nodes.find((n) => n.id === id)?.name ?? id;
  const alerts =
    data.plan && data.clients >= data.plan.min_clients && data.challenges * 100 >= data.clients * data.plan.threshold;
  return (
    <div className={box}>
      <SectionHeading as="h3">运行概览 · v{data.revision}</SectionHeading>
      <div className="grid grid-cols-2 gap-3 @2xl/pane:grid-cols-4">
        {[
          ['业务请求', m.first],
          ['网络尝试', m.attempts],
          ['首选成功率', m.firstHit],
          ['最终成功率', m.final],
          ['接管挽救', m.rescued],
          ['请求放大', m.amplification],
          ['接管成功率', m.rescuedRate],
          ['平均延迟', m.mean],
          ['P50 ≤', m.p50],
          ['P95 ≤', m.p95],
        ].map(([title, value]) => (
          <div key={title} className="rounded-md bg-surface p-3">
            <div className="text-label-m text-on-surface-variant">{title}</div>
            <div className="text-title-m tabular-nums">{value}</div>
          </div>
        ))}
      </div>
      <AdminNote>
        按当前配置版本的浏览器上报统计，不含未发出、取消及缓存命中。分位数为分桶上界。最近 60 秒 501 影响{' '}
        {data.challenges} / {data.clients} 个来源（按匿名网络地址去重）。{alerts ? '已达到配置的扩散比例。' : ''}
      </AdminNote>
      {data.protected.map((g) => (
        <div className="text-body-m text-error" key={String(g.scope) + g.reason}>
          {g.scope === 'shared' ? '共享出口保护' : '全局保护'} · {g.reason} · 至 {formatDateTime(g.until)}
        </div>
      ))}
      {[...new Set(data.counts.map((c) => c.node))].map((id) => {
        const counts = data.counts.filter((c) => c.node === id),
          s = describe(counts);
        const by = (key: 'prev' | 'outcome') =>
          [...new Set(counts.map((r) => r[key]).filter(Boolean))]
            .map(
              (v) =>
                (key === 'prev' ? title(v) : outcomeLabel(v)) +
                ' × ' +
                counts.filter((r) => r[key] === v).reduce((a, b) => a + b.hits, 0),
            )
            .join('、');
        return (
          <div key={id} className="space-y-1 text-body-s text-on-surface-variant wrap-anywhere">
            <div className="text-title-s text-on-surface">
              {title(id)} · {s.attempts} 次 · 有效成功率 {s.health} · 实际返回率 {rate(s.ok, s.attempts)}
            </div>
            <div>
              首选占比 {rate(s.first, m.first)} · 实际占比 {rate(s.attempts, m.attempts)} · 平均 {s.mean} · P95 ≤{' '}
              {s.p95}
            </div>
            <div>{by('outcome')}</div>
            {by('prev') && (
              <div>
                接管自 {by('prev')} · 成功 {s.rescued} 次
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
function RelayInfo({ health }: { health: Dashboard['relay_health'] }) {
  const state = !health
    ? '状态暂不可用'
    : health.blocked_for
      ? '原站冷却 ' + health.blocked_for + ' 秒'
      : health.waiting || health.active >= health.concurrency
        ? '繁忙'
        : '可用';
  return (
    <div className="space-y-2 rounded-md bg-surface p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-title-s">中转快照 · {state}</span>
        {health && (
          <span className="text-body-s tabular-nums">
            并发 {health.active}/{health.concurrency} · 排队 {health.waiting}
          </span>
        )}
      </div>
      <p className="text-body-s text-on-surface-variant">
        公开图库调度不携带 API Key。个人收藏、上传记录和过滤器由本站后端读取。点击「刷新统计」更新快照。
      </p>
      <LinkCheck relay busy={!!health?.blocked_for} />
      <div className="flex flex-wrap gap-4 text-label-l">
        <a
          target="_blank"
          rel="noopener noreferrer"
          className="prose-link focus-visible:outline-hidden focus-visible:ring-2 focus-ring"
          href="/admin?tab=relay"
        >
          中转服务管理
        </a>
        <a
          target="_blank"
          rel="noopener noreferrer"
          className="prose-link focus-visible:outline-hidden focus-visible:ring-2 focus-ring"
          href="/admin?tab=relay&view=errors"
        >
          查看错误日志
        </a>
      </div>
    </div>
  );
}

function invalidateDashboards(token: string) {
  for (const resource of Object.values(schedulerQueries)) resource.invalidate(token);
}

type Draft = { revision: number; plan: Plan };
type Snapshot = Schedule & Partial<Pick<Dashboard, 'history' | 'events' | 'key_origins' | 'can_trust_aliases'>>;

async function writePlan(token: string, { revision, plan }: Draft) {
  try {
    return await catalogWrite(async () => {
      const saved = await saveScheduler(token, revision, plan);
      if (!Number.isSafeInteger(saved.revision) || saved.revision <= revision || !saved.plan || checkPlan(saved.plan))
        throw new ApiError('invalid');
      return saved;
    });
  } catch (error) {
    // Compare against a new read after a conflict or a lost acknowledgement. Never repeat the PUT.
    if (readToken() === token && (apiErrorStatus(error) === 409 || error instanceof CatalogOutcomeUnknown))
      invalidateDashboards(token);
    throw error;
  }
}

function Editor({
  data,
  token,
  health,
  ready,
  onSaved,
}: {
  health: Dashboard['relay_health'];
  data: Snapshot;
  token: string;
  ready: boolean;
  onSaved: (saved: Schedule) => void;
}) {
  const [expanded, expand] = useState<string | null>(null);
  const prefix = useId();
  const [draft, setDraft] = useState<Draft | null>(null);
  const p = draft?.plan ?? data.plan ?? initialPlan();
  const [scope, scopeSet] = useState('all');
  const [op, opSet] = useState<Operation>('search');
  const [disabled, exclude] = useState<string[]>([]);
  const [drag, setDrag] = useState('');
  const { confirmThen, confirmDialog } = useConfirm();
  const mutation = useCatalogMutation(token);
  const locked = mutation.busy || mutation.uncertain;
  const stale = draft !== null && draft.revision !== data.revision;
  const change = (values: Partial<Plan>) => {
    if (locked || stale) return;
    mutation.report('');
    setDraft({ revision: data.revision, plan: { ...p, ...values } });
  };
  const load = (plan?: Plan) => {
    expand(null);
    scopeSet('all');
    exclude([]);
    setDrag('');
    mutation.report('');
    setDraft(plan ? { revision: data.revision, plan } : null);
  };
  function move(from: number, to: number) {
    if (from < 0 || to < 0 || to >= p.nodes.length) return;
    const nodes = [...p.nodes];
    nodes.splice(to, 0, ...nodes.splice(from, 1));
    change({ nodes });
  }
  const origins = data.key_origins ?? [];
  const customKeys = hasKeyRoutes(p);
  const invalid = checkPlan(p, data.key_origins);
  const scores: Record<string, number> = p.mode === 'legacy' || invalid ? {} : simulate(p, op, disabled);
  const group = Number(scope.slice(1));
  const active = p.nodes.find((n) => 'n' + n.id === scope);
  const inherited = { ...defaults, ...p.rules, ...(active ? p.groups[active.group] : {}) };
  function save() {
    if (locked || stale || !ready || invalid || (!draft && data.plan)) return;
    const snapshot = draft ?? { revision: data.revision, plan: p };
    const receivers = p.nodes
      .filter((n) => n.key_pass && n.enabled)
      .map((n) => keyLabel(n) + (n.trusted_origin ? ' → PicPony 自营中转' : ''));
    const aliases = p.nodes.filter(
      (n) =>
        n.trusted_origin && !data.plan?.nodes.some((old) => old.id === n.id && old.trusted_origin === n.trusted_origin),
    );
    const trustNotice = aliases.length
      ? '\n\n新增信任地址（仅作自营中转别名）：\n' + aliases.map((n) => n.url).join('\n')
      : '';
    const account =
      customKeys && !p.shadow && p.mode !== 'legacy'
        ? '个人读取将通过以下线路的自营中转访问 derpibooru.org，请确认接收线路：\n' + receivers.join('\n')
        : '个人读取仍通过默认自营中转访问 derpibooru.org。';
    confirmThen(
      '确认保存调度策略',
      `确定更新全站读取策略（v${snapshot.revision}）吗？${trustNotice}\n\n${account}\n\n公开图库不携带 API Key。`,
      () =>
        mutation.run(
          () => writePlan(token, snapshot),
          (saved) => {
            onSaved(saved);
            load();
            showToast('已保存调度策略', 'success');
          },
          (saved) => {
            acceptSchedule(saved);
            invalidateDashboards(token);
          },
        ),
      { tone: 'filled' },
    );
  }
  return (
    <div className="space-y-4">
      <AdminForm aria-label="公开图库调度" onSubmit={save}>
        <fieldset className="min-w-0 space-y-4" disabled={locked || stale}>
          <div className={box}>
            <SectionHeading as="h3">公开图库调度</SectionHeading>
            <Select
              label="调度模式"
              value={p.mode}
              options={Object.entries(modes).map(([value, label]) => ({ label, value }))}
              onChange={(v) => change({ mode: v as Plan['mode'] })}
            />
            <AdminNote>
              {p.mode === 'legacy'
                ? '沿用基础线路，线路池暂不生效。'
                : p.mode === 'fixed'
                  ? '只用列表中首个启用的节点。'
                  : '依次使用主力、备用、最终备用组。'}{' '}
              仅调度匿名图片搜索、图片详情和标签读取。
            </AdminNote>
            <ToggleSwitch
              label="影子模式：仅计算，不改变请求目的地"
              checked={p.shadow}
              onChange={(shadow) => change({ shadow })}
            />
            <OptionsPanel label="调度参数与恢复">
              <FormGrid from="xs">
                <NumberField
                  title="最大尝试数（1–5）"
                  value={p.attempts}
                  max={5}
                  set={(attempts) => change({ attempts })}
                />
                <NumberField
                  title="总预算（毫秒）"
                  value={p.budget}
                  min={1000}
                  max={25000}
                  set={(budget) => change({ budget })}
                />
                <NumberField
                  title="渐进恢复（秒）"
                  value={p.recovery}
                  min={0}
                  max={1800}
                  set={(recovery) => change({ recovery })}
                />
                <NumberField
                  title="501 最少来源数"
                  value={p.min_clients}
                  min={20}
                  max={10000}
                  set={(min_clients) => change({ min_clients })}
                />
                <NumberField
                  title="501 扩散比例（%）"
                  value={p.threshold}
                  min={20}
                  max={100}
                  set={(threshold) => change({ threshold })}
                />
              </FormGrid>
            </OptionsPanel>
          </div>
          <div className="flex items-center justify-between gap-2">
            <SectionHeading as="h3">
              线路池 · {p.nodes.filter((n) => n.enabled).length}/{p.nodes.length} 启用
            </SectionHeading>
            <Button
              size="xs"
              disabled={p.nodes.filter((n) => n.kind === 'custom').length >= 10}
              onClick={() => {
                const node = newNode(randomId(), 'custom', '备用线路', 1);
                if (customKeys) node.key_pass = false;
                change({ nodes: [...p.nodes, node] });
                expand(node.id);
              }}
            >
              添加线路
            </Button>
          </div>
          {data.key_origins && (
            <div className="space-y-2 rounded-lg bg-surface-container-low p-4">
              <ToggleSwitch
                layout="row"
                label="按线路分配 API Key 请求"
                checked={customKeys}
                onChange={(enabled) => change({ nodes: configureKeys(p, enabled, origins) })}
              />
              <AdminNote>
                {!customKeys
                  ? '个人收藏、上传记录和过滤器使用默认自营中转。开启后可在线路详情中指定接收线路。'
                  : p.mode === 'legacy' || p.shadow
                    ? '当前模式仍使用默认自营中转。切换到正式调度后，以下规则才会生效。'
                    : '个人读取按调度分组选线，仅经可信自营中转发送一次。公开图库不带 Key，发布和身份核验不受影响。'}
              </AdminNote>
            </div>
          )}
          <div className="divide-y divide-outline-variant rounded-lg bg-surface-container-low px-3">
            {p.nodes.map((n, i) => {
              const open = expanded === n.id;
              const id = prefix + '-route-' + n.id;
              const name = n.name.trim() || '未命名线路';
              const kind = n.kind === 'custom' ? n.url || '待填写地址' : n.kind === 'direct' ? '原站直连' : '自营中转';
              const patch = (v: Partial<RouteNode>) => change(editNode(p, n.id, v));
              const trusted = trustedNode(n, origins);
              const aliasControl = n.kind === 'custom' && data.can_trust_aliases;
              const targets = keyTargets(p, n, origins);
              const target = targets.find((t) => t.id === n.key_target);
              return (
                <div
                  className="py-1"
                  key={n.id}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => {
                    e.preventDefault();
                    move(
                      p.nodes.findIndex((x) => x.id === drag),
                      i,
                    );
                    setDrag('');
                  }}
                >
                  <div className="flex items-center gap-2">
                    <span
                      aria-hidden="true"
                      draggable={!locked && !stale}
                      onDragStart={(e) => {
                        setDrag(n.id);
                        e.dataTransfer.setData('text/plain', n.id);
                      }}
                      onDragEnd={() => setDrag('')}
                      className="cursor-grab text-title-m text-on-surface-variant"
                    >
                      ⠿
                    </span>
                    <button
                      type="button"
                      data-ripple
                      aria-expanded={open}
                      aria-controls={id}
                      aria-label={name + ' · 线路详情'}
                      className="state-layer focus-visible:outline-hidden relative flex min-w-0 flex-1 items-center gap-2 overflow-hidden rounded-md px-2 py-3 text-left focus-visible:ring-2 focus-ring"
                      onClick={() => expand(open ? null : n.id)}
                    >
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-2">
                          <span className="truncate text-title-s">{name}</span>
                          {n.disable_cooldown && <span className="shrink-0 text-label-s text-primary">无故障冷却</span>}
                          <span className="shrink-0 rounded-sm bg-surface-container-high px-2 py-0.5 text-label-s">
                            {groups[n.group]}
                          </span>
                        </span>
                        <span className="mt-1 block truncate text-body-s text-on-surface-variant">
                          {kind} · {aliasControl && trusted && '已信任 · '}
                          {n.enabled
                            ? (p.mode === 'weighted' ? '权重 ' + n.weight + ' · ' : '') + n.timeout / 1000 + ' 秒'
                            : '已停用'}
                          {customKeys &&
                            n.enabled &&
                            (n.key_pass ? ' · Key 透传' : target ? ' · Key → ' + target.name : ' · 待指定接收线路')}
                        </span>
                      </span>
                      <MdExpandMore
                        className={`shrink-0 text-on-surface-variant transition-[rotate] spring-fast-spatial ${open ? 'rotate-180' : ''}`}
                      />
                    </button>
                    <ToggleSwitch
                      checked={n.enabled}
                      aria-label={'启用线路 ' + name}
                      onChange={(enabled) => patch({ enabled })}
                    />
                  </div>
                  <Collapse open={open} id={id}>
                    <div className="space-y-4 px-1 pt-2 pb-4">
                      {n.kind === 'relay' && <RelayInfo health={health} />}
                      <div className={row}>
                        <Button variant="text" size="xs" disabled={!i} onClick={() => move(i, i - 1)}>
                          上移
                        </Button>
                        <Button
                          variant="text"
                          size="xs"
                          disabled={i === p.nodes.length - 1}
                          onClick={() => move(i, i + 1)}
                        >
                          下移
                        </Button>
                        {n.kind === 'custom' && (
                          <Button
                            variant="text"
                            size="xs"
                            onClick={() => {
                              scopeSet('all');
                              expand(null);
                              exclude(disabled.filter((id) => id !== n.id));
                              change({ nodes: p.nodes.filter((x) => x.id !== n.id) });
                            }}
                          >
                            移除
                          </Button>
                        )}
                      </div>
                      <FormGrid>
                        <Input
                          label="线路名称"
                          value={n.name}
                          maxLength={40}
                          onChange={(e) => patch({ name: e.target.value })}
                        />
                        <Select
                          label="分组"
                          options={options(groups)}
                          value={String(n.group)}
                          onChange={(v) => patch({ group: Number(v) })}
                        />
                        {n.kind === 'custom' && (
                          <div className="min-w-0 space-y-2">
                            <Input
                              type="url"
                              label="HTTPS 站点根地址"
                              value={n.url}
                              placeholder="https://gallery.example.org"
                              onChange={(e) => patch({ url: e.target.value.trim() })}
                              onBlur={(e) => {
                                const url = e.target.value.replace(/\/$/, '');
                                if (url !== n.url) patch({ url });
                              }}
                            />
                            <LinkCheck input={n.url.replace(/\/$/, '')} busy={locked} />
                          </div>
                        )}
                        <NumberField
                          title="权重（1–100）"
                          value={n.weight}
                          max={100}
                          set={(weight) => patch({ weight })}
                        />
                        <NumberField
                          title="超时（毫秒）"
                          value={n.timeout}
                          min={500}
                          max={p.budget}
                          set={(timeout) => patch({ timeout })}
                        />
                      </FormGrid>
                      <div className={row}>
                        {operations.map((o) => (
                          <ToggleSwitch
                            key={o}
                            label={ops[o]}
                            checked={n.ops.includes(o)}
                            onChange={(v) => patch({ ops: v ? [...n.ops, o] : n.ops.filter((x) => x !== o) })}
                          />
                        ))}
                      </div>
                      {aliasControl && (
                        <div className="min-w-0 space-y-2 rounded-md bg-surface-container p-3">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                              <span className="text-title-s">可信地址</span>
                              <span
                                className={
                                  trusted
                                    ? 'rounded-sm bg-secondary-container px-2 py-1 text-label-m text-on-secondary-container'
                                    : 'text-label-m text-on-surface-variant'
                                }
                              >
                                {trusted ? '已信任' : '未信任'}
                              </span>
                            </div>
                            <Button
                              variant="text"
                              size="xs"
                              disabled={!trusted && !publicOrigin(n.url)}
                              onClick={() => patch({ trusted_origin: trusted ? '' : n.url })}
                            >
                              {trusted ? '撤销信任' : '信任此地址'}
                            </Button>
                          </div>
                          <AdminNote>
                            {!publicOrigin(n.url)
                              ? '请填写 HTTPS 根地址，可包含端口。'
                              : trusted
                                ? n.trusted_origin
                                  ? '个人读取使用 PicPony 自营中转。此地址只用于公开请求，不接收个人 Key。'
                                  : '此地址已绑定专用自营中转。撤销信任将同时关闭透传。'
                                : '信任后可将此地址作为自营中转别名。修改地址会撤销信任，跳转目标不会继承信任。'}
                          </AdminNote>
                        </div>
                      )}
                      {customKeys && (
                        <div className="min-w-0 space-y-3 rounded-md bg-surface-container p-3">
                          <ToggleSwitch
                            label="API Key 透传"
                            layout="row"
                            checked={!!n.key_pass}
                            disabled={!trusted && !n.key_pass}
                            onChange={(enabled) => patch({ key_pass: enabled })}
                          />
                          {!n.key_pass && (
                            <Select
                              label="有 API Key 时改走"
                              value={target?.id ?? ''}
                              placeholder={targets.length ? '选择接收线路' : '暂无可用接收线路'}
                              options={[
                                ...(!n.enabled ? [{ label: '暂不指定', value: '' }] : []),
                                ...targets.map((t) => ({
                                  label: t.kind === 'custom' ? t.name + ' · ' + t.url : t.name,
                                  value: t.id,
                                })),
                              ]}
                              disabled={!targets.length && n.enabled}
                              onChange={(v) => patch({ key_target: v || undefined })}
                            />
                          )}
                          <AdminNote>
                            {!trusted
                              ? aliasControl
                                ? '请先信任此地址，或选择其他接收线路。'
                                : '服务器尚未为此线路配置可信中转。个人 Key 不会发往公开地址。'
                              : n.key_pass
                                ? '由本站后端通过此线路的可信中转读取个人数据。'
                                : target
                                  ? '仅个人读取改走「' + target.name + '」，普通请求仍走本线路。'
                                  : '接收线路必须已启用并开启透传，不支持连续转交。'}
                          </AdminNote>
                        </div>
                      )}
                      <ToggleSwitch
                        layout="row"
                        label="禁用冷却规则"
                        checked={n.disable_cooldown ?? false}
                        onChange={(disable_cooldown) => patch({ disable_cooldown })}
                      />
                      {n.disable_cooldown ? (
                        <AdminNote>
                          普通故障不再让本线路暂停，仍统计失败并按策略接管。原站保护、限流和服务端指定的等待时间仍有效。
                        </AdminNote>
                      ) : n.kind === 'relay' ? (
                        <>
                          <h4 className="text-title-s">中转专用冷却</h4>
                          <FormGrid>
                            {(['relay_busy', 'relay_timeout'] as const).map((k) => (
                              <NumberField
                                key={k}
                                title={outcomeLabel(k) + '（秒）'}
                                value={n.rules[k] ?? relayDefaults[k]}
                                min={3}
                                set={(value) => patch({ rules: { ...n.rules, [k]: value } })}
                              />
                            ))}
                          </FormGrid>
                          <AdminNote>
                            仅中转繁忙、超时等线路故障允许接管。服务端要求等待更久时，以服务端为准。用户频控和原站保护不换线。
                          </AdminNote>
                        </>
                      ) : (
                        <AdminNote>
                          公开线路不传递 API Key。{keys.map((k) => label(k) + ' ' + seconds(p, n, k) + 's').join(' · ')}
                        </AdminNote>
                      )}
                    </div>
                  </Collapse>
                </div>
              );
            })}
          </div>
          <div className={box}>
            <SectionHeading as="h3">错误与保护</SectionHeading>
            <AdminNote>
              单线路优先于组和全局。500、501 共用上游保护，分别至少暂停 20 分钟和 1 分钟，另加 5
              秒。仅真实新限制重置计时，禁止换线。
            </AdminNote>
            <Select
              label="编辑规则"
              value={scope}
              options={[
                { value: 'all', label: '全局默认' },
                ...groups.map((v, i) => ({ label: '组 · ' + v, value: 'g' + i })),
                ...p.nodes.map((n) => ({ label: '线路 · ' + n.name, value: 'n' + n.id })),
              ]}
              onChange={scopeSet}
            />
            <OptionsPanel label="冷却时间设置">
              {active?.disable_cooldown && (
                <AdminNote>此线路已禁用普通故障冷却，重新启用后恢复以下故障规则。</AdminNote>
              )}
              <RulesEditor
                base={scope === 'all' ? defaults : inherited}
                values={active?.rules ?? p.groups[group] ?? p.rules}
                update={(rules) => {
                  if (active) change(editNode(p, active.id, { rules }));
                  else if (scope.startsWith('g')) change({ groups: p.groups.map((r, i) => (i === group ? rules : r)) });
                  else change({ rules });
                }}
              />
            </OptionsPanel>
          </div>
          <div className={box}>
            <SectionHeading as="h3">分配模拟 · 1,000 次</SectionHeading>
            <AdminNote>勾选模拟节点不可用。只计算首选比例，不发送请求，也不影响真实线路。</AdminNote>
            <Select
              label="接口"
              options={operations.map((value) => ({ value, label: ops[value] }))}
              value={op}
              onChange={(v) => opSet(v as Operation)}
            />
            {p.mode === 'legacy' ? (
              <AdminNote>沿用基础线路，不启用线路池。</AdminNote>
            ) : (
              p.nodes.map((n) => (
                <div key={n.id} className="flex items-center justify-between gap-3">
                  <ToggleSwitch
                    label={n.name}
                    checked={disabled.includes(n.id)}
                    onChange={(v) => exclude(v ? [...disabled, n.id] : disabled.filter((id) => id !== n.id))}
                  />
                  <span className="text-label-l tabular-nums">{rate(scores[n.id] ?? 0, 1000)}</span>
                </div>
              ))
            )}
            {p.mode !== 'legacy' && !invalid && !Object.keys(scores).length && (
              <AdminNote>没有合格节点，请调整模拟条件</AdminNote>
            )}
          </div>
        </fieldset>
        {invalid && (
          <p role="alert" className="text-body-m text-error">
            {invalid}
          </p>
        )}
        {stale && (
          <AdminNote tone="warning">
            调度策略已更新至 v{data.revision}，草稿仍基于 v{draft.revision}。请载入最新配置后再修改。
          </AdminNote>
        )}
        <MutationResult mutation={mutation} />
        <FormActions>
          {draft && (
            <Button variant="text" disabled={locked} onClick={() => load()}>
              {stale ? '载入最新配置' : '放弃修改'}
            </Button>
          )}
          <Button
            type="submit"
            loading={mutation.busy}
            disabled={!ready || stale || mutation.uncertain || !!invalid || (!draft && !!data.plan)}
          >
            保存调度策略
          </Button>
        </FormActions>
      </AdminForm>
      <SectionHeading as="h3">配置历史与事件</SectionHeading>
      <AdminNote>恢复版本只会载入草稿，保存后生成新版本，不清除访问保护。</AdminNote>
      {data.history?.map((h) => (
        <div className={row} key={h.revision}>
          <span className="text-body-s">
            v{h.revision} · {modes[h.plan.mode]} · {h.plan.nodes.length} 条 · {formatDateTime(h.created)}
          </span>
          <Button
            variant="text"
            size="xs"
            disabled={locked || stale || !ready}
            onClick={() => {
              if (!draft) return load(h.plan);
              confirmThen('确认替换草稿', `确定要用 v${h.revision} 替换当前未保存的草稿吗？`, () => load(h.plan));
            }}
          >
            载入此版本
          </Button>
        </div>
      ))}
      {data.events?.map((e, i) => (
        <p key={i} className="text-body-s text-on-surface-variant wrap-anywhere">
          {formatDateTime(e.created)} · {e.kind === 'config' ? '配置修改' : '原站保护'} · {e.info}
        </p>
      ))}
      {confirmDialog}
    </div>
  );
}

export default function SchedulerPanel({ token }: { token: string }) {
  const [windowId, select] = useState('60');
  const q = useAdminQuery(schedulerQueries[windowId], token);
  // Every window returns the same policy. Keep the editor mounted through a window change,
  // but never adopt an older policy or mix another revision’s counts into its dashboard.
  const [snapshot, setSnapshot] = useState<Snapshot | undefined>(q.data);
  const current = q.data && (!snapshot || q.data.revision >= snapshot.revision) ? q.data : undefined;
  if (current && current !== snapshot) setSnapshot(current);
  useEffect(() => {
    if (current) acceptSchedule(current);
  }, [current]);
  const changeWindow = (id: string) => {
    const resource = schedulerQueries[id];
    const cached = resource.peek(token).data;
    if (snapshot && cached && cached.revision < snapshot.revision) resource.invalidate(token);
    select(id);
  };
  return (
    <div className="space-y-4">
      <div className={row}>
        <SectionHeading as="h3">线路调度中心</SectionHeading>
        <Select
          aria-label="统计窗口"
          size="sm"
          shape="pill"
          options={['5 分钟', '1 小时', '24 小时', '7 天', '30 天'].map((label, i) => ({
            label,
            value: String([5, 60, 1440, 10080, 43200][i]),
          }))}
          value={windowId}
          onChange={changeWindow}
        />
        <RefreshButton label="刷新统计" loading={q.loading || q.refreshing} onClick={q.refresh} />
      </div>
      <ReadState
        loading={q.loading}
        error={q.error}
        title="线路调度加载失败"
        retry={q.retryable ? q.refresh : undefined}
      >
        {current && <Metrics data={current} />}
        {q.data && !current && !q.refreshing && !q.error && (
          <AdminNote tone="warning">统计版本已过期，请刷新统计。</AdminNote>
        )}
      </ReadState>
      {snapshot && (
        <Editor
          health={current?.relay_health}
          data={snapshot}
          token={token}
          ready={!!current && !q.refreshing && !q.error}
          onSaved={(saved) => setSnapshot((prev) => (prev && prev.revision > saved.revision ? prev : saved))}
        />
      )}
    </div>
  );
}
