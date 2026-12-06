import { useCallback, useLayoutEffect, useRef } from 'react';
import { useMotionScale, useMotionTier } from '@/lib/appearance';
import { sampledTrack } from '@/lib/sampledAnimation';
import { clamp, clamp01 } from '@/lib/utils';
import { sliderPose, type SliderSize } from './paint';
import { DEFAULT_EDGE_OVERHANG, solveRangeLegs, solveSliderLeg, stepDragFollow, type SliderLeg } from './spring';

export type SliderMotionKind = 'jump' | 'drag' | 'drag-snap';

interface ActiveChannel {
  leg: SliderLeg;
  animation: Animation;
  startedAt: number;
}

interface ActiveDrag {
  rafId: number;
  lastTime: number;
  startX: number;
  endX: number;
  targetStart: number;
  targetEnd: number;
  range: boolean;
  size: SliderSize;
  scale: number;
}

const DRAG_SETTLE_EPS = 0.0004;

/** Maximum elastic overhang past `0%` / `100%` (1 px below each rail's `8px` / `6px` track gap). */
const OVERHANG_PX: Record<SliderSize, number> = {
  default: 7,
  compact: 5,
};

function readCurrentTimeMs(animation: Animation): number {
  const time = animation.currentTime;
  if (typeof time === 'number') return Number.isFinite(time) ? time : 0;
  if (time && typeof time === 'object' && 'value' in time) {
    const numeric = Number((time as { value: unknown }).value);
    return Number.isFinite(numeric) ? numeric : 0;
  }
  return 0;
}

function readElapsedMs(channel: ActiveChannel): number {
  const { animation, startedAt } = channel;
  const state = animation.playState;
  if (state === 'paused') return readCurrentTimeMs(animation);
  if (state === 'running') {
    const current = readCurrentTimeMs(animation);
    if (animation.startTime !== null && current > 0) return current;
    // WAAPI stays pending (`startTime === null`, `currentTime === 0`) until the next vsync;
    // fall back to wall clock so rapid retargets never stall at `t = 0`.
    return Math.max(0, performance.now() - startedAt);
  }
  return 0;
}

function sampleChannel(channel: ActiveChannel | null, fallback: number): { x: number; v: number } {
  if (!channel) return { x: fallback, v: 0 };
  const { leg, animation } = channel;
  const state = animation.playState;
  if (state === 'finished') return { x: leg.target, v: 0 };
  if (state !== 'running' && state !== 'paused') return { x: fallback, v: 0 };
  const tSec = clamp(readElapsedMs(channel) / 1000, 0, leg.durationSec);
  if (tSec >= leg.durationSec) return { x: leg.target, v: 0 };
  return {
    x: leg.paintedAt(tSec),
    v: leg.at(tSec).v,
  };
}

function playSingleChannel(
  leg: SliderLeg,
  tracks: readonly [HTMLElement, (fraction: number) => Keyframe][],
): Animation[] {
  return tracks.map(([element, frame]) => {
    const track = sampledTrack(leg.samples, frame);
    return element.animate(track.keyframes, { duration: leg.durationMs, easing: track.easing });
  });
}

function playOrderedRangeTracks(
  elements: { inactiveStart: HTMLElement; active: HTMLElement; inactive: HTMLElement },
  startAt: (tSec: number) => number,
  endAt: (tSec: number) => number,
  offsets: readonly number[],
  durationMs: number,
  size: SliderSize,
): Animation[] {
  const durationSec = durationMs / 1000;
  const inactiveStartFrames: Keyframe[] = [];
  const activeFrames: Keyframe[] = [];
  const inactiveFrames: Keyframe[] = [];
  for (const offset of offsets) {
    const tSec = offset * durationSec;
    const s = startAt(tSec);
    const e = endAt(tSec);
    const pose = sliderPose(Math.min(s, e), Math.max(s, e), size);
    inactiveStartFrames.push({ clipPath: pose.inactiveStart, offset });
    activeFrames.push({ clipPath: pose.active, offset });
    inactiveFrames.push({ clipPath: pose.inactive, offset });
  }
  const timing: KeyframeAnimationOptions = { duration: durationMs, easing: 'linear' };
  return [
    elements.inactiveStart.animate(inactiveStartFrames, timing),
    elements.active.animate(activeFrames, timing),
    elements.inactive.animate(inactiveFrames, timing),
  ];
}

function combinedOffsets(startLeg: SliderLeg | null, endLeg: SliderLeg | null, maxMs: number): number[] {
  const set = new Set<number>([0, 1]);
  if (startLeg) {
    for (const sample of startLeg.samples) set.add(clamp01((sample.offset * startLeg.durationMs) / maxMs));
  }
  if (endLeg) {
    for (const sample of endLeg.samples) set.add(clamp01((sample.offset * endLeg.durationMs) / maxMs));
  }
  return [...set].sort((a, b) => a - b);
}

/**
 * Pointer-driven slider paint on `feedback` with unified click vs drag semantics across all sliders:
 * - Track clicks (`jump`) run on canonical `fastSpatial` (`ζ = 0.6, k = 800`) with a tight rubber-band
 *   elastic overhang (`7px` default / `5px` compact) past `0%` / `100%` (`reduced` drops overshoot).
 * - Discrete node drags (`drag-snap`) glide monotonically on critically damped `defaultEffects`
 *   (`ζ = 1, k = 1600`) with zero bounce or overhang.
 * - Continuous drags (`drag`) run on a 1-frame refresh-rate-independent rAF follower (`τ = 16 ms`)
 *   with zero bounce and instant reversal.
 * - RangeSlider handle crossings swap painted channels so the stationary handle never budges.
 * - Keyboard, external updates and the `off` tier remain immediate.
 * See docs/motion.md#controls-and-feedback and docs/design/layout.md#slider.
 */
export function useSliderPaint(
  fraction: number,
  disabled: boolean,
  endFraction?: number,
  size: SliderSize = 'default',
) {
  const railRef = useRef<HTMLDivElement>(null);
  const positionRef = useRef<HTMLSpanElement>(null);
  const endPositionRef = useRef<HTMLSpanElement>(null);
  const activeRef = useRef<HTMLSpanElement>(null);
  const inactiveRef = useRef<HTMLSpanElement>(null);
  const inactiveStartRef = useRef<HTMLSpanElement>(null);
  const animations = useRef<Animation[]>([]);
  const channels = useRef<{ start: ActiveChannel | null; end: ActiveChannel | null }>({ start: null, end: null });
  const dragRef = useRef<ActiveDrag | null>(null);
  const lastTarget = useRef<{ start: number; end: number; range: boolean; size: SliderSize }>({
    start: fraction,
    end: endFraction ?? fraction,
    range: endFraction !== undefined,
    size,
  });
  const motionArmed = useRef<SliderMotionKind | null>(null);
  const motionCrossed = useRef(false);
  const tier = useMotionTier('feedback');
  const scale = useMotionScale('feedback');

  const writeDomPose = useCallback((startX: number, endX: number, range: boolean, targetSize: SliderSize) => {
    if (!range) {
      const nextPose = sliderPose(startX, undefined, targetSize);
      if (positionRef.current) positionRef.current.style.transform = nextPose.transform;
      if (activeRef.current) activeRef.current.style.clipPath = nextPose.active;
      if (inactiveRef.current) inactiveRef.current.style.clipPath = nextPose.inactive;
      return;
    }
    // Keep physical handle transforms independent during a crossing while track clips use ordered [lo, hi].
    const lo = Math.min(startX, endX);
    const hi = Math.max(startX, endX);
    const trackPose = sliderPose(lo, hi, targetSize);
    if (positionRef.current) positionRef.current.style.transform = `translateX(${startX * 100}%)`;
    if (endPositionRef.current) endPositionRef.current.style.transform = `translateX(${endX * 100}%)`;
    if (inactiveStartRef.current) inactiveStartRef.current.style.clipPath = trackPose.inactiveStart;
    if (activeRef.current) activeRef.current.style.clipPath = trackPose.active;
    if (inactiveRef.current) inactiveRef.current.style.clipPath = trackPose.inactive;
  }, []);

  const cancelWaapi = useCallback(() => {
    for (const animation of animations.current) animation.cancel();
    animations.current = [];
    channels.current = { start: null, end: null };
  }, []);

  const cancelDrag = useCallback(
    (restoreDom: boolean) => {
      const drag = dragRef.current;
      if (!drag) return;
      cancelAnimationFrame(drag.rafId);
      dragRef.current = null;
      if (restoreDom) {
        const last = lastTarget.current;
        writeDomPose(last.start, last.end, last.range, last.size);
      }
    },
    [writeDomPose],
  );

  const stop = useCallback(() => {
    cancelWaapi();
    cancelDrag(true);
  }, [cancelWaapi, cancelDrag]);

  const armMotion = useCallback((kind: SliderMotionKind = 'jump', crossed = false) => {
    motionArmed.current = kind;
    if (crossed) motionCrossed.current = !motionCrossed.current;
  }, []);

  const disarmMotion = useCallback(() => {
    motionArmed.current = null;
    motionCrossed.current = false;
  }, []);

  const cancelMotion = useCallback(() => {
    motionArmed.current = null;
    motionCrossed.current = false;
    stop();
  }, [stop]);

  // Cancel running WAAPI/rAF work only on unmount so mid-flight retargets can sample live state first.
  useLayoutEffect(
    () => () => {
      cancelWaapi();
      cancelDrag(false);
    },
    [cancelWaapi, cancelDrag],
  );

  useLayoutEffect(() => {
    const kind = motionArmed.current;
    const crossed = motionCrossed.current;
    motionArmed.current = null;
    motionCrossed.current = false;
    const prev = lastTarget.current;
    const range = endFraction !== undefined;
    const targetEnd = endFraction ?? fraction;
    lastTarget.current = { start: fraction, end: targetEnd, range, size };

    const activeDrag = dragRef.current;
    let liveStart = activeDrag ? { x: activeDrag.startX, v: 0 } : sampleChannel(channels.current.start, prev.start);
    let liveEnd = activeDrag ? { x: activeDrag.endX, v: 0 } : sampleChannel(channels.current.end, prev.end);

    if (range && crossed) {
      // Swap live painted channels across a handle crossing so the stationary physical handle never budges,
      // and snap swapped pressed-ink transitions immediately onto the matching physical handles.
      [liveStart, liveEnd] = [liveEnd, liveStart];
      for (const host of [positionRef.current, endPositionRef.current]) {
        const ink = host?.querySelector('[data-slider-ink]');
        if (ink && typeof ink.getAnimations === 'function') {
          for (const animation of ink.getAnimations()) animation.finish();
        }
      }
    }

    const position = positionRef.current;
    const active = activeRef.current;
    const inactive = inactiveRef.current;
    if (disabled || tier === 'off' || !kind || !position || !active || !inactive) {
      cancelWaapi();
      cancelDrag(true);
      return;
    }

    if (range && (!endPositionRef.current || !inactiveStartRef.current)) {
      cancelWaapi();
      cancelDrag(true);
      return;
    }

    // Continuous pointer drag: keep one rAF loop smoothly following live targets without WAAPI pending stalls.
    if (kind === 'drag') {
      cancelWaapi();
      if (activeDrag) {
        if (range && crossed) {
          activeDrag.startX = liveStart.x;
          activeDrag.endX = liveEnd.x;
        }
        activeDrag.targetStart = fraction;
        activeDrag.targetEnd = targetEnd;
        activeDrag.range = range;
        activeDrag.size = size;
        activeDrag.scale = scale;
        // Re-apply painted pose synchronously before paint so React's style commit never flashes ahead.
        writeDomPose(activeDrag.startX, activeDrag.endX, range, size);
        return;
      }

      const startX = liveStart.x;
      const endX = range ? liveEnd.x : startX;
      if (Math.abs(fraction - startX) < DRAG_SETTLE_EPS && (!range || Math.abs(targetEnd - endX) < DRAG_SETTLE_EPS)) {
        writeDomPose(fraction, targetEnd, range, size);
        return;
      }

      const drag: ActiveDrag = {
        rafId: 0,
        lastTime: performance.now(),
        startX,
        endX,
        targetStart: fraction,
        targetEnd,
        range,
        size,
        scale,
      };
      dragRef.current = drag;
      writeDomPose(startX, endX, range, size);

      const tick = () => {
        if (dragRef.current !== drag) return;
        const now = performance.now();
        const dtSec = Math.max(0, (now - drag.lastTime) / 1000);
        drag.lastTime = now;
        drag.startX = stepDragFollow(drag.startX, drag.targetStart, dtSec, drag.scale);
        if (drag.range) {
          drag.endX = stepDragFollow(drag.endX, drag.targetEnd, dtSec, drag.scale);
        }
        const startDone = Math.abs(drag.targetStart - drag.startX) < DRAG_SETTLE_EPS;
        const endDone = !drag.range || Math.abs(drag.targetEnd - drag.endX) < DRAG_SETTLE_EPS;
        if (startDone && endDone) {
          dragRef.current = null;
          writeDomPose(drag.targetStart, drag.targetEnd, drag.range, drag.size);
          return;
        }
        writeDomPose(drag.startX, drag.endX, drag.range, drag.size);
        drag.rafId = requestAnimationFrame(tick);
      };

      drag.rafId = requestAnimationFrame(tick);
      return;
    }

    // Track clicks (`jump` -> `fastSpatial` spring) and discrete drags (`drag-snap` -> critically damped glide).
    cancelWaapi();
    cancelDrag(true);

    const legMode = kind === 'drag-snap' ? 'glide' : 'spring';
    const railWidth = railRef.current?.getBoundingClientRect().width ?? 0;
    const edgeOverhang = railWidth > 0 ? OVERHANG_PX[size] / railWidth : DEFAULT_EDGE_OVERHANG;
    const startedAt = performance.now();
    if (!range) {
      const leg = solveSliderLeg({
        from: liveStart.x,
        v0: liveStart.v,
        target: fraction,
        lo: 0,
        hi: 1,
        tier,
        scale,
        mode: legMode,
        edgeOverhang,
      });
      if (!leg) return;
      const runs = playSingleChannel(leg, [
        [position, (f) => ({ transform: sliderPose(f, undefined, size).transform })],
        [active, (f) => ({ clipPath: sliderPose(f, undefined, size).active })],
        [inactive, (f) => ({ clipPath: sliderPose(f, undefined, size).inactive })],
      ]);
      animations.current = runs;
      channels.current = { start: { leg, animation: runs[0]!, startedAt }, end: null };
      return;
    }

    const endPosition = endPositionRef.current!;
    const inactiveStart = inactiveStartRef.current!;
    const inverted = liveStart.x > liveEnd.x;
    const { start: startLeg, end: endLeg } = solveRangeLegs({
      start: { from: liveStart.x, v0: liveStart.v, target: fraction },
      end: { from: liveEnd.x, v0: liveEnd.v, target: endFraction },
      tier,
      scale,
      mode: legMode,
      crossed: crossed || inverted,
      edgeOverhang,
    });
    if (!startLeg && !endLeg) return;

    const runs: Animation[] = [];
    let startChannel: ActiveChannel | null = null;
    let endChannel: ActiveChannel | null = null;
    const crossingPath = inverted;

    if (crossingPath) {
      const maxMs = Math.max(startLeg?.durationMs ?? 0, endLeg?.durationMs ?? 0);
      if (startLeg) {
        const handleRuns = playSingleChannel(startLeg, [[position, (f) => ({ transform: `translateX(${f * 100}%)` })]]);
        runs.push(...handleRuns);
        startChannel = { leg: startLeg, animation: handleRuns[0]!, startedAt };
      }
      if (endLeg) {
        const handleRuns = playSingleChannel(endLeg, [
          [endPosition, (f) => ({ transform: `translateX(${f * 100}%)` })],
        ]);
        runs.push(...handleRuns);
        endChannel = { leg: endLeg, animation: handleRuns[0]!, startedAt };
      }
      const trackRuns = playOrderedRangeTracks(
        { inactiveStart, active, inactive },
        (tSec) => (startLeg ? startLeg.paintedAt(tSec) : fraction),
        (tSec) => (endLeg ? endLeg.paintedAt(tSec) : endFraction),
        combinedOffsets(startLeg, endLeg, maxMs),
        maxMs,
        size,
      );
      runs.push(...trackRuns);
    } else if (startLeg && !endLeg) {
      const channelRuns = playSingleChannel(startLeg, [
        [position, (f) => ({ transform: sliderPose(f, endFraction, size).transform })],
        [inactiveStart, (f) => ({ clipPath: sliderPose(f, endFraction, size).inactiveStart })],
        [active, (f) => ({ clipPath: sliderPose(f, endFraction, size).active })],
      ]);
      runs.push(...channelRuns);
      startChannel = { leg: startLeg, animation: channelRuns[0]!, startedAt };
    } else if (!startLeg && endLeg) {
      const channelRuns = playSingleChannel(endLeg, [
        [endPosition, (f) => ({ transform: sliderPose(fraction, f, size).endTransform })],
        [inactive, (f) => ({ clipPath: sliderPose(fraction, f, size).inactive })],
        [active, (f) => ({ clipPath: sliderPose(fraction, f, size).active })],
      ]);
      runs.push(...channelRuns);
      endChannel = { leg: endLeg, animation: channelRuns[0]!, startedAt };
    } else if (startLeg && endLeg) {
      const startRuns = playSingleChannel(startLeg, [
        [position, (f) => ({ transform: sliderPose(f, endFraction, size).transform })],
        [inactiveStart, (f) => ({ clipPath: sliderPose(f, endFraction, size).inactiveStart })],
      ]);
      const endRuns = playSingleChannel(endLeg, [
        [endPosition, (f) => ({ transform: sliderPose(fraction, f, size).endTransform })],
        [inactive, (f) => ({ clipPath: sliderPose(fraction, f, size).inactive })],
      ]);
      const maxMs = Math.max(startLeg.durationMs, endLeg.durationMs);
      const offsets = combinedOffsets(startLeg, endLeg, maxMs);
      const maxSec = maxMs / 1000;
      const activeFrames = offsets.map((offset) => {
        const tSec = offset * maxSec;
        const s = startLeg.paintedAt(tSec);
        const e = Math.max(s, endLeg.paintedAt(tSec));
        return { clipPath: sliderPose(s, e, size).active, offset };
      });
      const activeRun = active.animate(activeFrames, { duration: maxMs, easing: 'linear' });
      runs.push(...startRuns, ...endRuns, activeRun);
      startChannel = { leg: startLeg, animation: startRuns[0]!, startedAt };
      endChannel = { leg: endLeg, animation: endRuns[0]!, startedAt };
    }

    animations.current = runs;
    channels.current = { start: startChannel, end: endChannel };
  }, [fraction, endFraction, disabled, tier, scale, size, cancelWaapi, cancelDrag, writeDomPose]);

  return {
    railRef,
    positionRef,
    endPositionRef,
    activeRef,
    inactiveRef,
    inactiveStartRef,
    armMotion,
    disarmMotion,
    stop,
    cancelMotion,
    pose: sliderPose(fraction, endFraction, size),
  };
}
