/** Shared bounds for saved model calls. The Rust route reserves 30 s outside generation,
 * and the proxy and browser each allow another 5 s for their network hop. */
export const MODEL_MAX_TIMEOUT_SECONDS = 180;
export const MODEL_MAX_TIMEOUT_MS = MODEL_MAX_TIMEOUT_SECONDS * 1000;
const ROUTE_OVERHEAD_MS = 30_000;
const HOP_MS = 5_000;

export const MODEL_PROXY_TIMEOUT_MS = MODEL_MAX_TIMEOUT_MS + ROUTE_OVERHEAD_MS + HOP_MS;

export function modelClientTimeoutMs(timeoutMs = MODEL_MAX_TIMEOUT_MS) {
  return timeoutMs + ROUTE_OVERHEAD_MS + 2 * HOP_MS;
}
