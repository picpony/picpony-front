/**
 * Shared Node module-resolution stubs for Next.js server-only virtual modules (`next/cache`,
 * `next/headers`) used by route-handler unit tests without spawning Next.js.
 */
import { registerHooks } from 'node:module';

const STATE_KEY = Symbol.for('picpony.tests.nextStubs');

function getState() {
  if (!globalThis[STATE_KEY]) {
    globalThis[STATE_KEY] = {
      installed: false,
      revalidateTag: () => {
        throw new Error('Next cache mutation requires an explicit test stub');
      },
      cookies: async () => ({
        get() {
          return undefined;
        },
      }),
    };
  }
  return globalThis[STATE_KEY];
}

const CACHE_MODULE_URL =
  'data:text/javascript,' +
  encodeURIComponent(
    `export function revalidateTag(tag, profile) { return globalThis[Symbol.for('picpony.tests.nextStubs')].revalidateTag(tag, profile); }`,
  );

const HEADERS_MODULE_URL =
  'data:text/javascript,' +
  encodeURIComponent(
    `export async function cookies() { return globalThis[Symbol.for('picpony.tests.nextStubs')].cookies(); }`,
  );

/**
 * Registers module hooks for `next/cache` and `next/headers` (idempotent per process) and configures
 * their stub callbacks. Returns helpers to swap or reset handlers per test.
 */
export function installNextStubs({ revalidateTag, cookies } = {}) {
  const state = getState();
  const initialRevalidate = revalidateTag ?? state.revalidateTag;
  const initialCookies = cookies ?? state.cookies;
  state.revalidateTag = initialRevalidate;
  state.cookies = initialCookies;

  if (!state.installed) {
    registerHooks({
      resolve(specifier, context, next) {
        if (specifier === 'next/cache') return { url: CACHE_MODULE_URL, shortCircuit: true };
        if (specifier === 'next/headers') return { url: HEADERS_MODULE_URL, shortCircuit: true };
        return next(specifier, context);
      },
    });
    state.installed = true;
  }

  return {
    setRevalidateTag(fn) {
      state.revalidateTag = fn;
    },
    setCookies(fn) {
      state.cookies = fn;
    },
    reset() {
      state.revalidateTag = initialRevalidate;
      state.cookies = initialCookies;
    },
  };
}
