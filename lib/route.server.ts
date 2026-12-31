import type { BlockFilters } from '@/lib/blockFilters';
import type { MediaMethod } from '@/lib/mediaRoute';
import type { SeasonalThemePublic } from '@/lib/types/site';

/**
 * Inline serialization for the server-read route policy and public rules (`lib/bootstrap.server.ts`):
 * `proxyFetch` awaits the policy on every call, so inlining the SSR snapshot into `<head>` keeps
 * cold-load Derpibooru requests from waiting on a client round trip.
 *
 * Not a preference in `lib/appearance.ts`'s sense — no cookie, no `<html>` attribute, no pre-paint
 * script; appearance preferences belong to the *device* and travel in cookies, while this belongs
 * to the *server* and travels one way. When SSR `/bootstrap` fails, `app/layout.tsx` inlines an
 * empty `api` without `blockFilters`, `blacklist` or `seasonalThemes`, telling `ensureRoutePolicy()`
 * (`lib/route.ts`) and `SettingsSync` to load them on the client without holding any request longer
 * than `POLICY_WAIT_MS`.
 */

/** The API policy fields `lib/route.ts` consumes, plus the public rules every query needs before the
 *  first effect runs — the filter definitions, public image blacklist and seasonal theme states. */
export interface InlineRoutePolicy {
  scheduler?: import('./routePlan').Schedule;
  api: string;
  thirdPartyUrl: string;
  thirdPartyPassApiKey: boolean;
  forceMediaAcceleration: boolean;
  forcedMediaMethod?: MediaMethod | null;
  blockFilters?: BlockFilters;
  blacklist?: number[];
  seasonalThemes?: SeasonalThemePublic[];
}

/**
 * The inline script, with `<` escaped: `JSON.stringify` does not touch `<`, so a value
 * containing `</script>` would end the element — and the policy fields come straight off
 * the wire (the third-party URL is admin-typed), a real path from an editable field into the
 * document. `<` is valid in a JS string literal and inert to the HTML parser. Centralised here
 * so the escape cannot be forgotten.
 */
export function inlineRoutePolicyScript(policy: InlineRoutePolicy): string {
  const json = JSON.stringify(policy).replace(/</g, '\\u003c');
  return `window.__picponyRoutePolicy=${json};`;
}
