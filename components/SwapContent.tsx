'use client';

import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { scaledMs, useMotionScale, useMotionTier } from '@/lib/appearance';
import { HANDOFF_MS, TRAVEL_PX } from '@/lib/motionTokens';
import { springTiming, surfaceArrival } from '@/lib/springTiming';
import { cn } from '@/lib/utils';

/** The side the arriving content comes in from. The departing one leaves towards the opposite. */
export type SwapSide = 'bottom' | 'left';

/** How far the two travel by default, in px — the 8 an entrance takes under the reduced tier. */
const DEFAULT_DISTANCE = TRAVEL_PX.small;

type Pose = { opacity: number; offset: number };

/** Eased progress, including overshoot. Backwards fill releases its value when finished. */
function progress(run: Animation) {
  return run.effect?.getComputedTiming().progress ?? (run.playState === 'finished' ? 1 : 0);
}

interface SwapContentProps {
  /** What the box is showing. A new key is new content: the old one leaves as the new arrives. */
  contentKey: string;
  /** Inactive retained panes update directly, without playing hidden feedback. */
  active?: boolean;
  /**
   * The side the arriving content comes in from; the departing one leaves towards the opposite.
   * `bottom` reads as the content moving up (a row saying something else), `left` as it moving
   * right (a pane turning to the next one).
   */
  side?: SwapSide;
  /**
   * How far the two travel, in px. The default is a row's worth; a pane that is a whole form takes
   * more of one to read as a direction at all rather than as two cross-fades.
   */
  distance?: number;
  className?: string;
  /**
   * One element — the arriving content, always rendered live. A caller whose content re-renders
   * without this component's key changing (a filter chip toggling inside the same sentence) gets
   * its update: the key answers *when the box changes what it shows*, not what it holds.
   */
  children: ReactNode;
}

/**
 * A box that changes what it shows by handing over: what was there leaves in one direction and what
 * replaced it arrives from the other. Compose's `AnimatedContent`, for a box whose height is already
 * right or does not matter — `/search`'s semantic line, whose every state is one 40dp row.
 * `SizeSwap` is the sibling for a box whose *height* is what has to travel.
 *
 * **This component does not touch the height.** The departing element is a copy it holds, because
 * React drops the old node in the commit, and that copy is taken out of the flow (`absolute`) rather
 * than stacked in a cell beside the arriving one: the box is the arriving content's height from the
 * first frame, so a change of height lands in the frame the old content starts leaving, inside
 * movement that is already happening. Stacked, the box would stand at the taller of the two for the
 * length of the change and then settle to the new height — two changes, and in a column whose
 * content is centred each one drags everything on screen with it. `FollowHeight` is the component
 * for a box whose height should travel instead; a 40dp row, whose height is its own, needs neither.
 *
 * The arrival is a small surface's (`surfaceArrival('fast')`), held back by the hand-off; the
 * departure is FastEffects, as every small surface leaves, so the two are never half-transparent
 * through each other: by the time the arrival starts the departing copy is ~90% gone.
 * Nothing plays on mount: a box that arrives on screen is not a box that changed what it shows —
 * which is also what keeps a development mount's double-invoked layout effect from playing an
 * entrance this component never had. Under 关闭 the change is a cut (`scaledMs` reaches 0).
 */
export default function SwapContent({
  contentKey,
  active = true,
  side = 'bottom',
  distance = DEFAULT_DISTANCE,
  className,
  children,
}: SwapContentProps) {
  /* What the box was showing when the key last changed; the departing element is rendered from
     this rather than from the live `children`, which by then has already been replaced. */
  const [shown, setShown] = useState({ key: contentKey, node: children });
  const [leaving, setLeaving] = useState<{ key: string; node: ReactNode } | null>(null);
  const leavingRef = useRef<HTMLDivElement>(null);
  const enteringRef = useRef<HTMLDivElement>(null);
  const poses = useRef(new Map<string, Pose>());
  const tier = useMotionTier('feedback');
  const scale = useMotionScale('feedback');

  /* A change of content is state derived from props, so it is answered during render — React
     re-renders at once and the condition is false on that pass — rather than from an effect, which
     would paint a frame of the old content under the new key. */
  if (shown.key !== contentKey) {
    setLeaving(shown);
    setShown({ key: contentKey, node: children });
  } else if (shown.node !== children) {
    /* Resize and background refresh update the current picture without starting a swap.
       Its eventual departure must use that latest picture, not the one from first mount. */
    setShown({ key: contentKey, node: children });
  }

  useLayoutEffect(() => {
    const previous = poses.current;
    poses.current = new Map();
    if (!leaving) return;
    let alive = true;
    const complete = () => {
      if (!alive) return;
      alive = false;
      setLeaving((current) => (current === leaving ? null : current));
    };
    const enteringNode = enteringRef.current;
    const leavingNode = leavingRef.current;
    if (!active || tier === 'off' || !enteringNode || !leavingNode) {
      queueMicrotask(complete);
      return () => {
        alive = false;
      };
    }
    const { spatial, effects } = surfaceArrival('fast', 'feedback');
    const exit = springTiming('fastEffects', 'feedback');
    const translate = (px: number) => (side === 'bottom' ? `translateY(${px}px)` : `translateX(${-px}px)`);
    const incoming = previous.get(shown.key) ?? { opacity: 0, offset: distance };
    const outgoing = previous.get(leaving.key) ?? { opacity: 1, offset: 0 };
    const at = { delay: previous.size ? 0 : scaledMs(HANDOFF_MS, 'feedback'), fill: 'backwards' as const };
    const fade = enteringNode.animate([{ opacity: incoming.opacity }, { opacity: 1 }], { ...effects, ...at });
    const move = enteringNode.animate([{ transform: translate(incoming.offset) }, { transform: 'none' }], {
      ...spatial,
      ...at,
    });
    const leave = leavingNode.animate(
      [
        { opacity: outgoing.opacity, transform: translate(outgoing.offset) },
        { opacity: 0, transform: translate(-distance) },
      ],
      { ...exit, fill: 'forwards' },
    );
    // The departure is shorter than the arrival. Keep its inert snapshot until the whole
    // handoff finishes so clearing the slot cannot cancel an incoming spring mid-tail.
    const running = [fade, move, leave];
    Promise.all(running.map((animation) => animation.finished)).then(complete, () => {});
    return () => {
      if (alive) {
        // Keys change slots on reversal. Sample both tracks before cancelling, even if React
        // has already detached the outgoing copy. No computed style or layout read is needed.
        const p = progress(leave);
        poses.current.set(leaving.key, {
          opacity: outgoing.opacity * (1 - p),
          offset: outgoing.offset - (distance + outgoing.offset) * p,
        });
        poses.current.set(shown.key, {
          opacity: incoming.opacity + (1 - incoming.opacity) * progress(fade),
          offset: incoming.offset * (1 - progress(move)),
        });
      }
      alive = false;
      for (const animation of running) animation.cancel();
    };
  }, [shown.key, leaving, active, side, distance, tier, scale]);

  return (
    <div className={cn('relative', className)}>
      {leaving && (
        <div
          key={leaving.key}
          ref={leavingRef}
          aria-hidden="true"
          /* Out of the tab order and out of the pointer's way: the copy is a picture of what was
             there, and its controls are unreachable duplicates of the new content's. */
          inert
          /* Out of the flow, so the box's height is the arriving content's from the first frame;
             `top-0` rather than `inset-0` so the copy keeps its own height instead of being
             stretched to the new one's while it leaves. */
          className="pointer-events-none absolute inset-x-0 top-0 min-w-0"
        >
          {leaving.node}
        </div>
      )}
      <div ref={enteringRef} className="min-w-0">
        {children}
      </div>
    </div>
  );
}
