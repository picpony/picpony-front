/**
 * Key code browsers report while an input method editor (IME) is handling a keystroke.
 *
 * Safari fires `compositionend` before `keydown` when confirming or cancelling a Chinese/CJK
 * candidate list, leaving `event.isComposing` false on that `Enter`/`Escape` event while still
 * setting `keyCode === 229` (WebKit bug 165004). Checking both prevents IME candidate keys from
 * closing overlays, cancelling replies, or submitting inputs prematurely.
 */
export const IME_PROCESS_KEY_CODE = 229;

/** Structural keyboard-event shape covering native DOM `KeyboardEvent` and React synthetic events. */
export interface ImeKeyEventLike {
  readonly key?: string;
  readonly isComposing?: boolean;
  readonly keyCode?: number;
  readonly which?: number;
  readonly nativeEvent?: {
    readonly key?: string;
    readonly isComposing?: boolean;
    readonly keyCode?: number;
    readonly which?: number;
  };
}

/** True while an IME owns this keyboard event (`isComposing`, `keyCode === 229`, or `key === 'Process'`). */
export function isImeEvent(event: ImeKeyEventLike): boolean {
  const native = event.nativeEvent;
  if (native) {
    if (
      native.isComposing ||
      native.key === 'Process' ||
      native.keyCode === IME_PROCESS_KEY_CODE ||
      native.which === IME_PROCESS_KEY_CODE
    ) {
      return true;
    }
  }
  return (
    Boolean(event.isComposing) ||
    event.key === 'Process' ||
    event.keyCode === IME_PROCESS_KEY_CODE ||
    event.which === IME_PROCESS_KEY_CODE
  );
}
