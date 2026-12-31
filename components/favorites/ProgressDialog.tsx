'use client';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import Modal from '@/components/Modal';
import Button from '@/components/Button';
import ProgressBar from '@/components/ProgressBar';
import { MOTION_SPEED_SCALE, motionTier } from '@/lib/appearance';
import { COMPONENT_SPRING_MS } from '@/lib/spring';
import { completeProgress, type ProgressState } from './progressState';

export { runSummary, type ProgressState } from './progressState';

/** One synchronous lock for both the work and its final frame. Only the work is stoppable. */
export function useProgressRun() {
  const [progress, setProgress] = useState<ProgressState | null>(null);
  const [busy, setBusy] = useState(false);
  const run = useRef<AbortController | null>(null);
  const landing = useRef<(() => void) | null>(null);

  useEffect(
    () => () => {
      run.current?.abort();
      landing.current?.();
    },
    [],
  );

  const begin = (title: string, detail: string, total: number, show = true) => {
    if (run.current) return null;
    const controller = new AbortController();
    run.current = controller;
    setBusy(true);
    if (show) setProgress({ title, detail, done: 0, total });
    return controller;
  };
  const step = (done: number, total: number) =>
    setProgress((current) => (current ? { ...current, done, total } : current));
  const stop = () => {
    if (!run.current || run.current.signal.aborted || landing.current) return;
    run.current.abort();
    setProgress((current) => (current ? { ...current, stopping: true } : current));
  };
  const end = async (controller: AbortController, summary: string | null) => {
    if (run.current !== controller) return;
    if (summary !== null && !controller.signal.aborted) {
      await new Promise<void>((resolve) => {
        const landed = () => {
          if (landing.current !== landed) return;
          clearTimeout(watchdog);
          resolve();
        };
        // Bound a stalled or missing meter, not the normal reading time.
        const watchdog = setTimeout(landed, COMPONENT_SPRING_MS.progress * MOTION_SPEED_SCALE.slow);
        landing.current = landed;
        setProgress(completeProgress(summary, landed));
      });
      landing.current = null;
    }
    run.current = null;
    setBusy(false);
    setProgress(null);
  };
  return { progress, busy, run, begin, step, stop, end };
}

/**
 * The meter and the line under it — shared with a dialog that turns into a run (`ImportDialog`).
 *
 * The running line is a live region; the summary is not, and is a node of its own rather than new
 * words in the live one: every run ends with a toast saying what it did, and announced from both
 * the outcome would be heard twice. One line of `body-m` either way, so the dialog keeps its
 * height through the swap.
 */
export function ProgressBody({ state }: { state: ProgressState }) {
  const percent = state.total > 0 ? (state.done / state.total) * 100 : 0;
  const body = useRef<HTMLDivElement>(null);
  const { onLanded } = state;
  // Read after the final value commits: a skipped batch, an already full meter or disabled
  // feedback has no transition. Overlay motion only controls the enclosing dialog.
  useLayoutEffect(() => {
    if (!onLanded) return;
    // The sole button was replaced by a non-interactive status. Do not leave focus on body.
    if (document.activeElement === document.body) {
      body.current?.closest<HTMLElement>('[role="dialog"]')?.focus({ preventScroll: true });
    }
    const fill = body.current?.querySelector('[data-progress-fill]');
    const transition =
      motionTier('feedback') !== 'off' &&
      fill
        ?.getAnimations()
        .find((animation) => 'transitionProperty' in animation && animation.transitionProperty === 'transform');
    if (transition) void transition.finished.then(onLanded, onLanded);
    else onLanded();
  }, [onLanded]);
  return (
    <div ref={body} className="flex flex-col gap-3">
      <ProgressBar value={percent} label={state.title} />
      {state.summary !== undefined ? (
        <p key="summary" className="text-body-m text-on-surface-variant tabular-nums">
          {state.summary}
        </p>
      ) : (
        <p key="running" className="text-body-m text-on-surface-variant tabular-nums" aria-live="polite">
          {`${state.detail}（${state.done} / ${state.total}）`}
        </p>
      )}
    </div>
  );
}

/**
 * 停止, the run's one way out. `autoFocus` for a run that takes over a dialog already open: the
 * control that started it is gone, and focus must not fall to the page under the dialog.
 */
export function StopButton({
  state,
  onStop,
  className,
  autoFocus,
}: {
  state: ProgressState;
  onStop: () => void;
  className?: string;
  autoFocus?: boolean;
}) {
  if (state.summary !== undefined) {
    return <span className="inline-flex h-10 items-center px-4 text-label-l text-on-surface-variant">处理完毕</span>;
  }
  return (
    <Button
      variant="text"
      onClick={onStop}
      loading={state.stopping}
      data-autofocus=""
      autoFocus={autoFocus}
      className={className}
    >
      停止
    </Button>
  );
}

/**
 * A run of steps the user waits on — an import, a download, a removal one picture at a time —
 * with a determinate meter and the one way out, 停止. It is not dismissed any other way while it
 * runs (Esc, the scrim and Back are swallowed, as a native non-cancellable dialog does), so the
 * run cannot be left going behind a closed dialog; 停止 lets the current step finish and ends the
 * run, and the caller reports what was done.
 *
 * **It leaves showing the run it showed** (M1-007): `state` goes null the moment the caller closes
 * it, and read directly the title and the line emptied and the meter ran back to zero while the
 * dialog faded — work being undone, on screen. The last state is held through the exit.
 */
export default function ProgressDialog({ state, onStop }: { state: ProgressState | null; onStop: () => void }) {
  const [shown, setShown] = useState(state);
  if (state && state !== shown) setShown(state);
  const view = state ?? shown;
  return (
    <Modal
      isOpen={state !== null}
      onClose={() => {}}
      onExited={() => setShown(null)}
      title={view?.title ?? ''}
      hideCloseButton
      closeOnEscape={false}
      closeOnOverlayClick={false}
      maxWidth="sm"
      footer={view ? <StopButton state={view} onStop={onStop} /> : null}
    >
      {view ? <ProgressBody state={view} /> : null}
    </Modal>
  );
}
