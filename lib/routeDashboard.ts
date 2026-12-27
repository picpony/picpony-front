import type { Schedule, Plan, RouteNode } from './routePlan';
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
};
export const outcomeLabel = (result: string) => (Object.hasOwn(labels, result) ? labels[result] : result);
export const rate = (n: number, d: number) => (d ? ((100 * n) / d).toFixed(1) + '%' : '—');
export function describe(rows: Count[]) {
  const sum = (fn: (c: Count) => boolean) => rows.reduce((a, r) => (fn(r) ? a + r.hits : a), 0);
  const attempts = sum(() => true),
    first = sum((r) => !r.prev),
    ok = sum((r) => r.outcome === 'ok'),
    won = sum((r) => !r.prev && r.outcome === 'ok'),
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
    rescuedRate: rate(rescued, first - won),
    amplification: first ? (attempts / first).toFixed(2) : '—',
    p50: percentile(0.5),
    p95: percentile(0.95),
    mean: attempts ? Math.round(rows.reduce((s, r) => s + r.total_ms, 0) / attempts) + ' ms' : '—',
  };
}
export function editNode(plan: Plan, id: string, patch: Partial<RouteNode>): Plan {
  return { ...plan, nodes: plan.nodes.map((n) => (n.id === id ? { ...n, ...patch } : n)) };
}
export function checkPlan(p: Plan) {
  if (p.mode === 'primary' && p.nodes.filter((n) => n.enabled && n.group === 0).length !== 1)
    return '主备模式需要且只能启用一条主线路';
  const seen = new Set<string>();
  const ok = (v: number, min: number, max: number) => Number.isInteger(v) && v >= min && v <= max;
  if (
    !ok(p.budget, 1000, 25000) ||
    !ok(p.recovery, 0, 1800) ||
    !ok(p.attempts, 1, 5) ||
    !ok(p.threshold, 20, 100) ||
    !ok(p.min_clients, 20, 10000)
  )
    return '请检查调度次数、预算、恢复时间和扩散阈值';
  if (p.mode === 'fixed' && p.nodes.find((n) => n.enabled)?.ops.length !== 3) return '固定首条线路需要支持全部三种接口';
  for (const n of p.nodes) {
    if (!n.name.trim() || !n.ops.length || !ok(n.timeout, 500, p.budget) || !ok(n.weight, 1, 100))
      return '请检查线路名称、支持的接口与超时预算';
    if (n.kind === 'relay' && ((n.rules.relay_busy ?? 3) < 3 || (n.rules.relay_timeout ?? 3) < 3))
      return '中转专用冷却时间至少为 3 秒';
    if (n.kind === 'custom') {
      try {
        const u = new URL(n.url);
        if (u.origin !== n.url || u.protocol !== 'https:' || !u.hostname.includes('.') || /^\d+\.\d+/.test(u.hostname))
          return '请填写不带路径或参数的 HTTPS 公共域名';
      } catch {
        return '请输入完整的 HTTPS 站点地址';
      }
    }
    const key = n.url || n.kind;
    if (seen.has(key)) return '线路地址不能重复';
    seen.add(key);
  }
  if (
    p.mode !== 'legacy' &&
    ['search', 'image', 'tags'].some((op) => !p.nodes.some((n) => n.enabled && n.ops.some((o) => o === op)))
  )
    return '请为每种接口至少启用一条线路';
  for (const r of [p.rules, ...p.groups, ...p.nodes.map((n) => n.rules)])
    if ((r['500'] ?? 1200) < 1200 || (r['501'] ?? 60) < 60) return '500 至少保护 1200 秒，501 至少保护 60 秒';
  if (
    [p.rules, ...p.groups, ...p.nodes.map((n) => n.rules)].some((r) => Object.values(r).some((v) => !ok(v, 1, 86400)))
  )
    return '冷却时间应为 1 至 86400 秒的整数';
  return '';
}
