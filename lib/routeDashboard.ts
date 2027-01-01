import {
  defaults,
  modes,
  operations,
  relayDefaults,
  type Schedule,
  type Plan,
  type RouteNode,
  type Rules,
} from './routePlan';
export type Count = {
  node: string;
  operation: string;
  outcome: string;
  prev: string;
  final: boolean;
  hits: number;
  elapsed: number;
  total_ms: number;
};
export type Dashboard = Schedule & {
  key_origins?: string[];
  can_trust_aliases?: boolean;
  counts: Count[];
  history: { plan: Plan; revision: number; actor: number; created: string }[];
  clients: number;
  challenges: number;
  protected: { scope?: 'global' | 'shared'; reason: number; until: number }[];
  relay_health?: { active: number; waiting: number; concurrency: number; blocked_for: number } | null;
  events: { created: string; kind: string; info: string }[];
};
const labels: Record<string, string> = {
  ok: '成功',
  refused: '拒绝',
  unknown: '未分类',
  invalid: '格式异常',
  network: '连接失败',
  timeout: '请求超时',
  relay_busy: '中转繁忙',
  relay_timeout: '中转上游超时',
  relay_client: '用户验证或频控',
  relay_limit: '中转限流',
  relay_500: '原站 500',
  relay_501: '原站 501',
  relay_wait: '原站冷却中',
  relay_pause: '验证恢复中',
  relay_unknown: '中转暂停（未分类）',
  service_pause: '服务暂停',
};
export const outcomeLabel = (result: string) => (Object.hasOwn(labels, result) ? labels[result] : result);
export const rate = (n: number, d: number) => (d ? ((100 * n) / d).toFixed(1) + '%' : '—');
export function describe(rows: Count[]) {
  const sum = (fn: (c: Count) => boolean) => rows.reduce((a, r) => (fn(r) ? a + r.hits : a), 0);
  const attempts = sum(() => true),
    first = sum((r) => !r.prev),
    ok = sum((r) => r.outcome === 'ok'),
    won = sum((r) => !r.prev && r.outcome === 'ok'),
    // Only operations that reached another node count; every such chain has one last attempt.
    transfers = sum((r) => !!r.prev && r.final),
    rescued = ok - won;
  function percentile(ratio: number) {
    let weight = 0;
    for (const row of [...rows].sort((a, b) => a.elapsed - b.elapsed)) {
      weight += row.hits;
      if (weight >= attempts * ratio) return row.elapsed + ' ms';
    }
    return '—';
  }
  const faults = sum((r) =>
    ['502', '503', '504', 'network', 'timeout', 'invalid', 'relay_busy', 'relay_timeout'].includes(r.outcome),
  );
  return {
    attempts,
    first,
    ok,
    won,
    rescued,
    health: rate(ok, ok + faults),
    final: rate(ok, first),
    firstHit: rate(won, first),
    rescuedRate: rate(rescued, transfers),
    amplification: first ? (attempts / first).toFixed(2) : '—',
    p50: percentile(0.5),
    p95: percentile(0.95),
    mean: attempts ? Math.round(rows.reduce((s, r) => s + r.total_ms, 0) / attempts) + ' ms' : '—',
  };
}
export function editNode(plan: Plan, id: string, patch: Partial<RouteNode>): Plan {
  const nodes = plan.nodes.map((n) => {
    if (n.id !== id) return n;
    const next = { ...n, ...patch };
    if (next.url !== n.url && n.trusted_origin !== undefined) next.trusted_origin = '';
    if ((next.url !== n.url || next.trusted_origin === '') && n.key_pass) next.key_pass = false;
    if (next.key_pass) delete next.key_target;
    return next;
  });
  return { ...plan, nodes };
}

/** Match the scheduler’s public DNS roots, not the base line’s more permissive URL list. */
export function publicOrigin(value: string) {
  try {
    const { protocol, origin, hostname } = new URL(value);
    return (
      protocol === 'https:' &&
      origin === value &&
      value.length <= 260 &&
      hostname.includes('.') &&
      !/^\d+\.\d+\.\d+\.\d+$/.test(hostname) &&
      !/\.(local|internal|localhost|lan|home\.arpa)$/.test(hostname) &&
      hostname.split('.').every((part) => /^[a-z0-9-]{1,63}$/.test(part))
    );
  } catch {
    return false;
  }
}

export const keyOrigin = (n: RouteNode) => (n.kind === 'custom' ? n.url : n.kind);
export function trustedNode(n: RouteNode, origins: string[]) {
  if (n.trusted_origin === undefined) return origins.includes(keyOrigin(n));
  return n.kind === 'custom' && !!n.url && n.trusted_origin === n.url && origins.includes('relay');
}
export const keyLabel = (n: RouteNode) =>
  n.kind === 'custom' ? n.url : n.kind === 'relay' ? 'PicPony 自营中转' : 'Derpibooru 直连中转';
export const hasKeyRoutes = (p: Plan) => p.nodes.some((n) => n.key_pass !== undefined || n.key_target !== undefined);

export function configureKeys(p: Plan, enabled: boolean, origins: string[]): RouteNode[] {
  const relay = p.nodes.find((n) => n.kind === 'relay' && n.enabled && origins.includes(keyOrigin(n)));
  return p.nodes.map((node) => {
    const next = { ...node };
    delete next.key_target;
    delete next.key_pass;
    if (enabled) {
      next.key_pass = node === relay;
      if (node !== relay && node.enabled && relay) next.key_target = relay.id;
    }
    return next;
  });
}

export function keyTargets(p: Plan, source: RouteNode, origins?: string[]) {
  return p.nodes.filter((n) => n.id !== source.id && n.enabled && n.key_pass && (!origins || trustedNode(n, origins)));
}

export function checkPlan(p: Plan, origins?: string[]) {
  if (
    !Object.hasOwn(modes, p.mode) ||
    typeof p.shadow !== 'boolean' ||
    p.groups.length !== 3 ||
    p.nodes.length > 12 ||
    p.nodes.filter((n) => n.kind === 'custom').length > 10
  )
    return '请检查调度模式、分组和线路数量';
  if (p.mode === 'primary' && p.nodes.filter((n) => n.enabled && n.group === 0).length !== 1)
    return '主备模式需要且只能启用一条主线路';
  const seen = new Set<string>();
  const ids = new Set<string>();
  const ok = (v: number, min: number, max: number) => Number.isInteger(v) && v >= min && v <= max;
  const ruleError = (rules: Rules, relay = false) => {
    for (const [key, value] of Object.entries(rules)) {
      if (!ok(value, 1, 86400)) return '冷却时间应为 1 至 86400 秒的整数';
      if (Object.hasOwn(relayDefaults, key)) {
        if (!relay) return '中转专用规则只能用于内置中转线路';
        if (value < 3) return '中转专用冷却时间至少为 3 秒';
      } else if (!Object.hasOwn(defaults, key)) return '冷却规则无效';
      if ((key === '500' || key === '501') && value < defaults[key]) return '500 至少保护 1200 秒，501 至少保护 60 秒';
    }
    return '';
  };
  if (
    !ok(p.budget, 1000, 25000) ||
    !ok(p.recovery, 0, 1800) ||
    !ok(p.attempts, 1, 5) ||
    !ok(p.threshold, 20, 100) ||
    !ok(p.min_clients, 20, 10000)
  )
    return '请检查调度次数、预算、恢复时间和扩散阈值';
  if (p.mode === 'fixed' && p.nodes.find((n) => n.enabled)?.ops.length !== operations.length)
    return '固定首条线路需要支持全部三种接口';
  for (const rules of [p.rules, ...p.groups]) {
    const error = ruleError(rules);
    if (error) return error;
  }
  for (const n of p.nodes) {
    if (
      !/^[a-zA-Z0-9_-]{1,40}$/.test(n.id) ||
      ['legacy', 'constructor', 'prototype', '__proto__'].includes(n.id) ||
      ids.has(n.id)
    )
      return '线路标识无效或重复';
    ids.add(n.id);
    if (n.disable_cooldown !== undefined && typeof n.disable_cooldown !== 'boolean') return n.name + '：冷却开关无效';
    if (
      !n.name.trim() ||
      Array.from(n.name).length > 40 ||
      !ok(n.group, 0, 2) ||
      !ok(n.timeout, 500, p.budget) ||
      !ok(n.weight, 1, 100)
    )
      return '请检查线路名称、分组、权重与超时预算';
    if (!n.ops.length || new Set(n.ops).size !== n.ops.length || !n.ops.every((op) => operations.includes(op)))
      return '请为每条线路选择支持的接口，不能重复';
    const error = ruleError(n.rules, n.kind === 'relay');
    if (error) return error;
    if (n.kind !== 'custom' && (n.url !== '' || (n.kind !== 'direct' && n.kind !== 'relay')))
      return '内置线路不能指定地址';
    if (n.kind === 'custom' && !publicOrigin(n.url)) return '请填写不带账号、路径或参数的 HTTPS 公共域名';
    if (
      n.trusted_origin !== undefined &&
      (n.kind !== 'custom' || (n.trusted_origin !== '' && n.trusted_origin !== n.url))
    )
      return n.name + '：地址已更改，请重新确认信任';
    if (n.trusted_origin && origins && !trustedNode(n, origins)) return n.name + '：默认自营中转不可用';
    const key = n.url || n.kind;
    if (seen.has(key)) return '线路地址不能重复';
    seen.add(key);
  }
  if (hasKeyRoutes(p)) {
    if (!p.nodes.some((n) => n.enabled)) return '请至少启用一条可透传线路';
    for (const n of p.nodes) {
      if (typeof n.key_pass !== 'boolean' || (n.key_pass && n.key_target !== undefined))
        return n.name + '：请检查 API Key 透传设置';
      if (n.key_pass && (n.trusted_origin === '' || (origins && !trustedNode(n, origins))))
        return n.name + '：请先绑定可信中转或关闭透传';
      if (
        !n.key_pass &&
        (n.enabled || n.key_target !== undefined) &&
        !keyTargets(p, n).some((t) => t.id === n.key_target)
      )
        return n.name + '：请选择已启用且允许透传的接收线路';
    }
  }
  if (p.mode !== 'legacy' && operations.some((op) => !p.nodes.some((n) => n.enabled && n.ops.includes(op))))
    return '请为每种接口至少启用一条线路';
  return '';
}
