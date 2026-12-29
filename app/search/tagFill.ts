import { motionTier, scaledMs } from '@/lib/appearance';
import { STAGGER, TRAVEL_PX } from '@/lib/motionTokens';
import { surfaceArrival } from '@/lib/springTiming';

/** A native input cannot animate individual words. Paint a temporary, non-interactive copy
 * over its text slot, keeping the real value, focus and selection available throughout. */
export function animateTagFill(input: HTMLInputElement, { prefix, added }: { prefix: string; added: string[] }) {
  const tier = motionTier();
  if (tier === 'off') return;
  const { spatial, effects } = surfaceArrival('fast', 'feedback');
  if (!added.length || tier === 'reduced') {
    const fade = input.animate([{ opacity: 0.5 }, { opacity: 1 }], effects);
    return () => fade.cancel();
  }

  const style = getComputedStyle(input);
  const left = parseFloat(style.paddingLeft);
  // Replaced form controls may report only their text box through clientWidth.
  const width = input.offsetWidth - left - parseFloat(style.paddingRight);
  const line = document.createElement('span');
  line.setAttribute('aria-hidden', 'true');
  line.className =
    'pointer-events-none absolute inset-y-0 z-1 flex items-center overflow-hidden text-body-l whitespace-pre text-on-surface';
  line.style.left = `${input.offsetLeft + left}px`;
  line.style.width = `${width}px`;
  line.append(prefix);
  const words = added.map((term, index) => {
    const word = document.createElement('span');
    word.textContent = (index ? ', ' : '') + term;
    line.append(word);
    return word;
  });
  input.after(line);
  // A long query should still show what was just added, even with the phone keyboard closed.
  const overflow = line.scrollWidth > line.clientWidth;
  // A fifty-tag group should not wait for the terms outside the text slot to animate.
  const offset = Math.max(0, line.scrollWidth - line.clientWidth);
  const visible = overflow ? words.filter((word) => word.offsetLeft + word.offsetWidth > offset) : words;
  line.scrollLeft = offset;
  const stagger = (index: number) => scaledMs(1000 * Math.min(index * STAGGER.step, STAGGER.max));
  const animations = visible.flatMap((word, index) => {
    const delay = stagger(index);
    return [
      word.animate([{ opacity: 0 }, { opacity: 1 }], { ...effects, delay, fill: 'backwards' }),
      word.animate([{ transform: `translateY(${TRAVEL_PX.small}px)` }, { transform: 'none' }], {
        ...spatial,
        delay,
        fill: 'backwards',
      }),
    ];
  });
  // Crossfade back to the native ellipsis when the field is not focused.
  const duration = spatial.duration + stagger(visible.length - 1);
  if (overflow && document.activeElement !== input) {
    const delay = duration - effects.duration;
    animations.push(line.animate([{ opacity: 1 }, { opacity: 0 }], { ...effects, delay, fill: 'forwards' }));
    animations.push(input.animate([{ opacity: 0 }, { opacity: 1 }], { ...effects, delay, fill: 'backwards' }));
  } else {
    animations.push(input.animate([{ opacity: 0 }, { opacity: 0 }], { duration, fill: 'both' }));
  }
  const clear = () => {
    if (!line.parentNode) return;
    line.remove();
    input.removeEventListener('pointerdown', clear);
    input.removeEventListener('keydown', clear);
    for (const animation of animations) animation.cancel();
  };
  input.addEventListener('pointerdown', clear);
  input.addEventListener('keydown', clear);
  void Promise.all(animations.map((animation) => animation.finished)).then(clear, clear);
  return clear;
}
