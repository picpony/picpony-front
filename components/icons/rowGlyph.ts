'use client';

import { createContext, useContext, useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
import { glyphMotion } from '@/lib/appearance';

/**
 * A drawer's row tells the glyph inside it whether the row's own destination is the page on screen.
 * A row glyph's gesture belongs to that arrival — the row's 正在打开 has finished and the page is
 * entered — and not to the press that started it; outside a row the context is `null` and the glyph
 * strikes on click, as the app bar's own glyphs do.
 */
export const RowGlyphContext = createContext<boolean | null>(null);

/**
 * A glyph's trigger. `strike` is a ref the glyph keeps pointed at its own gesture starter, and
 * `host` is any node inside the control the glyph belongs to.
 *
 * In a row the gesture starts when the row arrives, and in a layout effect so that it owns the
 * style before the solid-style hook's own effect would snap the glyph solid; a press on the row
 * starts nothing. Outside a row the glyph keeps its click.
 *
 * **The tier gate lives here, once, so every icon inherits it.** `glyphMotion()` is false at 减弱
 * and 关闭, and then neither trigger calls `strike` at all: the glyph arrives in the style its row
 * asks for, without the drumming. The hook still tracks the arrival, so a tier chosen later does
 * not leave it thinking it is somewhere else.
 */
export function useGlyphTrigger(strike: RefObject<() => void>, host: RefObject<Element | null> | null) {
  const row = useContext(RowGlyphContext);
  const arrived = useRef(row === true);

  useLayoutEffect(() => {
    if (row === arrived.current) return;
    arrived.current = row === true;
    if (row === true && host && glyphMotion() && !host.current?.closest('[inert]')) strike.current();
  }, [row, strike, host]);

  useEffect(() => {
    if (row !== null) return;
    const control = host?.current?.closest('a, button');
    if (!control) return;
    const onClick = () => {
      if (control.matches(':disabled, [aria-disabled="true"], [aria-busy="true"]') || control.closest('[inert]'))
        return;
      if (glyphMotion()) strike.current();
    };
    control.addEventListener('click', onClick);
    return () => control.removeEventListener('click', onClick);
  }, [row, host, strike]);
}
