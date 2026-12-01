/**
 * **Every detail-page final image is served directly on the visitor's image line, never
 * re-encoded through `/_next/image`.**
 *
 * - For Derpibooru derivatives (`medium`, `large`), the file is already sized on the CDN;
 *   re-encoding it through `/_next/image` measurably softens it and costs server CPU.
 * - For originals (`full`), the user explicitly chose unscaled full quality (and large
 *   originals can exceed the optimizer's 15 MB response body cap).
 * - Animations (`.gif`, `.apng`) and vectors (`.svg`) are not resized by the optimizer either.
 *
 * Keeping one uniform rule ("detail finals bypass the optimizer; still cards and local media
 * use the optimizer") avoids quality drift between dev and production and lets `DetailImage`'s
 * retry ladder operate directly on the visitor's image line.
 */
export function shouldBypassImageOptimization(src?: string): boolean {
  void src;
  return true;
}

/** Whether the detail final layer's first attempt goes through `/_next/image` (always `false`). */
export function isDetailFinalOptimized(src?: string): boolean {
  void src;
  return false;
}
