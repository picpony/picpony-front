'use client';

import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { HERO_PREVIEW_FALLBACK_MS } from '@/lib/hero/constants';

export type DetailMediaTargetCallback = (surfaceId: string, target: HTMLDivElement | null) => void;
export type DetailMediaReadyCallback = (surfaceId: string, target: HTMLDivElement) => void;

export interface DetailMediaHeroBridgeOptions {
  previewSrc?: string;
  finalSrc: string;
  surfaceId?: string;
  onTargetChange?: DetailMediaTargetCallback;
  onPreviewReady?: DetailMediaReadyCallback;
  onFinalReady?: DetailMediaReadyCallback;
  onPreviewFailed?: (surfaceId: string) => void;
  onMediaUnavailable?: (surfaceId: string) => void;
  /** Runs when preview readiness publishes (e.g. `DetailVideo` updating `paintedSrc`). */
  onPreviewMarkedReady?: () => void;
  /** Runs when final readiness publishes, before preview-fallback gating. */
  onFinalMarkedReady?: () => void;
  /** Runs inside `markPreviewFailed` right after switching the DOM active flag. */
  onBeforePreviewFailed?: () => void;
  /** Runs inside `markFinalFailed` before escalating media unavailability. */
  onFinalMarkedFailed?: () => void;
  /** Runs when `previewSrc` changes, before resetting preview refs. */
  onPreviewSourceChange?: () => void;
  /** Runs when `finalSrc` changes, before resetting final refs. */
  onFinalSourceChange?: () => void;
}

/**
 * Shared Hero readiness and fallback state machine for `DetailImage` and `DetailVideo`.
 *
 * Owns target registration, surface publication deduplication, the `HERO_PREVIEW_FALLBACK_MS`
 * grace timer when a decoded final waits behind an unready preview, and the atomic DOM flag
 * swap (`data-image-detail-hero-active="false"`) before readiness callbacks (see
 * `docs/hero.md#data-and-handoff`).
 */
export function useDetailMediaHeroBridge({
  previewSrc,
  finalSrc,
  surfaceId,
  onTargetChange,
  onPreviewReady,
  onFinalReady,
  onPreviewFailed,
  onMediaUnavailable,
  onPreviewMarkedReady,
  onFinalMarkedReady,
  onBeforePreviewFailed,
  onFinalMarkedFailed,
  onPreviewSourceChange,
  onFinalSourceChange,
}: DetailMediaHeroBridgeOptions) {
  const targetRef = useRef<HTMLDivElement>(null);
  const sourceRef = useRef({ previewSrc, finalSrc });
  const surfaceIdRef = useRef(surfaceId);
  const onPreviewReadyRef = useRef(onPreviewReady);
  const onFinalReadyRef = useRef(onFinalReady);
  const onPreviewFailedRef = useRef(onPreviewFailed);
  const onMediaUnavailableRef = useRef(onMediaUnavailable);
  const onPreviewMarkedReadyRef = useRef(onPreviewMarkedReady);
  const onFinalMarkedReadyRef = useRef(onFinalMarkedReady);
  const onBeforePreviewFailedRef = useRef(onBeforePreviewFailed);
  const onFinalMarkedFailedRef = useRef(onFinalMarkedFailed);
  const onPreviewSourceChangeRef = useRef(onPreviewSourceChange);
  const onFinalSourceChangeRef = useRef(onFinalSourceChange);
  const previewReadyRef = useRef(false);
  const finalReadyRef = useRef(false);
  const previewFailedRef = useRef(false);
  const finalFailedRef = useRef(false);
  const previewFallbackRef = useRef<number | null>(null);
  const publishedPreviewSurfaceRef = useRef<string | null>(null);
  const publishedFinalSurfaceRef = useRef<string | null>(null);

  const publishPreviewReady = useCallback(() => {
    const readySurfaceId = surfaceIdRef.current;
    const target = targetRef.current;
    const callback = onPreviewReadyRef.current;
    if (!readySurfaceId || !target || !callback || publishedPreviewSurfaceRef.current === readySurfaceId) {
      return;
    }
    publishedPreviewSurfaceRef.current = readySurfaceId;
    callback(readySurfaceId, target);
  }, []);

  const publishFinalReady = useCallback(() => {
    const readySurfaceId = surfaceIdRef.current;
    const target = targetRef.current;
    const callback = onFinalReadyRef.current;
    if (!readySurfaceId || !target || !callback || publishedFinalSurfaceRef.current === readySurfaceId) {
      return;
    }
    publishedFinalSurfaceRef.current = readySurfaceId;
    callback(readySurfaceId, target);
  }, []);

  const clearPreviewFallback = useCallback(() => {
    if (previewFallbackRef.current === null) return;
    window.clearTimeout(previewFallbackRef.current);
    previewFallbackRef.current = null;
  }, []);

  const markPreviewReady = useCallback(() => {
    clearPreviewFallback();
    previewReadyRef.current = true;
    publishPreviewReady();
    onPreviewMarkedReadyRef.current?.();
  }, [clearPreviewFallback, publishPreviewReady]);

  /**
   * The preview will never paint: it errored, or it went quiet past the grace
   * timer. The route is told first so `heroActive` drops and the CSS swap puts the
   * *final* layer on top; then paintability is published — or, if neither layer
   * will ever paint, the terminal answer the flight waits for goes out instead.
   *
   * Switch the DOM's layer flag before publishing readiness. The parent callback updates
   * React's matching state, but that commit may be later than the Hero's atomic handoff.
   */
  const markPreviewFailed = useCallback(() => {
    clearPreviewFallback();
    if (previewFailedRef.current) return;
    previewFailedRef.current = true;
    targetRef.current?.setAttribute('data-image-detail-hero-active', 'false');
    onBeforePreviewFailedRef.current?.();
    const failedSurfaceId = surfaceIdRef.current;
    if (failedSurfaceId) onPreviewFailedRef.current?.(failedSurfaceId);
    if (finalReadyRef.current) markPreviewReady();
    else if (finalFailedRef.current && failedSurfaceId) {
      onMediaUnavailableRef.current?.(failedSurfaceId);
    }
  }, [clearPreviewFallback, markPreviewReady]);

  /** Every retry has failed. A paintable preview is still a handoff target, so only escalate
   *  when there is none. */
  const markFinalFailed = useCallback(() => {
    finalFailedRef.current = true;
    onFinalMarkedFailedRef.current?.();
    const failedSurfaceId = surfaceIdRef.current;
    if (!failedSurfaceId || previewReadyRef.current) return;
    onMediaUnavailableRef.current?.(failedSurfaceId);
  }, []);

  const markFinalReady = useCallback(() => {
    const target = targetRef.current;
    if (!target) return;
    finalReadyRef.current = true;
    target.setAttribute('data-image-detail-final-ready', 'true');
    publishFinalReady();
    onFinalMarkedReadyRef.current?.();
    /* A decoded final is enough on its own when there is no preview to wait for, or
       when the one there was has already failed. Otherwise it starts the grace
       timer — gated on both, or a dead preview holds the flight for the full
       timeout while the picture sits decoded underneath it. */
    if (!sourceRef.current.previewSrc || previewFailedRef.current) {
      markPreviewReady();
      return;
    }
    if (previewReadyRef.current || previewFallbackRef.current !== null) return;
    previewFallbackRef.current = window.setTimeout(markPreviewFailed, HERO_PREVIEW_FALLBACK_MS);
  }, [markPreviewFailed, markPreviewReady, publishFinalReady]);

  const resetFinalReady = useCallback(() => {
    finalReadyRef.current = false;
    publishedFinalSurfaceRef.current = null;
    targetRef.current?.removeAttribute('data-image-detail-final-ready');
  }, []);

  const resetFinalFailed = useCallback(() => {
    finalFailedRef.current = false;
  }, []);

  useEffect(() => clearPreviewFallback, [clearPreviewFallback]);

  useLayoutEffect(() => {
    onPreviewReadyRef.current = onPreviewReady;
    onFinalReadyRef.current = onFinalReady;
    onPreviewFailedRef.current = onPreviewFailed;
    onMediaUnavailableRef.current = onMediaUnavailable;
    onPreviewMarkedReadyRef.current = onPreviewMarkedReady;
    onFinalMarkedReadyRef.current = onFinalMarkedReady;
    onBeforePreviewFailedRef.current = onBeforePreviewFailed;
    onFinalMarkedFailedRef.current = onFinalMarkedFailed;
    onPreviewSourceChangeRef.current = onPreviewSourceChange;
    onFinalSourceChangeRef.current = onFinalSourceChange;
  }, [
    onBeforePreviewFailed,
    onFinalMarkedFailed,
    onFinalMarkedReady,
    onFinalReady,
    onFinalSourceChange,
    onMediaUnavailable,
    onPreviewFailed,
    onPreviewMarkedReady,
    onPreviewReady,
    onPreviewSourceChange,
  ]);

  useLayoutEffect(() => {
    const target = targetRef.current;
    const previous = sourceRef.current;
    if (!target) return;

    if (previous.previewSrc !== previewSrc) {
      onPreviewSourceChangeRef.current?.();
      previewReadyRef.current = false;
      previewFailedRef.current = false;
      clearPreviewFallback();
      publishedPreviewSurfaceRef.current = null;
    }
    if (previous.finalSrc !== finalSrc) {
      onFinalSourceChangeRef.current?.();
      finalReadyRef.current = false;
      finalFailedRef.current = false;
      publishedFinalSurfaceRef.current = null;
      target.removeAttribute('data-image-detail-final-ready');
      if (!previewSrc) {
        previewReadyRef.current = false;
        publishedPreviewSurfaceRef.current = null;
      }
    }
    sourceRef.current = { previewSrc, finalSrc };
    if (!previewSrc && finalReadyRef.current) previewReadyRef.current = true;
  }, [clearPreviewFallback, finalSrc, previewSrc]);

  useLayoutEffect(() => {
    surfaceIdRef.current = surfaceId;
    if (!surfaceId) {
      publishedPreviewSurfaceRef.current = null;
      publishedFinalSurfaceRef.current = null;
      return;
    }
    if (previewReadyRef.current) publishPreviewReady();
    if (finalReadyRef.current) publishFinalReady();
  }, [
    finalSrc,
    onFinalReady,
    onMediaUnavailable,
    onPreviewFailed,
    onPreviewReady,
    previewSrc,
    publishFinalReady,
    publishPreviewReady,
    surfaceId,
  ]);

  useLayoutEffect(() => {
    if (!surfaceId || !onTargetChange) return;
    onTargetChange(surfaceId, targetRef.current);
    return () => onTargetChange(surfaceId, null);
  }, [onTargetChange, surfaceId]);

  return {
    targetRef,
    sourceRef,
    finalReadyRef,
    publishFinalReady,
    markPreviewReady,
    markPreviewFailed,
    markFinalReady,
    markFinalFailed,
    resetFinalReady,
    resetFinalFailed,
  };
}
