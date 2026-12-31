'use client';

import { useState, useEffectEvent, useLayoutEffect, useRef, useCallback } from 'react';
import { MdArrowForward } from 'react-icons/md';
import type { CaptchaChallenge, CaptchaPoint } from '@/lib/types/captcha';
import { CAPTCHA_RETRY_CODES, captchaGet, captchaVerify, isRefusal } from '@/lib/api/picpony';
import { apiErrorMessage, apiErrorStatus, isRetryable } from '@/lib/api/errors';
import { clamp, clamp01, cn } from '@/lib/utils';
import { gsap, spring } from '@/lib/motion';
import { MOTION_SPEED_SCALE, motionTier } from '@/lib/appearance';
import { SPRING_MS } from '@/lib/spring';
import { ICON } from '@/lib/icons';
import Spinner from './Spinner';
import CaptchaArtwork, { type CaptchaArtworkKind } from './CaptchaArtwork';
import { MediaLoadingPlaceholder } from './LoadingIndicator';
import ErrorRetry from './ErrorRetry';

interface SliderCaptchaProps {
  /** Called with the single-use proof the protected request carries as `captcha_proof`. */
  onVerify: (proof: string) => void;
  /** A closing Modal keeps its contents mounted for the exit animation. */
  active: boolean;
  initial?: CaptchaChallenge;
  hint?: string;
}

type SliderStep =
  | { kind: 'loading'; hint?: string; error?: string }
  | { kind: 'decoding' | 'ready'; challenge: CaptchaChallenge; hint?: string; error?: string }
  | { kind: 'dragging'; challenge: CaptchaChallenge }
  | { kind: 'verifying'; challenge: CaptchaChallenge; x: number; trace: CaptchaPoint[] }
  | { kind: 'resetting'; challenge: CaptchaChallenge; error: string }
  | { kind: 'failed'; artwork: Exclude<CaptchaArtworkKind, 'verified'>; title: string; error: string; retry: boolean };

const puzzleWidth = 310;
const puzzleHeight = 155;
const pieceSize = 50;
const maxSliderX = puzzleWidth - pieceSize;
const brokenPicture: SliderStep = {
  kind: 'failed',
  artwork: 'retry',
  title: '验证码加载失败',
  error: '图片无法显示，请重新获取验证码',
  retry: true,
};

function preparePicture(challenge: CaptchaChallenge, hint?: string, error?: string): SliderStep {
  // Empty image sources fire neither load nor error in React.
  if (!challenge?.background || !challenge.piece) return brokenPicture;
  return { kind: 'decoding', challenge, hint, error };
}

/**
 * One fixed-size widget throughout loading, dragging and retry. A server-issued slider is
 * already bound to the challenge cookie: use it as-is rather than requesting another one.
 * Only the handle, fill and piece transforms change per sample; React tracks phase changes.
 */
export default function SliderCaptcha({ onVerify, active, initial, hint }: SliderCaptchaProps) {
  const [step, setStep] = useState<SliderStep>(() =>
    initial ? preparePicture(initial, hint) : { kind: 'loading', hint },
  );
  const submit = useEffectEvent(onVerify);
  const challenge = 'challenge' in step ? step.challenge : undefined;
  const ready = step.kind === 'ready' || step.kind === 'dragging';
  const loading = step.kind === 'loading' || step.kind === 'decoding';
  const verifying = step.kind === 'verifying';
  const failed = step.kind === 'failed';
  const error = 'error' in step ? step.error : undefined;
  const instruction = 'hint' in step ? step.hint : undefined;

  const sliderXRef = useRef(0);
  const sliderBtnRef = useRef<HTMLDivElement>(null);
  const fillRef = useRef<HTMLDivElement>(null);
  const backgroundRef = useRef<HTMLImageElement>(null);
  const pieceRef = useRef<HTMLImageElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const trackRefElement = useRef<HTMLDivElement>(null);
  const cancelReset = useRef<(() => void) | null>(null);
  const drag = useRef<AbortController | null>(null);
  const [layout, setLayout] = useState({
    imageWidth: puzzleWidth,
    imagePieceSize: pieceSize,
    imageMaxX: maxSliderX,
    barWidth: puzzleWidth,
    barButtonWidth: pieceSize,
    barMaxX: maxSliderX,
  });
  const layoutRef = useRef(layout);

  /** Put the knob, its fill and the piece at logical `x` — a style write, no render. */
  const paint = useCallback((x: number) => {
    const { imageMaxX, barMaxX, barButtonWidth, barWidth } = layoutRef.current;
    const knobX = (x / maxSliderX) * barMaxX;
    if (sliderBtnRef.current) sliderBtnRef.current.style.transform = `translateX(${knobX}px)`;
    /* The fill is a full-width pill whose trailing cap rides under the knob's; the
         track clips what lies before its own leading edge. */
    if (fillRef.current) {
      fillRef.current.style.transform = `translateX(${knobX + barButtonWidth - barWidth}px)`;
    }
    if (pieceRef.current) pieceRef.current.style.transform = `translateX(${(x * imageMaxX) / maxSliderX}px)`;
  }, []);

  const measureLayout = useCallback(() => {
    const imageWidth = containerRef.current?.clientWidth || puzzleWidth;
    const barWidth = trackRefElement.current?.clientWidth || puzzleWidth;
    const coarse = typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches;
    const barButtonWidth = Math.min(barWidth, Math.max((barWidth * pieceSize) / puzzleWidth, coarse ? 48 : 0));
    const nextLayout = {
      imageWidth,
      imagePieceSize: (imageWidth * pieceSize) / puzzleWidth,
      imageMaxX: (imageWidth * maxSliderX) / puzzleWidth,
      barWidth,
      barButtonWidth,
      barMaxX: Math.max(1, barWidth - barButtonWidth),
    };

    setLayout((previous) => {
      const changed = Object.keys(nextLayout).some((key) => {
        const field = key as keyof typeof nextLayout;
        return Math.abs(nextLayout[field] - previous[field]) > 0.5;
      });
      return changed ? nextLayout : previous;
    });
  }, []);

  // Re-measure when the retry control gives the track its space back.
  useLayoutEffect(() => {
    if (failed) return;
    measureLayout();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measureLayout);
    if (containerRef.current) observer.observe(containerRef.current);
    if (trackRefElement.current) observer.observe(trackRefElement.current);
    return () => observer.disconnect();
  }, [measureLayout, failed]);

  // A new geometry, or a new piece: repaint the current position into it.
  useLayoutEffect(() => {
    layoutRef.current = layout;
    paint(sliderXRef.current);
  }, [layout, challenge, paint]);

  /** A cancelled drag and a rejected challenge share the same interruptible glide home. */
  const snapBack = useCallback(
    (onComplete?: () => void) => {
      cancelReset.current?.();
      const proxy = { x: sliderXRef.current };
      const rest = () => {
        sliderXRef.current = 0;
        paint(0);
        onComplete?.();
      };
      if (proxy.x <= 0 || motionTier() === 'off') return rest();

      const complete = () => {
        if (cancelReset.current !== cancel) return;
        cancel();
        rest();
      };
      // Bound the refresh even when the animation clock stalls (docs/motion-system.md#animation-watchdogs).
      const timer = window.setTimeout(complete, SPRING_MS.fastSpatial * MOTION_SPEED_SCALE.slow);
      const tween = gsap.to(proxy, {
        x: 0,
        ...spring('fastSpatial'),
        onUpdate: () => {
          sliderXRef.current = proxy.x;
          paint(proxy.x);
        },
        onComplete: complete,
      });
      const cancel = () => {
        window.clearTimeout(timer);
        tween.kill();
        cancelReset.current = null;
      };
      cancelReset.current = cancel;
    },
    [paint],
  );

  useLayoutEffect(() => {
    if (!active) return;
    return () => {
      drag.current?.abort();
      drag.current = null;
      cancelReset.current?.();
    };
  }, [active]);

  // A request belongs to one visible step. Closing the dialog cancels it before the exit animation.
  useLayoutEffect(() => {
    if (!active || (step.kind !== 'loading' && step.kind !== 'verifying')) return;
    const controller = new AbortController();
    const { signal } = controller;
    const run = async () => {
      if (signal.aborted) return;
      let proof: string;
      try {
        if (step.kind === 'loading') {
          const challenge = await captchaGet(signal);
          if (!signal.aborted) setStep(preparePicture(challenge, step.hint, step.error));
          return;
        }
        ({ proof } = await captchaVerify(step.challenge.id, step.x, step.trace, signal));
        if (!proof) throw new Error('未能获取验证结果，请重新验证');
      } catch (err) {
        if (signal.aborted) return;
        const error = apiErrorMessage(err);
        const limited = apiErrorStatus(err) === 429;
        // Only refresh a rejected puzzle, never a rate limit or an unknown outcome.
        if (step.kind === 'verifying' && !limited && isRefusal(err, 'CAPTCHA_MISMATCH', ...CAPTCHA_RETRY_CODES)) {
          setStep({ kind: 'resetting', challenge: step.challenge, error });
          snapBack(() => setStep({ kind: 'loading', error }));
        } else {
          if (step.kind === 'verifying') snapBack();
          setStep({
            kind: 'failed',
            artwork: limited ? 'cooldown' : 'retry',
            title: limited ? '暂时无法验证' : step.kind === 'loading' ? '验证码加载失败' : '验证未完成',
            error,
            retry: isRetryable(err),
          });
        }
        return;
      }
      if (!signal.aborted) submit(proof);
    };
    // Let Strict Mode dispose its first mount without issuing a challenge.
    const start = window.setTimeout(() => void run(), 0);
    return () => {
      controller.abort();
      window.clearTimeout(start);
    };
  }, [active, step, snapBack]);

  const imageLoaded = () => {
    if (!active || step.kind !== 'decoding') return;
    const background = backgroundRef.current;
    const piece = pieceRef.current;
    if (background?.complete && background.naturalWidth && piece?.complete && piece.naturalWidth) {
      setStep({ ...step, kind: 'ready' });
    }
  };

  const imageFailed = () => {
    if (active && step.kind === 'decoding') setStep(brokenPicture);
  };

  const startDrag = useCallback(
    (event: MouseEvent | TouchEvent) => {
      if (!active || step.kind !== 'ready' || drag.current) return;
      if ('button' in event && event.button !== 0) return;
      const start = 'changedTouches' in event ? event.changedTouches[0] : event;
      const bar = trackRefElement.current;
      const button = sliderBtnRef.current;
      if (!start || !bar || !button) return;
      if (event.cancelable) event.preventDefault();
      cancelReset.current?.();

      const { challenge } = step;
      const controller = new AbortController();
      const { signal } = controller;
      drag.current = controller;
      setStep({ kind: 'dragging', challenge });
      const rect = button.getBoundingClientRect();
      const grabRatio = rect.width ? clamp01((start.clientX - rect.left) / rect.width) : 0.5;
      const touchId = 'identifier' in start ? start.identifier : undefined;
      const started = performance.now();
      const trace: CaptchaPoint[] = [{ x: 0, y: 0, t: 0 }];

      const release = () => {
        controller.abort();
        drag.current = null;
      };
      const cancel = () => {
        release();
        setStep({ kind: 'ready', challenge });
        snapBack();
      };
      const pointFor = (e: MouseEvent | TouchEvent) =>
        'changedTouches' in e ? Array.from(e.changedTouches).find((point) => point.identifier === touchId) : e;
      const move = (e: MouseEvent | TouchEvent, final = false) => {
        const point = pointFor(e);
        if (!point) return;
        if (e.cancelable) e.preventDefault();

        // Convert the actual (possibly scaled) track back to the 310 × 155 challenge canvas.
        const bounds = bar.getBoundingClientRect();
        const scale = bar.offsetWidth ? bounds.width / bar.offsetWidth : 1;
        const left = bounds.left + (bar.clientLeft + button.offsetWidth * grabRatio) * scale;
        const travel = Math.max(1, (bar.clientWidth - button.offsetWidth) * scale);
        const x = clamp(((point.clientX - left) / travel) * maxSliderX, 0, maxSliderX);
        sliderXRef.current = x;
        paint(x);

        const sample = {
          x: Math.round(x),
          y: Math.round(point.clientY - start.clientY),
          t: Math.round(performance.now() - started),
        };
        const last = trace[trace.length - 1];
        if (last.x !== sample.x || last.y !== sample.y || last.t !== sample.t) {
          if (trace.length < 150) trace.push(sample);
          else if (final) trace[trace.length - 1] = sample;
        }
        if (!final) return;
        // A tap or a jump with no intervening movement cannot be verified.
        if (x < 5 || trace.length < 3) return cancel();
        release();
        setStep({ kind: 'verifying', challenge, x, trace });
      };
      const stop = (e: MouseEvent | TouchEvent) => move(e, true);
      window.addEventListener('blur', cancel, { signal });
      if (touchId === undefined) {
        document.addEventListener('mousemove', move, { signal });
        document.addEventListener('mouseup', stop, { signal });
      } else {
        document.addEventListener('touchmove', move, { signal, passive: false });
        document.addEventListener('touchend', stop, { signal });
        document.addEventListener(
          'touchcancel',
          (e) => {
            if (!e.changedTouches.length || pointFor(e)) cancel();
          },
          { signal },
        );
      }
    },
    [active, step, paint, snapBack],
  );

  // The native listener can prevent scrolling while the user holds the handle.
  useLayoutEffect(() => {
    const button = sliderBtnRef.current;
    if (!button || !active || !ready) return;
    button.addEventListener('touchstart', startDrag, { passive: false });
    return () => button.removeEventListener('touchstart', startDrag);
  }, [active, ready, startDrag]);

  const retry = () => {
    if (!active) return;
    containerRef.current?.closest<HTMLElement>('[role="dialog"]')?.focus({ preventScroll: true });
    cancelReset.current?.();
    sliderXRef.current = 0;
    paint(0);
    setStep({ kind: 'loading' });
  };

  return (
    /* The puzzle's own width (310 logical pixels, within the 4dp grid's 312), capped
       by whatever the dialog can give on a narrow phone. */
    <div className="flex w-78 max-w-full flex-col items-center gap-4">
      <div
        ref={containerRef}
        aria-busy={loading || verifying || undefined}
        className="relative w-full"
        style={{ aspectRatio: `${puzzleWidth} / ${puzzleHeight}` }}
      >
        {challenge && (
          <div
            key={challenge.id}
            className={cn(
              'relative h-full w-full bg-surface-container-highest rounded-md overflow-hidden',
              loading ? 'opacity-0' : 'animate-fade-in',
            )}
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              ref={backgroundRef}
              src={challenge.background}
              alt="验证码背景"
              className="w-full h-full block"
              draggable={false}
              onLoad={imageLoaded}
              onError={imageFailed}
            />
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              ref={pieceRef}
              src={challenge.piece}
              alt="滑动拼图"
              className="absolute left-0 pointer-events-none drop-shadow-[var(--md-sys-elevation-drop-1)]"
              style={{
                top: `${(challenge.y * layout.imageWidth) / puzzleWidth}px`,
                width: `${layout.imagePieceSize}px`,
                height: `${layout.imagePieceSize}px`,
              }}
              draggable={false}
              onLoad={imageLoaded}
              onError={imageFailed}
            />
            {verifying && (
              <div
                aria-hidden="true"
                className="bg-media-plate text-on-media animate-fade-in absolute inset-0 z-20 flex items-center justify-center"
              >
                <Spinner size="lg" tone="inherit" />
              </div>
            )}
          </div>
        )}
        {failed && <CaptchaArtwork kind={step.artwork} />}
        {loading && (
          <MediaLoadingPlaceholder
            variant="contained"
            size="md"
            paused={!active}
            className="rounded-md bg-surface-container-highest"
          />
        )}
      </div>

      <div
        ref={trackRefElement}
        /* The disabled treatment is on the whole track, not the knob: faded as one group,
           the knob still hides the fill under it — a translucent knob showed the fill
           through it as a stray green disc. */
        className={cn(
          failed && 'hidden',
          'relative w-full h-10 pointer-coarse:h-12 bg-surface-container-highest rounded-full border border-outline-variant touch-none',
          !ready && 'disabled-content',
        )}
      >
        <div className="absolute inset-0 overflow-hidden rounded-full" aria-hidden="true">
          <div ref={fillRef} className="bg-success-container h-full w-full rounded-full" />
        </div>

        <div
          ref={sliderBtnRef}
          className={cn(
            'state-layer absolute -top-px -left-px z-10 flex h-10 pointer-coarse:h-12 items-center justify-center rounded-full border touch-none select-none transition-[color,background-color,border-color] spring-fast-effects',
            step.kind === 'dragging'
              ? 'cursor-grabbing bg-success-fill text-on-fill border-success-fill'
              : 'cursor-grab bg-surface-raised text-on-surface-variant border-outline',
            !ready && 'pointer-events-none',
          )}
          style={{ width: `${layout.barButtonWidth}px` }}
          onMouseDown={(event) => startDrag(event.nativeEvent)}
        >
          <MdArrowForward size={ICON.control} aria-hidden="true" />
        </div>
      </div>
      {failed ? (
        <div role="status" aria-atomic="true" className="w-full">
          <ErrorRetry
            size="inline"
            title={step.title}
            message={step.error}
            onRetry={step.retry ? retry : undefined}
            retryLabel="重新获取验证码"
            entrance={false}
          />
        </div>
      ) : (
        <p
          role="status"
          aria-atomic="true"
          className={cn('text-body-s text-center', error ? 'text-error' : 'text-on-surface-variant')}
        >
          {error ?? (verifying ? '正在验证…' : (instruction ?? (loading ? '正在加载验证码…' : '拖动拼图对齐缺口')))}
        </p>
      )}
    </div>
  );
}
