'use client';

import { currentHeroHref, imageHeroHistory, normalizeHeroHref, type HeroHistoryRecord } from './history';
import { isImageHeroStepAnimating, subscribeImageHeroRuntime } from './runtime';
import { settleUnlessAborted } from './session';
import type { HeroDetailStepIntent, ImageHeroSnapshot } from './types';

type StepTarget = {
  imageId: number;
  detailHref: string;
  snapshot: ImageHeroSnapshot;
};

/** Upper bound on the detail's own step transition, after which its swap is assumed done. */
const STEP_SWAP_TIMEOUT_MS = 2000;
/**
 * How long the history half of a step may wait for an idle slice once the swap has landed. The
 * rewrite is two router commits (the traversal onto the base entry, then its new URL), and each
 * re-renders every subscriber to the location — the list under the viewer included. Run beside
 * the swap, they landed inside the step's own frames (measured in development: the outgoing half
 * started 200ms after the press, behind them). After the swap they cost nothing anyone sees, and a
 * run of presses rewrites once, for the picture it stops on.
 */
const STEP_SYNC_IDLE_TIMEOUT_MS = 600;

export type DetailStepSyncHost = {
  canStart: (fromId: number) => boolean;
  getDetailRecord: () => HeroHistoryRecord | null;
  setDetailRecord: (record: HeroHistoryRecord) => void;
  onStepRequested: (toId: number, snapshot: ImageHeroSnapshot) => void;
  onHistorySynced: () => void;
  onSettled: () => void;
  onFailed: () => void;
  onStateChange: () => void;
  restoreGuardStrict: (record: HeroHistoryRecord) => Promise<boolean>;
};

/**
 * Coordinates in-place detail stepping (`上一张` / `下一张`) between the detail's visual swap
 * and the asynchronous history ladder rewrite (`imageHeroHistory.retarget`).
 *
 * A step is never a navigation: no history entry is added, the overlay never unmounts, and
 * rapid presses coalesce onto the latest target so history rewrites only once when the run pauses.
 */
export class DetailStepSync {
  /** The history half of an in-place step: settles `true` once the URL names the latest target. */
  private syncPromise: Promise<boolean> | null = null;
  private syncAbort: AbortController | null = null;
  /** Holds the history half until the swap has landed and the main thread is quiet. */
  private syncGate: { arm(): void; open(): void } | null = null;
  /** The picture the running step is heading for; the latest press wins. */
  private target: StepTarget | null = null;
  /** The detail's own visual swap is still ahead of it; `flush` completes it at once. */
  private swap: { imageId: number; flush: () => void } | null = null;
  private swapTimer = 0;

  constructor(private readonly host: DetailStepSyncHost) {}

  get promise(): Promise<boolean> | null {
    return this.syncPromise;
  }

  get hasPendingSwap() {
    return Boolean(this.swap);
  }

  get isBusy() {
    return Boolean(this.syncPromise || this.swap);
  }

  get targetImageId() {
    return this.target?.imageId ?? null;
  }

  request(intent: HeroDetailStepIntent): Promise<boolean> | false {
    if (!this.host.canStart(intent.fromId)) return false;
    this.target = {
      imageId: intent.toId,
      detailHref: normalizeHeroHref(`/pic/${intent.toId}`),
      snapshot: intent.snapshot,
    };
    this.swap = { imageId: intent.toId, flush: intent.flush };
    if (this.swapTimer) window.clearTimeout(this.swapTimer);
    this.swapTimer = window.setTimeout(() => {
      this.swapTimer = 0;
      if (this.swap?.imageId === intent.toId) this.settleSwap(intent.toId);
    }, STEP_SWAP_TIMEOUT_MS);
    this.host.onStepRequested(intent.toId, intent.snapshot);
    return this.syncPromise ?? this.startSync();
  }

  /** The detail has painted the picture a step was heading for (or gave up on its transition). */
  settleSwap(imageId: number) {
    if (this.swap?.imageId !== imageId) return;
    this.swap = null;
    if (this.swapTimer) window.clearTimeout(this.swapTimer);
    this.swapTimer = 0;
    this.syncGate?.arm();
    this.notifySettledIfDone();
  }

  /** Complete the detail's own swap now — the next thing measured must be the picture it lands on. */
  flushSwap() {
    const swap = this.swap;
    if (!swap) return;
    try {
      swap.flush();
    } catch {
      // The detail unmounted mid-transition; there is nothing left to swap.
    }
    this.settleSwap(swap.imageId);
  }

  /** Immediately release the idle wait before the history rewrite (e.g. close requested mid-step). */
  openGate() {
    this.syncGate?.open();
  }

  /** The user's own traversal overtook a step: theirs is the truth, and the step stops here. */
  abort() {
    this.syncAbort?.abort();
    this.syncAbort = null;
    this.syncPromise = null;
    this.target = null;
    this.flushSwap();
  }

  /** Deterministic cleanup on pagehide / controller destroy. */
  dispose() {
    this.syncAbort?.abort();
    this.syncAbort = null;
    this.syncGate = null;
    this.syncPromise = null;
    this.target = null;
    this.swap = null;
    if (this.swapTimer) window.clearTimeout(this.swapTimer);
    this.swapTimer = 0;
  }

  private startSync() {
    const abort = new AbortController();
    this.syncAbort = abort;
    const opened = this.createSyncGate(abort.signal);
    const tracked: Promise<boolean> = opened
      .then(() => this.runSync(abort.signal))
      .catch((error) => {
        console.error('[hero] detail step failed', error);
        return false;
      })
      .then((synced) => {
        if (this.syncPromise === tracked) {
          this.syncPromise = null;
          this.syncAbort = null;
        }
        this.notifySettledIfDone();
        this.host.onStateChange();
        return synced;
      });
    this.syncPromise = tracked;
    this.host.onStateChange();
    return tracked;
  }

  /**
   * The gate in front of the history half: it opens after the swap and any incoming slide
   * animation (`isImageHeroStepAnimating`) finish, in the next idle slice, or at once when
   * something needs the URL to be right — a close measures against the ladder. A press that
   * starts another swap before it opens simply leaves it for that swap's landing to re-arm.
   */
  private createSyncGate(signal: AbortSignal) {
    return new Promise<void>((resolve) => {
      let frame = 0;
      let idle = 0;
      let stepTimer = 0;
      let stopRuntime: (() => void) | null = null;
      const clear = () => {
        if (frame) cancelAnimationFrame(frame);
        if (idle && 'cancelIdleCallback' in window) window.cancelIdleCallback(idle);
        if (stepTimer) window.clearTimeout(stepTimer);
        stopRuntime?.();
        frame = 0;
        idle = 0;
        stepTimer = 0;
        stopRuntime = null;
      };
      const open = () => {
        clear();
        if (this.syncGate === gate) this.syncGate = null;
        signal.removeEventListener('abort', open);
        resolve();
      };
      const scheduleIdleOpen = () => {
        const settle = () => {
          idle = 0;
          if (this.swap) return;
          if (isImageHeroStepAnimating()) {
            waitForStepAndSettle();
            return;
          }
          open();
        };
        if ('requestIdleCallback' in window) {
          idle = window.requestIdleCallback(settle, { timeout: STEP_SYNC_IDLE_TIMEOUT_MS });
        } else {
          settle();
        }
      };
      const waitForStepAndSettle = () => {
        if (this.swap) return;
        if (!isImageHeroStepAnimating()) {
          scheduleIdleOpen();
          return;
        }
        if (stopRuntime) return;
        stopRuntime = subscribeImageHeroRuntime(() => {
          if (isImageHeroStepAnimating()) return;
          stopRuntime?.();
          stopRuntime = null;
          if (stepTimer) {
            window.clearTimeout(stepTimer);
            stepTimer = 0;
          }
          if (!this.swap) scheduleIdleOpen();
        });
        stepTimer = window.setTimeout(() => {
          stepTimer = 0;
          stopRuntime?.();
          stopRuntime = null;
          if (!this.swap) scheduleIdleOpen();
        }, STEP_SWAP_TIMEOUT_MS);
      };
      const arm = () => {
        clear();
        frame = requestAnimationFrame(() => {
          frame = requestAnimationFrame(() => {
            frame = 0;
            waitForStepAndSettle();
          });
        });
      };
      const gate = { arm, open };
      this.syncGate = gate;
      signal.addEventListener('abort', open, { once: true });
      // The swap may already have landed — motion off makes it a cut in the press's own task.
      if (!this.swap) arm();
    });
  }

  /**
   * Rewrite history until the URL names the latest target. A press during a pass only moves the
   * target, and the loop picks it up when the pass lands, so a held arrow key costs one
   * same-document traversal per picture actually reached rather than a queue of them.
   */
  private async runSync(signal: AbortSignal): Promise<boolean> {
    for (;;) {
      const target = this.target;
      if (signal.aborted) return true;
      if (!target) return true;
      const from = currentHeroHref();
      if (from !== target.detailHref) {
        const record = this.host.getDetailRecord();
        if (record && imageHeroHistory.isGuard(record)) {
          /* The signal reaches the rewrite itself, not only this wait: abandoned by a traversal of
             the user's, it writes nothing even if its own step onto the base has landed. */
          const updated = await settleUnlessAborted(imageHeroHistory.retarget(record, target, signal), signal);
          if (signal.aborted) return true;
          if (!updated) {
            await this.recoverFailedStep(record);
            return false;
          }
          this.host.setDetailRecord(updated);
        } else if (!record && !imageHeroHistory.currentMarker()) {
          // A detail opened without a flight has no ladder: its entry is the router's own.
          const replaced = await settleUnlessAborted(
            imageHeroHistory.replaceUnownedDetail(target.detailHref, from, signal),
            signal,
          );
          if (signal.aborted) return true;
          if (!replaced) {
            this.failStep();
            return false;
          }
        } else {
          // A ladder that is not standing on its guard — a traversal of the user's is in flight.
          this.failStep();
          return false;
        }
        this.host.onHistorySynced();
      }
      if (this.target === target) this.target = null;
    }
  }

  /** The rewrite did not happen. Put the guard back if the step onto the base did, and reconcile. */
  private async recoverFailedStep(record: HeroHistoryRecord) {
    if (!imageHeroHistory.isGuard(record) && currentHeroHref() === record.detailHref) {
      await this.host.restoreGuardStrict(record);
    }
    this.failStep();
  }

  private failStep() {
    this.target = null;
    this.swap = null;
    if (this.swapTimer) window.clearTimeout(this.swapTimer);
    this.swapTimer = 0;
    this.host.onFailed();
  }

  private notifySettledIfDone() {
    if (this.syncPromise || this.swap) return;
    this.host.onSettled();
  }
}
