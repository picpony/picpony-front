import { LS_KEYS, PICPONY_RELAY_PATH } from '@/lib/constants';
import { schedule, scheduleReceivedAt, acceptSchedule, subscribeGallery, notify } from '@/lib/scheduleState';
import { ApiError, toApiError } from './errors';
import { deadlineSignal, waitForShared } from './http';
import {
  choose,
  relayDefaults,
  retryAt,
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

export { subscribeGallery, acceptSchedule };
export const gallerySchedule = () => schedule;
let lastChoice = '';
export const lastGalleryChoice = () => lastChoice;
const STATE_FRESH_MS = 5000;
let fresh = 0;
let reading: Promise<void> | undefined;
let block: Block = { until: 0, reason: 0 };
let sharedUntil = 0;
let pool = emptyPool();
let memoryOnly = false;
let activeRevision = -1;
subscribeGallery(() => {
  if (activeRevision !== (schedule?.revision ?? -1)) {
    activeRevision = schedule?.revision ?? -1;
    pool = emptyPool();
    memoryOnly = false;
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
    return true;
  } catch {
    return false;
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
async function readState() {
  const deadline = deadlineSignal(undefined, 2000);
  try {
    const response = await fetch('/api/v1/routing-state', {
      cache: 'no-store',
      credentials: 'omit',
      redirect: 'error',
      signal: deadline.signal,
    });
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      throw new ApiError('http', { status: response.status });
    }
    const state = await response.json();
    if (!Number.isFinite(state?.now) || !Number.isFinite(state.until) || !Number.isFinite(state.shared_until ?? 0))
      throw new ApiError('invalid');
    acceptSchedule(state);
    if (state.until > state.now) hold(Date.now() + state.until - state.now, state.reason);
    if (state.shared_until > state.now)
      sharedUntil = Math.max(sharedUntil, Date.now() + state.shared_until - state.now);
    fresh = Date.now() + STATE_FRESH_MS;
  } catch (error) {
    if (error instanceof SyntaxError) throw new ApiError('invalid', { cause: error });
    throw toApiError(error, deadline.timedOut());
  } finally {
    deadline.dispose();
  }
}
export async function guardGallery(guardedRelay = false) {
  assertAvailable();
  if (typeof window === 'undefined' || (!schedule && window.__picponyRoutePolicy?.api) || Date.now() < fresh) return;
  // The base relay checks source and shared holds before EVERY upstream request. A just-adopted
  // legacy plan needs no duplicate round trip, but cannot authorize direct or custom requests.
  if (guardedRelay && !reading && schedule && (!schedule.plan || schedule.plan.mode === 'legacy')) {
    const age = Date.now() - scheduleReceivedAt;
    if (age >= 0 && age < STATE_FRESH_MS) return;
  }
  reading ??= readState().finally(() => {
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
export function relayOutcome(res: Response) {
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
        default:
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
  // A server egress hold stops a selected relay, but cannot bind a browser using its own address.
  const shared = Date.now() < sharedUntil;
  if (shared || relayWaiting())
    throw new ApiError('http', {
      status: shared ? 429 : 503,
      retryable: false,
      message: 'PicPony API 正在等待中转恢复',
    });
}
function retrySeconds(now: number, value: string | null) {
  return Math.max(0, Math.ceil((retryAt(now, value) - now) / 1000));
}
export function restricted(
  res: Response,
  {
    attempts = [{ node: 'legacy', result: String(res.status), ms: 0 }],
    op = 'search',
    delay = 0,
    rev = schedule?.revision,
    owned = false,
    disableCooldown = false,
  }: {
    attempts?: Attempt[];
    op?: Operation;
    delay?: number;
    rev?: number;
    owned?: boolean;
    disableCooldown?: boolean;
  } = {},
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
  const now = Date.now();
  const wait = retrySeconds(now, retry);
  if (outcome === 'relay_busy' || outcome === 'relay_timeout') {
    const seconds = disableCooldown ? wait : Math.max(wait, relayDefaults[outcome], delay);
    if (!seconds) return false;
    relayWaiting();
    relayUntil = Math.max(relayUntil, now + 1000 * seconds);
    save(LS_KEYS.relayWait, relayUntil);
    return false;
  }
  const last: Attempt | undefined = attempts.at(-1);
  if (outcome && last) last.result = outcome;
  const stop = owned ? res.headers.get('x-picpony-gallery-stop') : null;
  if (status === 429 && stop === 'shared') {
    sharedUntil = Math.max(sharedUntil, now + wait * 1000);
    return true;
  }
  if (
    ((status === 429 || status === 503) && stop === 'existing') ||
    outcome === 'relay_wait' ||
    outcome === 'relay_pause'
  ) {
    const reason = outcome === 'relay_wait' ? 500 : outcome === 'relay_pause' ? 501 : status;
    hold(now + wait * 1000, reason);
    if ((outcome === 'relay_wait' || outcome === 'relay_pause') && rev !== undefined) report(op, attempts, rev, true);
    return true;
  }
  if (![500, 501, 429].includes(status) && !(status === 503 && (retry || outcome === 'relay_unknown'))) return false;
  if (last && !outcome && status === 503) last.result = 'service_pause';
  if (last && wait) last.retry_seconds = Math.min(86400, wait);
  const until = untilTime(now, status, delay, retry);
  hold(until, status);
  if (rev !== undefined) report(op, attempts, rev, true);
  return true;
}
async function change<T>(rev: number, fn: (s: Pool) => T, signal?: AbortSignal) {
  const run = () => {
    if (schedule?.revision !== rev) return null;
    // A read-only store would overwrite this document’s cooldown with its last writable snapshot.
    if (memoryOnly) return fn(pool);
    const previous = read<{ rev: number; pool: Pool } | null>(LS_KEYS.galleryPool, null);
    if (previous?.rev === rev && previous.pool?.health && previous.pool?.scores) pool = previous.pool;
    else if (previous) pool = emptyPool();
    const out = fn(pool);
    if (!previous || previous.rev <= rev) memoryOnly = !save(LS_KEYS.galleryPool, { rev, pool });
    return out;
  };
  try {
    if (!memoryOnly && typeof navigator !== 'undefined' && navigator.locks)
      return await navigator.locks.request('picpony-gallery-pool', { signal }, run);
  } catch (error) {
    if (!(error instanceof DOMException && error.name === 'SecurityError')) throw error;
  }
  return run();
}
export function anonymousRelayUrl(url: string) {
  const source = new URL(url);
  source.hostname = 'derpibooru.org';
  return PICPONY_RELAY_PATH + '?url=' + encodeURIComponent(source.toString());
}
function destination(url: string, n: RouteNode) {
  if (n.kind === 'direct') return url;
  if (n.kind === 'relay') return anonymousRelayUrl(url);
  const source = new URL(url);
  const origin = new URL(n.url);
  if (origin.protocol !== 'https:' || origin.origin !== n.url) throw new ApiError('invalid');
  return origin.origin + source.pathname + source.search;
}
export function scheduled(url: string, init: RequestInit) {
  const op = routeOperation(url, init);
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
  const key = JSON.stringify([url, (init.method ?? 'GET').toUpperCase(), rev, init.cache ?? 'default']);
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
  const budget = deadlineSignal(init.signal, plan.budget);
  let last: unknown = new ApiError('network', { message: '暂无可用图库线路，请稍后再试' });
  let reported = false;
  try {
    while (used.size < plan.attempts && Date.now() < end) {
      await waitForShared(guardGallery, budget.signal);
      budget.signal.throwIfAborted();
      if (schedule?.revision !== rev) break;
      const node = await change(
        rev,
        (s) => {
          if (Date.now() >= end) throw new ApiError('timeout');
          assertAvailable();
          const skip = new Set(used);
          if (relayWaiting()) for (const n of plan.nodes) if (n.kind === 'relay') skip.add(n.id);
          return choose(plan, s, op, skip, Date.now());
        },
        budget.signal,
      );
      if (!node) {
        lastChoice = '暂无可用线路';
        notify();
        break;
      }
      assertAvailable();
      budget.signal.throwIfAborted();
      if (schedule?.revision !== rev || end <= Date.now()) break;
      if (node.kind === 'relay') guardRelay();
      used.add(node.id);
      lastChoice = '本次线路：' + node.name;
      notify();
      const started = Date.now();
      const deadline = deadlineSignal(budget.signal, Math.min(node.timeout, end - started));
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
            minimum = retrySeconds(Date.now(), res.headers.get('retry-after'));
            delay = node.rules[signal] ?? relayDefaults[signal];
          }
          reported = restricted(res, {
            attempts: [...attempts, { node: node.id, result, ms: Math.max(0, Math.min(60000, Date.now() - started)) }],
            op,
            delay,
            rev,
            owned: node.kind === 'relay',
            disableCooldown: node.disable_cooldown,
          });
          void res.body?.cancel().catch(() => {});
          retry = !reported && [502, 503, 504].includes(res.status);
          if (!retry && !reported) result = 'refused';
          // Automatic transfers are narrower than the retry action offered to the user.
          throw new ApiError('http', { status: res.status, retryable: reported ? false : undefined });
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
        last = toApiError(error, deadline.timedOut() || budget.timedOut());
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
        const finished = Date.now();
        const observed = !init.signal?.aborted && !reported;
        if (observed) attempts.push({ node: node.id, result, ms: Math.max(0, Math.min(60000, finished - started)) });
        // Cancellations and holds release a trial lease without counting as node faults. Web Locks are FIFO:
        // queue accounting before the next selection, but never hold up a response for it.
        void change(rev, (s) =>
          settle(plan, s, node, op, observed ? result : 'unknown', finished, minimum, started),
        ).catch(() => {});
      }
    }
    throw last;
  } catch (error) {
    if (init.signal?.aborted) throw error;
    throw toApiError(error, budget.timedOut());
  } finally {
    budget.dispose();
    if (!reported && !init.signal?.aborted) report(op, attempts, rev);
  }
}
