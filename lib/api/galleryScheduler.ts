import { LS_KEYS } from '@/lib/constants';
import { ApiError, toApiError } from './errors';
import { deadlineSignal } from './http';
import {
  choose,
  relayDefaults,
  settle,
  emptyPool,
  routeOperation,
  seconds,
  validPayload,
  untilTime,
  type Pool,
  type Schedule,
  type Operation,
  type RouteNode,
} from '@/lib/routePlan';

type Attempt = { node: string; result: string; ms: number; retry_seconds?: number };
type Report = { id: string; op: Operation; attempts: Attempt[] };
type Block = { until: number; reason: number };
import { schedule, acceptSchedule, subscribeGallery, notify } from '@/lib/scheduleState';
export { subscribeGallery, acceptSchedule };
export const gallerySchedule = () => schedule;
let lastChoice = '';
export const lastGalleryChoice = () => lastChoice;
let fresh = 0;
let reading: Promise<void> | undefined;
let block: Block = { until: 0, reason: 0 };
let pool = emptyPool();
let activeRevision = -1;
subscribeGallery(() => {
  if (activeRevision !== (schedule?.revision ?? -1)) {
    activeRevision = schedule?.revision ?? -1;
    pool = emptyPool();
    lastChoice = '';
    fresh = 0;
  }
});
function read<T>(key: string, fallback: T): T {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null') ?? fallback;
  } catch {
    return fallback;
  }
}
function save(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* Session-only fallback. */
  }
}
export function galleryBlock() {
  const disk = read(LS_KEYS.galleryHold, block);
  if (disk && Number.isFinite(disk.until) && disk.until > block.until) block = disk;
  if (block.until && block.until <= Date.now()) {
    block = { reason: 0, until: 0 };
    save(LS_KEYS.galleryHold, block);
  }
  return block;
}
function hold(until: number, reason: number) {
  if (until <= galleryBlock().until) return;
  block = { until, reason };
  save(LS_KEYS.galleryHold, block);
  notify();
}
function assertAvailable() {
  const h = galleryBlock();
  if (h.until > Date.now())
    throw new ApiError('http', {
      status: h.reason,
      retryable: false,
      message: '图库访问暂停，请在 ' + Math.ceil((h.until - Date.now()) / 1000) + ' 秒后再试',
    });
  if (typeof navigator !== 'undefined' && navigator.onLine === false)
    throw new ApiError('network', { retryable: false });
}
export async function guardGallery() {
  assertAvailable();
  if (typeof window === 'undefined' || (!schedule && window.__picponyRoutePolicy?.api) || Date.now() < fresh) return;
  reading ??= fetch('/api/v1/routing-state', {
    cache: 'no-store',
    credentials: 'omit',
    signal: AbortSignal.timeout(2000),
  })
    .then(async (r) => {
      if (!r.ok) throw new ApiError('http', { status: r.status });
      const state = await r.json();
      if (!Number.isFinite(state.now) || !Number.isFinite(state.until)) throw new ApiError('invalid');
      acceptSchedule(state);
      if (state.until > state.now) hold(Date.now() + state.until - state.now, state.reason);
      fresh = Date.now() + 5000;
    })
    .finally(() => {
      reading = undefined;
    });
  await reading;
  assertAvailable();
}
let queue: Report[] = [];
let revision = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
function send(events: Report[], rev: number) {
  if (!events.length) return;
  void fetch('/api/v1/routing-reports', {
    method: 'POST',
    credentials: 'omit',
    keepalive: true,
    redirect: 'error',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ revision: rev, events }),
  }).catch(() => {});
}
function flush() {
  clearTimeout(timer);
  timer = undefined;
  send(queue, revision);
  queue = [];
}
function report(op: Operation, attempts: Attempt[], rev: number, urgent = false) {
  if (!attempts.length || typeof globalThis.crypto?.randomUUID !== 'function') return;
  const event = { op, id: crypto.randomUUID(), attempts };
  if (urgent) {
    send([event], rev);
    return;
  }
  if (rev !== revision) flush();
  revision = rev;
  queue.push(event);
  if (queue.length >= 20) flush();
  else if (!timer) {
    timer = setTimeout(flush, 30000);
    (timer as { unref?: () => void }).unref?.();
  }
}
if (typeof window !== 'undefined' && window.addEventListener) {
  window.addEventListener('pagehide', flush);
  window.addEventListener('storage', (e) => {
    if (e.key === LS_KEYS.galleryHold) {
      galleryBlock();
      notify();
    }
  });
}
// Only our same-origin route sets these normalized signals. Never infer trust from a label or URL.
function relayOutcome(res: Response) {
  const tag = res.headers.get('x-picpony-relay');
  switch (res.status) {
    case 500:
      return 'relay_500';
    case 501:
      return 'relay_501';
    case 429:
      return 'relay_limit';
    case 504:
      return tag === 'RELAY_TIMEOUT' ? 'relay_timeout' : null;
    case 502:
      return tag === 'RELAY_PAUSED' ? 'relay_unknown' : null;
    case 503:
      switch (tag) {
        case 'RELAY_BUSY':
          return 'relay_busy';
        case 'ORIGIN_501':
          return 'relay_501';
        case 'ORIGIN_BLOCKED':
          return 'relay_500';
        case 'ORIGIN_COOLDOWN':
          return 'relay_wait';
        case 'ORIGIN_501_PAUSE':
          return 'relay_pause';
        case 'CLIENT_COOLDOWN':
          return 'relay_client';
        case 'RELAY_PAUSED':
          return 'relay_unknown';
      }
  }
  return null;
}
let relayUntil = 0;
function relayWaiting() {
  const stored = read(LS_KEYS.relayWait, 0);
  if (Number.isFinite(stored)) relayUntil = Math.max(stored, relayUntil);
  if (relayUntil <= Date.now()) relayUntil = 0;
  return relayUntil > 0;
}
export function guardRelay() {
  if (relayWaiting())
    throw new ApiError('http', { status: 503, retryable: false, message: 'PicPony API 正在等待中转恢复' });
}
export function restricted(
  res: Response,
  {
    attempts = [{ node: 'legacy', result: String(res.status), ms: 0 }],
    op = 'search',
    delay = 0,
    rev = schedule?.revision,
    owned = false,
  }: { attempts?: Attempt[]; op?: Operation; delay?: number; rev?: number; owned?: boolean } = {},
) {
  const outcome = owned ? relayOutcome(res) : null;
  const status =
    outcome === 'relay_500'
      ? 500
      : outcome === 'relay_501'
        ? 501
        : outcome === 'relay_client'
          ? 429
          : outcome === 'relay_unknown'
            ? 503
            : res.status;
  const retry = res.headers.get('retry-after');
  const wait = retry && /^\d+$/.test(retry) ? Math.min(86400, Number(retry)) : 0;
  if (outcome === 'relay_busy' || outcome === 'relay_timeout') {
    relayWaiting();
    relayUntil = Math.max(relayUntil, Date.now() + 1000 * Math.max(wait, relayDefaults[outcome], delay));
    save(LS_KEYS.relayWait, relayUntil);
    return false;
  }
  const last: Attempt | undefined = attempts.at(-1);
  if (outcome && last) last.result = outcome;
  if (
    (status === 429 || status === 503) &&
    owned &&
    res.headers.get('x-picpony-gallery-stop') === 'existing' &&
    retry &&
    /^\d+$/.test(retry)
  ) {
    const reason = outcome === 'relay_wait' ? 500 : outcome === 'relay_pause' ? 501 : status;
    hold(Date.now() + Number(retry) * 1000, reason);
    if ((outcome === 'relay_wait' || outcome === 'relay_pause') && rev !== undefined) report(op, attempts, rev, true);
    return true;
  }
  if (![500, 501, 429].includes(status) && !(status === 503 && retry)) return false;
  if (last && wait && (outcome || [500, 501, 429].includes(status))) last.retry_seconds = wait;
  const until = untilTime(Date.now(), status, delay, retry);
  hold(until, status);
  if (rev !== undefined) report(op, attempts, rev, true);
  return true;
}
async function change<T>(rev: number, fn: (s: Pool) => T) {
  const run = () => {
    const previous = read<{ rev: number; pool: Pool } | null>(LS_KEYS.galleryPool, null);
    if (previous?.rev === rev && previous.pool?.health && previous.pool?.scores) pool = previous.pool;
    else if (previous) pool = emptyPool();
    const out = fn(pool);
    if (!previous || previous.rev <= rev) save(LS_KEYS.galleryPool, { rev, pool });
    return out;
  };
  return typeof navigator !== 'undefined' && navigator.locks
    ? navigator.locks.request('picpony-gallery-pool', run)
    : run();
}
function destination(url: string, n: RouteNode) {
  if (n.kind === 'direct') return url;
  const source = new URL(url);
  if (n.kind === 'relay') {
    source.hostname = 'derpibooru.org';
    return '/api/relay?url=' + encodeURIComponent(source.toString());
  }
  const origin = new URL(n.url);
  if (origin.protocol !== 'https:' || origin.origin !== n.url) throw new ApiError('invalid');
  return origin.origin + source.pathname + source.search;
}
export function scheduled(url: string, init: RequestInit, privateRead: boolean) {
  const op = routeOperation(url, init, privateRead);
  const snap = schedule;
  if (!op || !snap?.plan || snap.plan.mode === 'legacy' || typeof window === 'undefined') return null;
  const { plan, revision: rev } = snap;
  if (plan.shadow) {
    const next = choose(plan, pool, op, new Set(), Date.now());
    lastChoice = next ? '影子预选：' + next.name : '影子预选：无可用线路';
    notify();
    return null;
  }
  return shared(url, init, op, plan, rev);
}
const flights = new Map<string, { promise: Promise<Response>; users: number; controller: AbortController }>();
function shared(url: string, init: RequestInit, op: Operation, plan: NonNullable<Schedule['plan']>, rev: number) {
  const key = JSON.stringify([url, init.method, rev, init.cache]);
  let job = flights.get(key);
  if (!job) {
    const controller = new AbortController();
    job = {
      controller,
      users: 0,
      promise: run(url, { ...init, signal: controller.signal }, op, plan, rev).finally(() => {
        if (flights.get(key) === job) flights.delete(key);
      }),
    };
    flights.set(key, job);
  }
  const current = job;
  current.users++;
  return new Promise<Response>((resolve, reject) => {
    let done = false;
    function finish() {
      if (done) return false;
      done = true;
      init.signal?.removeEventListener('abort', cancel);
      current.users--;
      return true;
    }
    function cancel() {
      if (finish()) {
        reject(init.signal?.reason);
        if (!current.users) {
          flights.delete(key);
          current.controller.abort();
        }
      }
    }
    init.signal?.addEventListener('abort', cancel, { once: true });
    current.promise.then(
      (r) => {
        if (finish()) resolve(r.clone());
      },
      (e) => {
        if (finish()) reject(e);
      },
    );
    if (init.signal?.aborted) cancel();
  });
}
async function run(url: string, init: RequestInit, op: Operation, plan: NonNullable<Schedule['plan']>, rev: number) {
  const used = new Set<string>(),
    attempts: Attempt[] = [];
  const end = Date.now() + plan.budget;
  let last: unknown = new ApiError('network', { message: '暂无可用图库线路，请稍后再试' });
  let reported = false;
  try {
    while (used.size < plan.attempts && Date.now() < end) {
      await guardGallery();
      init.signal?.throwIfAborted();
      if (schedule?.revision !== rev) break;
      const node = await change(rev, (s) => {
        const skip = new Set(used);
        if (relayWaiting()) for (const n of plan.nodes) if (n.kind === 'relay') skip.add(n.id);
        return choose(plan, s, op, skip, Date.now());
      });
      if (!node) {
        lastChoice = '暂无可用线路';
        notify();
        break;
      }
      assertAvailable();
      init.signal?.throwIfAborted();
      if (schedule?.revision !== rev || end <= Date.now()) break;
      used.add(node.id);
      lastChoice = '本次线路：' + node.name;
      notify();
      const started = Date.now();
      const deadline = deadlineSignal(init.signal, Math.min(node.timeout, end - started));
      let result = 'unknown';
      let retry = false;
      let minimum = 0;
      try {
        const res = await fetch(destination(url, node), {
          ...init,
          credentials: 'omit',
          referrerPolicy: 'no-referrer',
          redirect: 'error',
          signal: deadline.signal,
        });
        if (!res.ok) {
          result =
            res.status === 502 && node.kind === 'relay' && res.headers.get('x-picpony-transport') === 'unavailable'
              ? 'network'
              : String(res.status);
          const signal = node.kind === 'relay' ? relayOutcome(res) : null;
          if (signal) result = signal;
          const reason = signal === 'relay_500' ? 500 : signal === 'relay_501' ? 501 : res.status;
          let delay = reason === 500 || reason === 501 ? seconds(plan, node, String(reason) as '500' | '501') : 0;
          if (signal === 'relay_busy' || signal === 'relay_timeout') {
            minimum = Math.min(86400, Number(res.headers.get('retry-after')) || 0);
            delay = node.rules[signal] ?? relayDefaults[signal];
          }
          reported = restricted(res, {
            attempts: [...attempts, { node: node.id, result, ms: Math.max(0, Math.min(60000, Date.now() - started)) }],
            op,
            delay,
            rev,
            owned: node.kind === 'relay',
          });
          void res.body?.cancel().catch(() => {});
          retry = !reported && [502, 503, 504].includes(res.status);
          if (!retry && !reported) result = 'refused';
          throw new ApiError('http', { status: res.status, retryable: retry });
        }
        if (init.method?.toUpperCase() === 'HEAD') {
          result = 'ok';
          return res;
        }
        const type = res.headers.get('content-type') ?? '';
        if (!/application\/(?:[\w.+-]+\+)?json/i.test(type)) {
          void res.body?.cancel().catch(() => {});
          throw new ApiError('invalid', { retryable: false });
        }
        const raw = await res.text();
        let parsed: unknown;
        try {
          parsed = JSON.parse(raw);
        } catch {
          parsed = null;
        }
        if (!validPayload(op, parsed)) {
          if (
            /captcha|challenge|验证|<html/i.test(raw) ||
            (parsed && typeof parsed === 'object' && ('error' in parsed || 'errors' in parsed))
          ) {
            throw new ApiError('invalid', { retryable: false });
          }
          retry = true;
          result = 'invalid';
          throw new ApiError('invalid');
        }
        result = 'ok';
        return new Response(raw, { headers: { 'content-type': 'application/json' } });
      } catch (error) {
        if (init.signal?.aborted) throw error;
        last = toApiError(error, deadline.timedOut());
        if (last instanceof ApiError && last.kind === 'timeout') {
          retry = true;
          result = 'timeout';
        }
        if (last instanceof ApiError && last.kind === 'network') {
          // Browser TypeError is opaque (including CORS); do not infer an upstream status.
          result = 'unknown';
          retry = false;
        }
        if (!retry) throw last;
      } finally {
        deadline.dispose();
        if (!init.signal?.aborted && !reported) {
          attempts.push({ node: node.id, result, ms: Math.max(0, Math.min(60000, Date.now() - started)) });
          await change(rev, (s) => settle(plan, s, node, op, result, Date.now(), minimum));
        }
      }
    }
    throw last;
  } finally {
    if (!reported && !init.signal?.aborted) report(op, attempts, rev);
  }
}
