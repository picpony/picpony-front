'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useResource, SKIP } from '@/lib/resource';
import { ponyCatalog, myPonies, ponyConfigs } from '@/lib/desktopPonies/queries';
import { cn, randomId } from '@/lib/utils';
import { entranceMotion, motionScale, subscribeAppearance } from '@/lib/appearance';
import { surfaceArrival } from '@/lib/springTiming';
import { getAppScroller } from '@/lib/appScroller';
import { showToast } from '@/components/Toast';
import { MAX_PONIES, type PonyConfig } from '@/lib/api/desktopPonies';
import { usePonyControls } from './usePonyControls';
import { usePreviewPaused } from './previewPause';
import styles from './PoniesRuntime.module.css';

const BASE_SPEED = 3;
/** How long an emptied frame is kept: the 撤销 under 清空, and a pony put back a moment after it was
    removed, find the engine — and the spots their ponies left — still there. */
const EMPTY_GRACE_MS = 10_000;
/** Frames the content area must hold its size for before the frame is told its new stage. */
const SETTLE_FRAMES = 2;

/**
 * The account's chosen ponies, kept on the page while the selection changes underneath them.
 *
 * Configurations are read **only for ponies not already loaded** and kept once read: choosing a
 * pony costs one `get_pony_configs` for that pony alone, deselecting one costs nothing, and the
 * frame applies either in place. The whole set used to be the read's key, so every change was a
 * read of every chosen pony and a new frame — each pick in /settings sent the others back to
 * random spots, after a moment with none of them on screen.
 *
 * **The frame outlives what covers it and an empty selection.** `paused` (a dialog, a picture, the
 * keyboard) stops the engine where it is and fades the layer; a route change or a flight does not
 * touch it at all. It used to be unmounted for all of them, so every navigation and every dialog
 * dropped the ponies for a second or two and respawned them at random spots. Emptied, it is kept
 * for `EMPTY_GRACE_MS`, so each pony fades out on the engine's own clock instead of being cut with
 * the frame, and an undo brings them back where they stood.
 */
export default function PoniesRuntime({ token, paused }: { token: string; paused: boolean }) {
  const catalog = useResource(ponyCatalog, {});
  const previewPaused = usePreviewPaused();
  const chosen = useResource(myPonies, { token });
  const names = catalog.data?.enabled
    ? (chosen.data ?? []).filter((name) => catalog.data!.ponies.some((p) => p.name === name))
    : [];
  const [loaded, setLoaded] = useState<readonly PonyConfig[]>([]);
  const [merged, setMerged] = useState<readonly PonyConfig[] | undefined>();
  const missing = names.filter((name) => !loaded.some((config) => config.name === name));
  const read = useResource(ponyConfigs, missing.length ? { names: missing } : SKIP);
  if (read.data && read.data !== merged) {
    const fresh = read.data;
    setMerged(fresh);
    setLoaded((previous) => [
      ...previous.filter((config) => !fresh.some((item) => item.name === config.name)),
      ...fresh,
    ]);
  }
  const configs = names.flatMap((name) => loaded.find((config) => config.name === name) ?? []);
  const [held, setHeld] = useState(false);
  if (configs.length > 0 && !held) setHeld(true);
  const empty = configs.length === 0;
  useEffect(() => {
    if (!empty || !held) return;
    const timer = window.setTimeout(() => setHeld(false), EMPTY_GRACE_MS);
    return () => window.clearTimeout(timer);
  }, [empty, held]);
  if (!held) return null;
  return <PonyFrame configs={configs} paused={paused || previewPaused} />;
}

/**
 * The original Browser Ponies engine, running in a disposable sandbox frame over the content area,
 * with one invisible control per pony laid over its sprite for pointer and keyboard.
 *
 * `usePonyControls` keeps only hovered, dragged or keyboard-focused controls positioned. A touch
 * goes through to the page. The sprite supplies its own feedback instead of a rectangular state layer.
 *
 * **The layer lives beside the scroller, in the box the scroller fills** (`main` is `absolute
 * inset-0` in it), and covers it by the stylesheet. Inside the scroller it had to be `fixed` and
 * measured onto the scroller in script, so every frame of a docked drawer run — which resizes the
 * content area — rewrote its box after layout and laid the page out a second time.
 */
function PonyFrame({ configs, paused }: { configs: PonyConfig[]; paused: boolean }) {
  const [host] = useState(() => getAppScroller()?.parentElement ?? null);
  const frame = useRef<HTMLIFrameElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const [channel] = useState(randomId);
  const initialized = useRef(false);
  const warned = useRef(false);
  const [announcement, setAnnouncement] = useState('');
  const current = useRef(configs);
  const sent = useRef('');
  const pausedNow = useRef(paused);
  const stage = useRef<{ width: number; height: number } | null>(null);

  const send = useCallback(
    (type: string, payload: Record<string, unknown> = {}) => {
      frame.current?.contentWindow?.postMessage({ source: 'picpony-companions', channel, type, ...payload }, '*');
    },
    [channel],
  );
  const { controlProps, report } = usePonyControls(layer, configs, paused, send);

  /* **The stage is the layer's box, told to the frame once it settles — the frame is never
     resized for it.** The layer follows the content area by the stylesheet (less the home pill's
     band, so the ponies walk above the pill rather than across it); the frame is the window's size
     under it, and the engine walks the stage it is sent. A sandboxed frame is its own process:
     resized on every frame of a drawer run, as it was, it kept each of the page's frames waiting
     on the frame's new surface — one pony cost the drawer 18 dropped frames in six runs where the
     drawer alone dropped none, and resizing it once at the end still held one frame per run. The
     new stage goes over when the box has held still for `SETTLE_FRAMES` — the end of a drawer run,
     a paused window drag, the band arriving. Until then the ponies ride the leading edge, clipped
     by the area: what they did when the frame was resized every frame, as the engine moves no pony
     on a resize. */
  useEffect(() => {
    const node = layer.current;
    if (!node) return;
    /* `quiet` counts the frames since the area last changed: the rAF below counts one up, and
       the observer — which reports after that frame's layout — sets it back. */
    const run = {
      size: null as { width: number; height: number } | null,
      first: true,
      quiet: 0,
      wait: 0,
    };
    const apply = () => {
      run.wait = 0;
      if (!run.size) return;
      stage.current = run.size;
      run.size = null;
      if (initialized.current) send('stage', stage.current);
    };
    const settle = () => {
      run.quiet += 1;
      if (run.quiet >= SETTLE_FRAMES) apply();
      else run.wait = requestAnimationFrame(settle);
    };
    const observer = new ResizeObserver((entries) => {
      const box = entries[entries.length - 1].contentRect;
      run.size = { width: box.width, height: box.height };
      run.quiet = 0;
      if (run.first) {
        run.first = false;
        apply();
        return;
      }
      if (!run.wait) run.wait = requestAnimationFrame(settle);
    });
    observer.observe(node);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(run.wait);
    };
  }, [send]);

  /* Send only lineup changes. Until the handshake completes, init picks up the latest snapshot. */
  useEffect(() => {
    current.current = configs;
    const key = JSON.stringify(configs.map((config) => config.name));
    if (!initialized.current || key === sent.current) return;
    sent.current = key;
    send('configs', { configs });
  }, [configs, send]);

  useEffect(() => {
    const target = frame.current;
    /* The mascot's bubble, spelled out for a document the tokens cannot reach: its container and
       ink, its corner, level 2 as a filter, and its text role (`body-m`, read off a probe so the
       frame gets the computed font, not the body's larger one). */
    const theme = () => {
      const style = getComputedStyle(document.documentElement);
      const probe = document.createElement('span');
      probe.className = 'text-body-m';
      probe.hidden = true;
      document.body.appendChild(probe);
      const text = getComputedStyle(probe);
      /* Read explicit font longhands instead of `text.font`: Firefox returns `""` for the
         computed `font` shorthand on a hidden element (Gecko Bug 137688). */
      const fontStyle = text.fontStyle;
      const fontWeight = text.fontWeight;
      const fontSize = text.fontSize;
      const lineHeight = text.lineHeight;
      const fontFamily = text.fontFamily;
      const tracking = text.letterSpacing;
      probe.remove();
      return {
        surface: style.getPropertyValue('--md-sys-color-surface-container'),
        ink: style.getPropertyValue('--md-sys-color-on-surface'),
        radius: style.getPropertyValue('--radius-lg'),
        filter: style.getPropertyValue('--md-sys-elevation-filter-2'),
        shadow: style.getPropertyValue('--md-sys-elevation-drop-2'),
        liftedShadow: style.getPropertyValue('--md-sys-elevation-drop-3'),
        fontStyle,
        fontWeight,
        fontSize,
        lineHeight,
        fontFamily,
        tracking,
        ...surfaceArrival('fast', 'ambient'),
        entrance: entranceMotion(),
      };
    };
    const speed = () => BASE_SPEED / (motionScale('ambient') || 1);
    const receive = (event: MessageEvent) => {
      if (event.source !== target?.contentWindow || event.data?.source !== 'picpony-ponies') return;
      if (event.data.type === 'ready') {
        if (initialized.current) return; // the frame answers both its own load and the ping
        initialized.current = true;
        sent.current = JSON.stringify(current.current.map((config) => config.name));
        send('init', {
          configs: current.current,
          speed: speed(),
          theme: theme(),
          paused: pausedNow.current,
          stage: stage.current,
        });
        return;
      }
      if (event.data.channel !== channel) return;
      if (event.data.type === 'error' && !warned.current) {
        warned.current = true;
        showToast('桌面小马暂时无法加载，可在设置中重新选择', 'warning');
      }
      if (event.data.type === 'speech') {
        const { name, text } = event.data;
        if (typeof text === 'string' && current.current.some((config) => config.name === name)) {
          setAnnouncement(text === name ? name : `${name}：${text}`);
        }
        return;
      }
      if (event.data.type !== 'rects' || !Array.isArray(event.data.rects)) return;
      for (const rect of event.data.rects.slice(0, MAX_PONIES)) {
        if (
          typeof rect?.name !== 'string' ||
          ![rect.x, rect.y, rect.width, rect.height].every(Number.isFinite) ||
          rect.width <= 0 ||
          rect.height <= 0
        )
          continue;
        if (!current.current.some((config) => config.name === rect.name)) continue; // a pony that has since left
        report(rect.name, rect);
      }
    };
    window.addEventListener('message', receive);
    const stopTheme = subscribeAppearance(() => send('theme', { theme: theme(), speed: speed() }));
    return () => {
      window.removeEventListener('message', receive);
      stopTheme();
    };
  }, [channel, report, send]);

  useEffect(() => {
    pausedNow.current = paused;
    if (initialized.current) send(paused ? 'pause' : 'resume');
  }, [paused, send]);

  if (!host) return null;
  return createPortal(
    <div
      ref={layer}
      data-desktop-ponies=""
      data-paused={paused || undefined}
      inert={paused || undefined}
      className={cn(styles.layer, 'z-companions')}
    >
      <iframe
        ref={frame}
        title="桌面小马动画"
        src="/companions/ponies-frame"
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        tabIndex={-1}
        aria-hidden="true"
        className={styles.frame}
        onLoad={() => send('ping')}
      />
      <span className="sr-only" role="status">
        {announcement}
      </span>
      {configs.map(({ name }) => (
        <button
          key={name}
          type="button"
          {...controlProps(name)}
          className={cn(
            styles.target,
            'rounded-md focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-offset-surface focus-ring',
          )}
        />
      ))}
    </div>,
    host,
  );
}
