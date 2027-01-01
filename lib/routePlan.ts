/** No network or storage here: production and the administrator simulator share the same selector. */
export const operations = ['search', 'image', 'tags'] as const;
export type Operation = (typeof operations)[number];
export const defaults = {
  '500': 1200,
  '501': 60,
  '502': 60,
  '503': 120,
  '504': 60,
  timeout: 30,
  network: 60,
  invalid: 300,
};
export type Fault = keyof typeof defaults;
export const relayDefaults = { relay_busy: 3, relay_timeout: 3 };
export type RelayFault = keyof typeof relayDefaults;
export type Rules = Partial<Record<Fault | RelayFault, number>>;
export type RouteNode = {
  id: string;
  name: string;
  kind: 'direct' | 'relay' | 'custom';
  url: string;
  group: number;
  enabled: boolean;
  disable_cooldown?: boolean;
  weight: number;
  ops: Operation[];
  key_pass?: boolean;
  trusted_origin?: string;
  key_target?: string;
  timeout: number;
  rules: Rules;
};
export const modes = {
  legacy: '沿用现有 API 策略',
  primary: '主线路优先 · 备用均衡',
  equal: '健康线路均衡',
  weighted: '加权均衡',
  ordered: '顺序接管',
  fixed: '固定首条线路',
};
export type Plan = {
  mode: keyof typeof modes;
  nodes: RouteNode[];
  attempts: number;
  budget: number;
  recovery: number;
  threshold: number;
  min_clients: number;
  groups: Rules[];
  rules: Rules;
  shadow: boolean;
};
export type Schedule = { revision: number; plan: Plan | null };
export function newNode(id: string, kind: RouteNode['kind'], name: string, group: number, url = ''): RouteNode {
  return {
    id,
    kind,
    name,
    url,
    group,
    enabled: true,
    weight: 1,
    ops: [...operations],
    timeout: kind === 'relay' ? 8000 : 5000,
    rules: {},
  };
}
export function initialPlan(): Plan {
  return {
    mode: 'legacy',
    attempts: 3,
    budget: 12000,
    recovery: 120,
    threshold: 40,
    min_clients: 20,
    groups: [{}, {}, {}],
    rules: {},
    shadow: false,
    nodes: [newNode('relay', 'relay', 'PicPony API', 0), newNode('direct', 'direct', '原站直连', 1)],
  };
}
export function seconds(p: Plan, n: RouteNode, k: Fault) {
  return Math.max(
    k === '500' ? 1200 : k === '501' ? 60 : 1,
    n.rules[k] ?? p.groups[n.group]?.[k] ?? p.rules[k] ?? defaults[k],
  );
}

/** The base line takes a complete HTTPS origin, never a path or preconfigured query. */
export function validThirdPartyOrigin(raw: unknown): string {
  if (typeof raw !== 'string' || !raw.startsWith('https://') || /[?#]/.test(raw)) return '';
  try {
    const url = new URL(raw);
    if (!url.username && !url.password && url.pathname === '/') return url.origin;
  } catch {
    // A malformed origin is unusable, not a base URL to repair.
  }
  return '';
}

/** Only anonymous reads may use a gallery line. Never downgrade a signed request to a public one. */
export function isAnonymousGalleryRead(init: RequestInit): boolean {
  return (
    !init.headers &&
    init.body == null &&
    init.credentials !== 'include' &&
    ['GET', 'HEAD'].includes((init.method ?? 'GET').toUpperCase())
  );
}

/** Share the public query allowlist across the scheduler, base lines and the server-side relay. */
export function publicGalleryUrl(raw: string): URL | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if ((u.protocol !== 'https:' && u.protocol !== 'http:') || u.username || u.password || u.hash) return null;
  for (const key of u.searchParams.keys()) {
    if (!['q', 'filter_id', 'page', 'per_page', 'sf', 'sd', 'fields'].includes(key)) return null;
  }
  return u;
}

export function routeOperation(raw: string, init: RequestInit): Operation | null {
  if (!isAnonymousGalleryRead(init)) return null;
  const u = publicGalleryUrl(raw);
  if (!u || u.origin !== 'https://trixiebooru.org') return null;
  for (const value of u.searchParams.values()) if (/\bmy\s*:/i.test(value)) return null;
  const path = u.pathname;
  if (path === '/api/v1/json/search/images') return 'search';
  if (path === '/api/v1/json/search/tags') return 'tags';
  return /^\/api\/v1\/json\/images\/\d+$/.test(path) ? 'image' : null;
}
export function validPayload(op: Operation, data: unknown) {
  if (!data || typeof data !== 'object') return false;
  const r = data as Record<string, unknown>;
  const image = (x: unknown) => !!x && typeof x === 'object' && 'id' in x && Number.isSafeInteger(x.id);
  if (op === 'image') return image(r.image);
  const list = op === 'tags' ? r.tags : r.images;
  return Array.isArray(list) && list.every((x) => (op === 'tags' ? x && typeof x.name === 'string' : image(x)));
}
export type Health = { until: number; lease: number; good: number; failed: number; last: number; since: number };
export type Pool = { health: Record<string, Health>; scores: Record<string, number> };
export const emptyPool = (): Pool => ({ health: {}, scores: {} });
function health(s: Pool, id: string): Health {
  if (!Object.hasOwn(s.health, id)) s.health[id] = { until: 0, lease: 0, good: 0, failed: 0, last: 0, since: 0 };
  return s.health[id];
}
export function choose(p: Plan, s: Pool, op: Operation, used: Set<string>, time: number, random = Math.random) {
  const active = p.nodes.filter((n) => n.enabled);
  const allowed = (p.mode === 'fixed' ? active.slice(0, 1) : active).filter((n) => {
    if (used.has(n.id) || !n.ops.includes(op)) return false;
    return [n.id, n.id + ':' + op].every((id) => {
      const h = health(s, id);
      return h.until <= time && h.lease <= time;
    });
  });
  if (!allowed.length) return null;
  const group = Math.min(...allowed.map((n) => n.group));
  let candidates = allowed.filter((n) => n.group === group);
  const primary = candidates[0];
  const recovered = Math.max(health(s, primary.id).since, health(s, primary.id + ':' + op).since);
  let share = 1;
  if (p.mode === 'primary' && group === 0 && recovered && p.recovery && time - recovered < p.recovery * 1000) {
    const backup = allowed.filter((n) => n.group === 1);
    if (backup.length) {
      share = [0.05, 0.25, 0.5, 0.75][Math.max(0, Math.floor((time - recovered) / (p.recovery * 250)))];
      candidates = [primary, ...backup];
    }
  }
  let chosen = primary;
  if (candidates.length > 1 && p.mode !== 'ordered') {
    const weights = candidates.map((n) =>
      share < 1
        ? n === primary
          ? share
          : (1 - share) / (candidates.length - 1)
        : p.mode === 'weighted'
          ? n.weight
          : 1,
    );
    const total = weights.reduce((a, b) => a + b, 0);
    const prefix = op + ':' + group + ':';
    let best = -Infinity;
    for (const [i, n] of candidates.entries()) {
      const key = prefix + n.id;
      // Debit exactly what the round adds. Capping a large weight here overfeeds the small nodes.
      const credit = (s.scores[key] ?? random() * 0.001) + weights[i];
      s.scores[key] = credit;
      if (credit > best) {
        best = credit;
        chosen = n;
      }
    }
    s.scores[prefix + chosen.id] -= total;
  }
  for (const id of [chosen.id, chosen.id + ':' + op]) {
    const h = health(s, id);
    if (h.until) h.lease = time + chosen.timeout + 1000;
  }
  return chosen;
}
export function settle(
  p: Plan,
  s: Pool,
  n: RouteNode,
  op: Operation,
  result: string,
  time: number,
  minimum = 0,
  started = time,
) {
  for (const id of [n.id, n.id + ':' + op]) {
    const h = health(s, id);
    // A concurrent request sent before cooldown is not the owner of a later half-open lease.
    if (started < h.until) continue;
    const trial = !!h.until;
    h.lease = 0;
    // Mandatory waits are enforced separately by the transport, including across revisions.
    if (n.disable_cooldown && result !== 'ok') continue;
    if (result === 'ok') {
      h.failed = 0;
      if (trial && ++h.good >= 2) {
        h.since = time;
        h.until = 0;
        h.good = 0;
      }
      continue;
    }
    if (n.kind === 'relay' && id === n.id && (result === 'relay_busy' || result === 'relay_timeout')) {
      // Queue pressure is a timed reservation, not an exponentially growing outage.
      h.until = time + 1000 * Math.max(minimum, n.rules[result] ?? relayDefaults[result]);
      h.good = 0;
      h.failed = 0;
      h.since = 0;
      continue;
    }
    if (
      (result === 'invalid') !== (id !== n.id) ||
      !Object.hasOwn(defaults, result) ||
      result === '500' ||
      result === '501'
    )
      continue;
    h.failed = time - h.last > 60000 ? 1 : h.failed + 1;
    h.last = time;
    h.good = 0;
    if (!trial && ['network', 'timeout'].includes(result) && h.failed < 2) continue;
    const base = seconds(p, n, result as Fault);
    h.until = time + 1000 * Math.min(Math.max(600, base), base * 2 ** Math.min(5, h.failed - 1));
    h.since = 0;
  }
}
export function simulate(p: Plan, op: Operation, disabled: string[], count = 1000) {
  const s = emptyPool(),
    hits: Record<string, number> = {};
  for (const id of disabled) health(s, id).until = Infinity;
  for (let i = 0; i < count; i++) {
    const n = choose(p, s, op, new Set(), 1, () => 0);
    if (!n) break;
    hits[n.id] = (hits[n.id] ?? 0) + 1;
  }
  return hits;
}
export function retryAt(now: number, value: string | null): number {
  const raw = value?.trim();
  if (!raw) return 0;
  // HTTP dates start with a weekday; Date.parse alone also accepts negative or fractional seconds as dates.
  if (!/^[0-9]+$/.test(raw)) return /^[a-z]{3,9}[ ,]/i.test(raw) ? Date.parse(raw) || 0 : 0;
  const time = now + Number(raw) * 1000;
  return Number.isSafeInteger(time) ? time : 0;
}
export function untilTime(now: number, status: number, configured = 0, retryAfter: string | null = null) {
  const floor = status === 500 ? 1200 : 60;
  return Math.max(now + Math.max(floor, configured) * 1000, retryAt(now, retryAfter)) + 5000;
}
