/**
 * Adaptive 60fps frame-paced text revealer for live assistant `thinking` and `delta` streams.
 *
 * LLM gateways (especially Gemini) frequently deliver bursty chunks of 30–150 characters at a
 * time. Rendering a whole burst at once creates a choppy, start-stop cadence. This pacer buffers
 * incoming text and drains it smoothly across animation frames:
 *
 * - Gentle reading pace when the queue is small (~2–3 graphemes per 16.67ms frame at 60Hz).
 * - Proportional exponential catch-up when bursts queue up so display stays within ~240ms of live
 *   tokens without lagging behind or stuttering on 120Hz displays.
 * - Grapheme/codepoint-safe slicing (never splits UTF-16 surrogate pairs, emoji ZWJ clusters, or
 *   atomic `||` / `**` / `~~` / `` ``` `` Markdown delimiter runs).
 * - Instant synchronous `flush()` on structural events (`done`, `failed`, `paused`, `tool`,
 *   `compacting`) and clean bypass when reduced motion is active or the document is hidden.
 */

export type StreamChunkKind = 'thinking' | 'delta';

/** Gentle baseline pace (~2.33 graphemes per 16.67ms frame ≈ 140 chars/sec). */
export const BASE_UNITS_PER_MS = 0.14;
/** Catch-up time constant: larger backlogs drain smoothly within ~240ms. */
export const TARGET_CATCHUP_MS = 240;
/** Default frame step when starting a fresh burst (60Hz nominal). */
const NOMINAL_FRAME_MS = 1000 / 60;
const MIN_DT_MS = 4;
const MAX_DT_MS = 64;

function isClusterExtender(code: number): boolean {
  return (
    code === 0xfe0e ||
    code === 0xfe0f ||
    code === 0x20e3 ||
    (code >= 0x0300 && code <= 0x036f) ||
    (code >= 0x1ab0 && code <= 0x1aff) ||
    (code >= 0x1dc0 && code <= 0x1dff) ||
    (code >= 0x20d0 && code <= 0x20ff) ||
    (code >= 0xfe20 && code <= 0xfe2f) ||
    (code >= 0x1f3fb && code <= 0x1f3ff) ||
    (code >= 0xe0020 && code <= 0xe007f) ||
    (code >= 0xe0100 && code <= 0xe01ef)
  );
}

function isRegionalIndicator(code: number): boolean {
  return code >= 0x1f1e6 && code <= 0x1f1ff;
}

/**
 * Advance past one grapheme cluster without `Intl.Segmenter` (which requires Firefox 125+):
 * preserves UTF-16 surrogate pairs, CRLF, regional-indicator flag pairs, combining marks,
 * variation/skin-tone modifiers, keycaps, and emoji ZWJ sequences.
 */
function nextClusterEnd(text: string, start: number): number {
  const first = text.codePointAt(start);
  if (first === undefined) return text.length;
  let end = start + (first > 0xffff ? 2 : 1);
  if (first === 0x0d && text.charCodeAt(end) === 0x0a) {
    return end + 1;
  }
  if (isRegionalIndicator(first) && end < text.length) {
    const second = text.codePointAt(end);
    if (second !== undefined && isRegionalIndicator(second)) {
      end += 2;
    }
  }
  while (end < text.length) {
    const next = text.codePointAt(end);
    if (next === undefined) break;
    if (isClusterExtender(next)) {
      end += next > 0xffff ? 2 : 1;
      continue;
    }
    if (next === 0x200d) {
      end += 1;
      if (end < text.length) {
        const joined = text.codePointAt(end);
        if (joined !== undefined) {
          end += joined > 0xffff ? 2 : 1;
          continue;
        }
      }
      break;
    }
    break;
  }
  return end;
}

/**
 * Extend an exact code-unit cut by 1–2 characters when it lands inside a short atomic delimiter
 * run (`||`, `**`, `***`, `~~`, `` ``` ``) so streaming Markdown and `||` beat breaks never flash
 * half a delimiter across frames.
 */
function adjustDelimiterBoundary(text: string, cutIndex: number): number {
  if (cutIndex <= 0 || cutIndex >= text.length) return cutIndex;
  const prev = text[cutIndex - 1];
  const next = text[cutIndex];
  if (prev !== next) return cutIndex;
  if (prev === '|' && text[cutIndex - 2] !== '|') {
    return cutIndex + 1;
  }
  if (prev === '*' || prev === '`' || prev === '~') {
    let end = cutIndex;
    const maxEnd = Math.min(text.length, cutIndex + 2);
    while (end < maxEnd && text[end] === prev) end += 1;
    return end;
  }
  return cutIndex;
}

/**
 * Slice up to `targetUnits` grapheme clusters from the start of `text`, guaranteeing UTF-16
 * surrogate pairs, emoji ZWJ sequences, and atomic Markdown delimiters are never split mid-token.
 */
export function takeSafePrefix(text: string, targetUnits: number): { head: string; rest: string } {
  if (!text || targetUnits <= 0) return { head: '', rest: text };
  const limit = Math.max(1, Math.floor(targetUnits));
  let cutIndex = 0;
  let count = 0;

  while (cutIndex < text.length && count < limit) {
    cutIndex = nextClusterEnd(text, cutIndex);
    count += 1;
  }

  if (cutIndex >= text.length) {
    return { head: text, rest: '' };
  }
  const adjusted = adjustDelimiterBoundary(text, cutIndex);
  if (adjusted >= text.length) {
    return { head: text, rest: '' };
  }
  return { head: text.slice(0, adjusted), rest: text.slice(adjusted) };
}

/** Adaptive unit allowance for one frame given current queued length and elapsed `dtMs`. */
export function computeDrainTarget(queuedLength: number, dtMs: number): number {
  if (queuedLength <= 0) return 0;
  const dt = Math.max(MIN_DT_MS, Math.min(MAX_DT_MS, Number.isFinite(dtMs) ? dtMs : NOMINAL_FRAME_MS));
  const rate = Math.max(BASE_UNITS_PER_MS, queuedLength / TARGET_CATCHUP_MS);
  return rate * dt;
}

/** Honors PicPony's in-app `data-motion` tier first, then OS `prefers-reduced-motion: reduce`. */
export function isReducedStreamingMotion(): boolean {
  if (typeof document !== 'undefined') {
    const dataset = document.documentElement?.dataset;
    const mode = dataset?.motion;
    if (mode === 'reduced' || mode === 'off') return true;
    if (mode === 'custom') {
      const feedback = dataset?.motionFeedback;
      if (feedback === 'reduced' || feedback === 'off') return true;
      return false;
    }
    if (mode === 'standard') return false;
  }
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    try {
      return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    } catch {
      return false;
    }
  }
  return false;
}

export interface StreamPacerOptions {
  onEmit: (kind: StreamChunkKind, chunk: string) => void;
  isReducedMotion?: () => boolean;
  isDocumentHidden?: () => boolean;
  requestFrame?: (callback: (timestamp: number) => void) => number;
  cancelFrame?: (id: number) => void;
  setTimer?: (callback: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimer?: (id: ReturnType<typeof setTimeout>) => void;
}

export function createStreamPacer(options: StreamPacerOptions) {
  const reducedMotion = options.isReducedMotion ?? isReducedStreamingMotion;
  const documentHidden =
    options.isDocumentHidden ?? (() => typeof document !== 'undefined' && Boolean(document.hidden));
  const reqFrame =
    options.requestFrame ??
    (typeof requestAnimationFrame === 'function' ? (cb: (ts: number) => void) => requestAnimationFrame(cb) : null);
  const cancelFrame =
    options.cancelFrame ??
    (typeof cancelAnimationFrame === 'function' ? (id: number) => cancelAnimationFrame(id) : null);
  const setTimerFn = options.setTimer ?? ((cb: () => void, ms: number) => setTimeout(cb, ms));
  const clearTimerFn = options.clearTimer ?? ((id: ReturnType<typeof setTimeout>) => clearTimeout(id));

  let activeKind: StreamChunkKind | null = null;
  let queue = '';
  let budget = 0;
  let lastTickAt: number | null = null;
  let rafId: number | null = null;
  let timerId: ReturnType<typeof setTimeout> | null = null;

  const resetState = () => {
    queue = '';
    activeKind = null;
    budget = 0;
    lastTickAt = null;
  };

  const cancelScheduled = () => {
    if (rafId !== null) {
      cancelFrame?.(rafId);
      rafId = null;
    }
    if (timerId !== null) {
      clearTimerFn(timerId);
      timerId = null;
    }
  };

  const emitAll = () => {
    cancelScheduled();
    if (!queue || activeKind === null) {
      resetState();
      return;
    }
    const kind = activeKind;
    const text = queue;
    resetState();
    options.onEmit(kind, text);
  };

  const step = (timestamp: number) => {
    rafId = null;
    if (!queue || activeKind === null) {
      resetState();
      return;
    }
    if (reducedMotion() || documentHidden()) {
      emitAll();
      return;
    }
    const isFirstFrame = lastTickAt === null;
    const dt = isFirstFrame ? NOMINAL_FRAME_MS : timestamp - lastTickAt!;
    lastTickAt = timestamp;
    budget += computeDrainTarget(queue.length, dt);
    if (isFirstFrame && budget < 1) budget = 1;
    const take = Math.floor(budget);
    if (take >= 1) {
      const kind = activeKind;
      const { head, rest } = takeSafePrefix(queue, take);
      queue = rest;
      if (rest) {
        budget = Math.max(0, budget - take);
      } else {
        resetState();
      }
      if (head) options.onEmit(kind, head);
    }
    if (queue.length > 0 && activeKind !== null) {
      schedule();
    }
  };

  const schedule = () => {
    if (rafId !== null || timerId !== null || !queue) return;
    const reduced = reducedMotion();
    if (reqFrame && !documentHidden() && !reduced) {
      rafId = reqFrame(step);
    } else {
      /* Reduced motion or background tab: coalesce burst and flush whole without character pacing. */
      timerId = setTimerFn(
        () => {
          timerId = null;
          emitAll();
        },
        reduced ? 0 : 32,
      );
    }
  };

  return {
    push(kind: StreamChunkKind, text: string) {
      if (!text) return;
      if (activeKind !== null && activeKind !== kind && queue.length > 0) {
        emitAll();
      }
      activeKind = kind;
      queue += text;
      schedule();
    },
    flush() {
      emitAll();
    },
    clear() {
      cancelScheduled();
      resetState();
    },
    hasPending() {
      return queue.length > 0;
    },
  };
}
