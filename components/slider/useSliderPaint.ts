import { useCallback, useLayoutEffect, useRef } from 'react';
import { useMotionScale, useMotionTier } from '@/lib/appearance';
import { sampledTrack } from '@/lib/sampledAnimation';
import { clamp, clamp01 } from '@/lib/utils';
import { sliderPose, type SliderSize } from './paint';
import { solveRangeLegs, solveSliderLeg, type SliderLeg } from './spring';

interface ActiveChannel {
  leg: SliderLeg;
  animation: Animation;
}

function readCurrentTimeMs(animation: Animation): number {
  const time = animation.currentTime;
  if (typeof time === 'number') return Number.isFinite(time) ? time : 0;
  if (time && typeof time === 'object' && 'value' in time) {
    const numeric = Number((time as { value: unknown }).value);
    return Number.isFinite(numeric) ? numeric : 0;
  }
  return 0;
}

function sampleChannel(channel: ActiveChannel | null, fallback: number): { x: number; v: number } {
  if (!channel) return { x: fallback, v: 0 };
  const { leg, animation } = channel;
  const state = animation.playState;
  if (state === 'finished') return { x: leg.target, v: 0 };
  if (state !== 'running' && state !== 'paused') return { x: fallback, v: 0 };
  const tSec = clamp(readCurrentTimeMs(animation) / 1000, 0, leg.durationSec);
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

function playCombinedActiveTrack(
  element: HTMLElement,
  startLeg: SliderLeg,
  endLeg: SliderLeg,
  size: SliderSize,
): Animation {
  const maxMs = Math.max(startLeg.durationMs, endLeg.durationMs);
  const maxSec = maxMs / 1000;
  const offsetSet = new Set<number>([0, 1]);
  for (const sample of startLeg.samples) offsetSet.add(clamp01((sample.offset * startLeg.durationMs) / maxMs));
  for (const sample of endLeg.samples) offsetSet.add(clamp01((sample.offset * endLeg.durationMs) / maxMs));
  const offsets = [...offsetSet].sort((a, b) => a - b);
  const keyframes = offsets.map((offset) => {
    const tSec = offset * maxSec;
    const start = startLeg.paintedAt(tSec);
    const end = Math.max(start, endLeg.paintedAt(tSec));
    return { clipPath: sliderPose(start, end, size).active, offset };
  });
  return element.animate(keyframes, { duration: maxMs, easing: 'linear' });
}

/**
 * Pointer-driven slider paint on `feedback`'s `fastSpatial` spring: animates both track clicks and
 * drags smoothly with velocity continuity and boundary-safe damping (no wall collision or recoil at
 * `0` / `1` or between range handles), while keyboard and external value updates stay immediate.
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
  const lastTarget = useRef<[number, number]>([fraction, endFraction ?? fraction]);
  const motionArmed = useRef(false);
  const tier = useMotionTier('feedback');
  const scale = useMotionScale('feedback');

  const stop = useCallback(() => {
    for (const animation of animations.current) animation.cancel();
    animations.current = [];
    channels.current = { start: null, end: null };
  }, []);

  const armMotion = useCallback(() => {
    motionArmed.current = true;
  }, []);

  const disarmMotion = useCallback(() => {
    motionArmed.current = false;
  }, []);

  const cancelMotion = useCallback(() => {
    motionArmed.current = false;
    stop();
  }, [stop]);

  // Cancel running WAAPI tracks only on unmount so mid-flight retargets can read `currentTime` first.
  useLayoutEffect(() => stop, [stop]);

  useLayoutEffect(() => {
    const armed = motionArmed.current;
    motionArmed.current = false;
    const [prevStart, prevEnd] = lastTarget.current;
    const targetEnd = endFraction ?? fraction;
    const liveStart = sampleChannel(channels.current.start, prevStart);
    const liveEnd = sampleChannel(channels.current.end, prevEnd);
    lastTarget.current = [fraction, targetEnd];

    stop();

    const position = positionRef.current;
    const active = activeRef.current;
    const inactive = inactiveRef.current;
    if (disabled || tier === 'off' || !armed || !position || !active || !inactive) return;

    const range = endFraction !== undefined;
    if (!range) {
      const leg = solveSliderLeg({
        from: liveStart.x,
        v0: liveStart.v,
        target: fraction,
        lo: 0,
        hi: 1,
        tier,
        scale,
      });
      if (!leg) return;
      const runs = playSingleChannel(leg, [
        [position, (f) => ({ transform: sliderPose(f, undefined, size).transform })],
        [active, (f) => ({ clipPath: sliderPose(f, undefined, size).active })],
        [inactive, (f) => ({ clipPath: sliderPose(f, undefined, size).inactive })],
      ]);
      animations.current = runs;
      channels.current = { start: { leg, animation: runs[0]! }, end: null };
      return;
    }

    const endPosition = endPositionRef.current;
    const inactiveStart = inactiveStartRef.current;
    if (!endPosition || !inactiveStart) return;

    const { start: startLeg, end: endLeg } = solveRangeLegs({
      start: { from: liveStart.x, v0: liveStart.v, target: fraction },
      end: { from: liveEnd.x, v0: liveEnd.v, target: endFraction },
      tier,
      scale,
    });
    if (!startLeg && !endLeg) return;

    const runs: Animation[] = [];
    let startChannel: ActiveChannel | null = null;
    let endChannel: ActiveChannel | null = null;

    if (startLeg && !endLeg) {
      const channelRuns = playSingleChannel(startLeg, [
        [position, (f) => ({ transform: sliderPose(f, endFraction, size).transform })],
        [inactiveStart, (f) => ({ clipPath: sliderPose(f, endFraction, size).inactiveStart })],
        [active, (f) => ({ clipPath: sliderPose(f, endFraction, size).active })],
      ]);
      runs.push(...channelRuns);
      startChannel = { leg: startLeg, animation: channelRuns[0]! };
    } else if (!startLeg && endLeg) {
      const channelRuns = playSingleChannel(endLeg, [
        [endPosition, (f) => ({ transform: sliderPose(fraction, f, size).endTransform })],
        [inactive, (f) => ({ clipPath: sliderPose(fraction, f, size).inactive })],
        [active, (f) => ({ clipPath: sliderPose(fraction, f, size).active })],
      ]);
      runs.push(...channelRuns);
      endChannel = { leg: endLeg, animation: channelRuns[0]! };
    } else if (startLeg && endLeg) {
      const startRuns = playSingleChannel(startLeg, [
        [position, (f) => ({ transform: sliderPose(f, endFraction, size).transform })],
        [inactiveStart, (f) => ({ clipPath: sliderPose(f, endFraction, size).inactiveStart })],
      ]);
      const endRuns = playSingleChannel(endLeg, [
        [endPosition, (f) => ({ transform: sliderPose(fraction, f, size).endTransform })],
        [inactive, (f) => ({ clipPath: sliderPose(fraction, f, size).inactive })],
      ]);
      const activeRun = playCombinedActiveTrack(active, startLeg, endLeg, size);
      runs.push(...startRuns, ...endRuns, activeRun);
      startChannel = { leg: startLeg, animation: startRuns[0]! };
      endChannel = { leg: endLeg, animation: endRuns[0]! };
    }

    animations.current = runs;
    channels.current = { start: startChannel, end: endChannel };
  }, [fraction, endFraction, disabled, tier, scale, stop, size]);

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
