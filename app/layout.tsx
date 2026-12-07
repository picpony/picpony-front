import type { Metadata, Viewport } from 'next';
import { Geist, Geist_Mono, Noto_Sans_SC } from 'next/font/google';
import './globals.css';
import { cookies, headers } from 'next/headers';
import AppLayout from '@/components/AppLayout';
import MaintenanceScreen from '@/components/MaintenanceScreen';
import { AuthProvider } from '@/components/AuthModal';
import { ToastContainer } from '@/components/Toast';
import RippleLayer from '@/components/RippleLayer';
import SplashScreen from '@/components/SplashScreen';
import { MediaSizeProvider, SpoilerTagsProvider } from '@/components/SsrMediaProviders';
import ServiceWorker from '@/components/ServiceWorker';
import SettingsSync from '@/components/SettingsSync';
import TagSubscriptionSync from '@/components/subscriptions/TagSubscriptionSync';
import VisitorTracker from '@/components/VisitorTracker';
import { COOKIE_KEYS } from '@/lib/constants';
import { parseDetailImageSize, parseDetailVideoSize, parseGalleryImageSize } from '@/lib/mediaSize';
import { parseSidebarMode } from '@/lib/sidebarMode';
import {
  MOTION_SPEEDS,
  formatMotionCustom,
  motionCustomBootScript,
  motionCustomStyle,
  parseMotionCustom,
  formatMotionEffects,
  motionEffectsAttributes,
  motionEffectsStyle,
  parseMotionEffects,
} from '@/lib/motionPreferences';
import { CUSTOM_PALETTE, PALETTES, SKY_PALETTE, isSkyPhaseId } from '@/lib/generated/themeColors';
import { skyPhaseAtBeijing, skyPhaseEntry, skyPrePaintSchedule } from '@/lib/skyPalette';
import { resolveEffectivePalette, seasonalPrePaintState, type SeasonalPrePaintTuple } from '@/lib/seasonalThemes';
import { deriveCustomThemeCached, paletteBlocksCss, paletteTones } from '@/lib/paletteRule';
import { packTones, parseCustomSpec } from '@/lib/paletteSpec';
import { inlineRoutePolicyScript } from '@/lib/route.server';
import { readSiteBootstrapOnce } from '@/lib/bootstrap.server';

/* Validation lists for the cookie reads below. Spelled out, not imported from
   `lib/appearance` — that module is client-only (it holds hooks), this is a server
   component. The types live there; these three strings are the whole overlap. */
const MOTION_TIERS: readonly string[] = ['off', 'reduced', 'standard', 'custom'];

const geistSans = Geist({
  variable: '--font-geist-sans',
  subsets: ['latin'],
});

const geistMono = Geist_Mono({
  variable: '--font-geist-mono',
  subsets: ['latin'],
});

/* **Windows' Chinese face; everywhere else, the last resort.** Apple, HarmonyOS, Android and
   the Linux desktops ship a Chinese UI face worth using, and `--font-han` in globals.css
   reaches it (by name, or through the generic `sans-serif`, which Chromium resolves per script
   under `lang="zh-CN"`), so there this is requested only for a glyph no system face has.
   Windows' only universal face is Microsoft YaHei, so on Windows this leads and YaHei merely
   fills the moment before a slice arrives. A slice is fetched once and then comes from cache.

   `subsets` is deliberately omitted: Google slices this family by unicode-range, so there
   is nothing valid to request and, with no subset, nothing to preload — hence `preload:
   false`. `swap`: on Windows the swap replaces YaHei's glyphs with these at the same advance
   and inside the same fixed line box, so it redraws shapes and moves nothing; elsewhere it can
   only replace a glyph that had no face at all. Weights pinned rather than the variable axis,
   which for CJK carries every glyph at every weight. */
const notoSansSC = Noto_Sans_SC({
  weight: ['400', '500', '700'],
  variable: '--font-noto-sc',
  display: 'swap',
  preload: false,
  adjustFontFallback: false,
});

export const metadata: Metadata = {
  /* The default is the brand, not 主页: a route without a title of its own used to announce
     itself as the home page (/about, /policy and the 404 all read "主页 - PicPony"). */
  title: {
    template: '%s - PicPony',
    default: 'PicPony',
  },
  applicationName: 'PicPony',
  /* The installed-app icons. An iOS home-screen icon must be opaque — a transparent corner
     is filled black — which the maskable variant is; iOS applies its own mask. */
  icons: {
    icon: [
      { url: '/favicon.ico', sizes: 'any' },
      { url: '/icon-192.png', type: 'image/png', sizes: '192x192' },
    ],
    apple: [{ url: '/icon-maskable-512.png', type: 'image/png', sizes: '512x512' }],
  },
  appleWebApp: {
    capable: true,
    title: 'PicPony',
  },
};

export const viewport: Viewport = {
  // `themeColor` deliberately absent — its absence is the fix. It used to carry two
  // `primary` literals (the app's only unavoidable ones): Next serialises them into a
  // `<meta name="theme-color">` the browser reads before any stylesheet exists, where
  // `var()` resolves to nothing. A static array cannot express eleven palettes, and
  // mutating Next's own tag does not survive a client navigation — so the tag is
  // rendered by hand below, from the cookie, using values `scripts/gen/palette.mjs` generates.
  // `colorScheme` deliberately absent too: Next re-renders its viewport tags on client
  // navigations, and every re-inserted `<meta name="color-scheme">` is a color-scheme change to
  // Blink — a whole-document style recalc (traced: 708 elements / 123ms at 4x CPU in the commit
  // that mounts a hero open's detail route). Rendered by hand below, once, like theme-color.
  /* Paints the shell under the notch and the home indicator; the shell pays the insets back
     on every edge that has one — the top chrome, both sides of the app bar, the drawer and
     the content, the home pill's bottom. */
  viewportFit: 'cover',
  /* The on-screen keyboard resizes the layout viewport instead of sliding over it. The shell
     is a fixed-height document (`body` does not scroll), so under the default the keyboard
     covered the bottom of the shell — the chat composer and the reply box among it. */
  interactiveWidget: 'resizes-content',
};

/** `{ id: [lightPrimary, darkPrimary] }`, for the pre-paint script to index. */
const BUILT_IN_BAR_COLORS = Object.fromEntries(PALETTES.map((p) => [p.id, [p.light.primary, p.dark.primary]]));

/**
 * The eleventh palette, resolved from the spec in the cookie — its seed and its 副色相 (a bare
 * seed, what earlier builds wrote, reads as 自动): the `html[data-palette='custom']` blocks, 多色
 * and 单色, land in the first byte, so a user on a custom colour never sees a frame of the
 * default brand. No client-side equivalent exists — the pre-paint script runs before
 * stylesheets and cannot carry HCT, and by the time `lib/paletteLazy.ts` loads the page has
 * painted several times over.
 *
 * A malformed cookie yields null; the pre-paint script's lookup then falls the
 * stored palette back to `default` (both key off the same `BAR_COLORS` object).
 */
function customPalette(specCookie: string | undefined) {
  const spec = parseCustomSpec(specCookie);
  if (!spec) return null;
  const derived = deriveCustomThemeCached(spec);
  return {
    seed: spec.seed,
    accent: spec.accent === null ? undefined : String(spec.accent),
    css: paletteBlocksCss(CUSTOM_PALETTE, derived),
    /* `[lightPrimary, darkPrimary]` — the shape the pre-paint script indexes with `k?1:0`. */
    bar: [derived.light.primary, derived.dark.primary] as const,
    /* The picker's eleventh tile, for `<html>`: it needs the user's colours while another theme
       is in force, which a token read cannot give. The same packing `applyCustomPalette` writes. */
    tones: packTones(paletteTones(derived)),
  };
}

/* The pre-paint script: the only code before first paint, so the only place a
   preference can be corrected without a flash of the wrong one. The server applied
   all six from cookies; this re-applies from localStorage (the authority) — a user
   who cleared cookies but not storage, or with a stale cookie, gets the right theme.

   **`get()` wraps each read on its own.** One `try` around everything used to include
   `s=localStorage` — and in a browser blocking site data, *touching* localStorage
   throws `SecurityError`, which the catch swallowed, so none of the attributes
   nor the theme-color update were written: such a user got the light default with no
   cookie fallback either. So OS-derived answers are computed first and each stored
   value is an optional refinement of one. `lib/appearance.ts` wraps its reads the
   same way for the same reason.

   `C` doubles as the validation list, which makes the custom palette safe here with
   no derivation: it gains a `custom` key only when this request's cookie carried a
   usable seed, so a stored `custom` with nothing rendered for it falls back to
   `default` rather than selecting a palette no stylesheet answers to — and the shell
   then re-derives it from storage after mount (`recoverCustomPalette`).

   Keys are spelled out because this is a string, not a module — it cannot import
   `LS_KEYS`; they must stay in step with `lib/constants.ts`. */
const prePaint = (
  barColors: Record<string, readonly string[]>,
  seasonalState: readonly SeasonalPrePaintTuple[],
) => `(function(){
var d=document.documentElement,C=${JSON.stringify(barColors)},S=${JSON.stringify(skyPrePaintSchedule())},ST=${JSON.stringify(seasonalState)};
var get=function(k){try{return localStorage.getItem(k)}catch(e){return null}};
var set=function(k,v){try{if(v===null)localStorage.removeItem(k);else localStorage.setItem(k,v)}catch(e){}};
var q=function(m){try{return matchMedia(m).matches}catch(e){return false}};
var rp=get('picpony_palette'),p=rp,k,bc;
if(ST.length){
var L={},i;for(i=0;i<ST.length;i++)L[ST[i][0]]=1;
var cs=get('picpony_palette_custom');
var cm=typeof cs==='string'?/^#[0-9a-f]{6}(?:\\/(analogous|triadic|complement|(\\d{1,3})))?$/i.exec(cs.replace(/^\\s+|\\s+$/g,'')):null;
var hc=!!(cm&&(!cm[2]||Number(cm[2])<360));
var vn=function(x){if(!x||L[x])return null;if(x==='custom')return hc?'custom':null;if(x==='${SKY_PALETTE}')return x;return C[x]?x:null;};
var iso=function(x){var m=/^(\\d{4})-(\\d{2})-(\\d{2})$/.exec(x);if(!m)return '';var dt=new Date(Date.UTC(+m[1],+m[2]-1,+m[3]));return dt.getUTCFullYear()===+m[1]&&dt.getUTCMonth()===+m[2]-1&&dt.getUTCDate()===+m[3]?x:'';};
var pe=function(x){if(/^\\d{1,12}$/.test(x)){var n=+x;if(n>=0&&n<=999999999999)return n;}return 0;};
var fmt=function(o){var ks=Object.keys(o).sort(),out=[],x;for(x=0;x<ks.length;x++){var r=o[ks[x]];if(r&&(r[0]||r[1]||r[2]))out.push(ks[x]+'='+r[0]+'|'+r[1]+'|'+r[2]);}return out.join('~');};
var sn={},rs=get('picpony_seasonal_seen');
if(typeof rs==='string'&&rs.length>0&&rs.length<=512){
var ds=rs.replace(/^\\s+|\\s+$/g,'');
if(ds.indexOf('%')!==-1){try{ds=decodeURIComponent(ds);}catch(e){}}
if(ds.length<=512){
var chunks=ds.split(/[,;~]+/);
for(i=0;i<chunks.length;i++){
var ck=chunks[i];if(!ck)continue;
var eq=ck.indexOf('=');if(eq<=0)continue;
var sid=ck.slice(0,eq).replace(/^\\s+|\\s+$/g,'');if(!L[sid])continue;
var ps=ck.slice(eq+1).split('|');if(ps.length<2||ps.length>3)continue;
var sa=iso(ps[0].replace(/^\\s+|\\s+$/g,'')),sap=pe(ps[1].replace(/^\\s+|\\s+$/g,'')),sre=ps.length===3?pe(ps[2].replace(/^\\s+|\\s+$/g,'')):0;
if(!sa&&!sap&&!sre)continue;
var pv=sn[sid];
sn[sid]=pv?[(sa&&(!pv[0]||sa>pv[0]))?sa:pv[0],Math.max(pv[1],sap),Math.max(pv[2],sre)]:[sa,sap,sre];
}}}
var s0=fmt(sn),rb=get('picpony_palette_before_limited');
var ip=(rp==='custom')?(hc?'custom':'default'):((rp==='${SKY_PALETTE}'||C[rp])?rp:'default');
p=ip;var bl=L[p]?vn(rb):null,ch=!!(!L[p]&&rb);
for(i=0;i<ST.length;i++){
var st=ST[i],id=st[0],ac=!!st[1],ae=st[4],re=st[5],cu=sn[id]||['',0,0];
if(p===id&&(!ac||re>cu[2])){p=bl||'default';bl=null;sn[id]=[cu[0],ac?cu[1]:Math.max(cu[1],ae),Math.max(cu[2],re)];ch=true;}
else if(p!==id){var nr=Math.max(cu[2],re),na=ac?cu[1]:Math.max(cu[1],ae);if(nr!==cu[2]||na!==cu[1]){sn[id]=[cu[0],na,nr];ch=true;}}
}
for(i=0;i<ST.length;i++){
var st2=ST[i];if(!st2[1])continue;
var id2=st2[0],asw=!!st2[2],ast=st2[3],ae2=st2[4],re2=st2[5],cu2=sn[id2]||['',0,0];
if(ae2>cu2[1]||(asw&&ast&&cu2[0]!==ast)){if(!L[p])bl=p;p=id2;sn[id2]=[ast||cu2[0],Math.max(cu2[1],ae2),Math.max(cu2[2],re2)];ch=true;}
}
if(!L[p])bl=null;
var s1=fmt(sn);
if(ch||p!==ip||s1!==s0||(L[p]&&bl!==(rb||null))){
if(rp!==null||p!=='default')set('picpony_palette',p);
set('picpony_palette_before_limited',bl);
set('picpony_seasonal_seen',s1||null);
}}
if(p==='${SKY_PALETTE}'){
var h=new Date().getHours(),sp=S[0];
for(var j=0;j<S.length;j++){if(h>=S[j][0])sp=S[j];}
k=!!sp[2];d.classList.toggle('dark',k);d.dataset.palette=p;d.dataset.skyPhase=sp[1];bc=sp[3];
}else{
if(!C[p])p='default';
var f=get('followSystemPrefersColorScheme');
k=(f===null||f==='true')?q('(prefers-color-scheme:dark)'):get('darkMode')==='true';
d.classList.toggle('dark',k);d.dataset.palette=p;delete d.dataset.skyPhase;bc=C[p][k?1:0];
}
if(get('picpony_palette_hues')==='mono')d.dataset.paletteHues='mono';else delete d.dataset.paletteHues;
if(get('picpony_festive_effects')==='false')d.dataset.festive='off';else delete d.dataset.festive;
if(get('picpony_detail_layout')==='split')d.dataset.detailLayout='split';else delete d.dataset.detailLayout;
if(get('picpony_detail_mobile_step_buttons')==='false')d.dataset.detailMobileStep='off';else delete d.dataset.detailMobileStep;
var m=get('picpony_motion');
if(m!=='off'&&m!=='reduced'&&m!=='standard'&&m!=='custom')m=q('(prefers-reduced-motion:reduce)')?'reduced':'standard';
d.dataset.motion=m;
var v=get('picpony_motion_speed');d.dataset.motionSpeed=(v==='fast'||v==='slow'||v==='custom')?v:'default';
${motionCustomBootScript}
var e=get('picpony_entrance_motion');if(e==='off'||e==='blocking')d.dataset.entrance=e;else delete d.dataset.entrance;
var P=(navigator.userAgentData&&navigator.userAgentData.platform)||navigator.userAgent||'';
if(/Windows/i.test(P))d.dataset.os='windows';else delete d.dataset.os;
try{var t=document.querySelector('meta[name="theme-color"]');
if(t){t.removeAttribute('media');t.setAttribute('content',bc);}}catch(e){}
})();`;

export default async function RootLayout({
  children,
  imageDetail,
}: Readonly<{
  children: React.ReactNode;
  imageDetail: React.ReactNode;
}>) {
  /* Awaited together: the consolidated public bootstrap read is timeout-bounded and cached across
     visitors (one Data Cache entry tagged with status, filter and blacklist tags), and `cookies()`
     already makes this route dynamic, so overlapping costs nothing while serialising puts the
     latencies end to end. */
  const [cookieStore, headerStore, bootstrap] = await Promise.all([cookies(), headers(), readSiteBootstrapOnce()]);
  const { routePolicy, maintenance, seasonalThemes } = bootstrap;
  /* Windows takes a different Chinese face (see the note above `--font-han` in globals.css),
     so the first byte has to know. Chromium states the platform in a default client hint;
     other engines only in the User-Agent. The pre-paint script repeats the test in the
     browser, which is what decides it if a proxy has dropped both headers. */
  const platformHint = headerStore.get('sec-ch-ua-platform');
  const isWindows = platformHint
    ? /windows/i.test(platformHint)
    : /Windows NT/i.test(headerStore.get('user-agent') ?? '');
  /* **Maintenance: the screen for visitors, the app for staff.** The server cannot tell staff
     from a visitor (the session's token lives in the browser), so it goes by the hint the
     client writes from the backend's own answer — see `components/MaintenanceScreen.tsx`,
     which also corrects the hint when it is wrong in either direction. */
  const maintenanceLocked = maintenance.active && cookieStore.get(COOKIE_KEYS.maintenanceStaff)?.value !== '1';
  const sidebarMode = parseSidebarMode(cookieStore.get(COOKIE_KEYS.sidebarCollapsed)?.value);
  const darkMode = cookieStore.get(COOKIE_KEYS.darkMode)?.value === 'true';

  /* Enumerated preferences validated rather than trusted: a cookie is user-editable,
     and an unknown value in `data-motion` would match no rule and silently mean
     "standard" — the one outcome a user who asked for no animation must not get by
     accident. */
  const paletteCookie = cookieStore.get(COOKIE_KEYS.palette)?.value;
  const beforeLimitedCookie = cookieStore.get(COOKIE_KEYS.paletteBeforeLimited)?.value;
  const seasonalSeenCookie = cookieStore.get(COOKIE_KEYS.seasonalSeen)?.value;
  /* The user's own palette, derived here rather than shipped: `lib/paletteRule.ts` is a
     plain module, so the server can run it and put all sixty declarations in `<head>`. */
  const custom = customPalette(cookieStore.get(COOKIE_KEYS.paletteCustom)?.value);
  /* Resolve seasonal auto-switch, admin bulk-apply and restore before `sky`/`custom` handling so
     restoring `sky` (or auto-switching out of `sky`) paints the right phase, scheme and chrome colour on byte 1. */
  const effectivePalette = resolveEffectivePalette({
    storedPalette: paletteCookie,
    storedBefore: beforeLimitedCookie,
    hasValidCustom: custom !== null,
    seen: seasonalSeenCookie,
    themes: seasonalThemes,
  }).palette;
  const builtIn = PALETTES.find((p) => p.id === effectivePalette) ?? PALETTES[0];
  const onSky = effectivePalette === SKY_PALETTE;
  const skyPhaseCookie = cookieStore.get(COOKIE_KEYS.skyPhase)?.value;
  const skyPhase = onSky ? (isSkyPhaseId(skyPhaseCookie) ? skyPhaseEntry(skyPhaseCookie) : skyPhaseAtBeijing()) : null;
  const onCustom = !onSky && effectivePalette === CUSTOM_PALETTE ? custom : null;
  const paletteId = onSky ? SKY_PALETTE : onCustom ? CUSTOM_PALETTE : builtIn.id;
  const effectiveDarkMode = skyPhase ? skyPhase.scheme === 'dark' : darkMode;
  const barColors = custom ? { ...BUILT_IN_BAR_COLORS, [CUSTOM_PALETTE]: custom.bar } : BUILT_IN_BAR_COLORS;
  const seasonalState = seasonalPrePaintState(seasonalThemes);
  const motionCookie = cookieStore.get(COOKIE_KEYS.motion)?.value;
  /* The spoiler tags, so the gallery's covers are in the server's own HTML, not appearing
     after hydration. Bounded and split rather than trusted: it is a cookie reaching a
     per-card comparison on fifty cards, and a hostile one is free. 64 tags × 64 chars
     is far above anything the UI produces. */
  const spoilerCookie = cookieStore.get(COOKIE_KEYS.spoilerTags)?.value ?? '';
  const spoilerTags =
    spoilerCookie.length > 4096
      ? []
      : spoilerCookie
          .split(',')
          .map((tag) => tag.trim().toLowerCase())
          .filter((tag) => tag.length > 0 && tag.length <= 64)
          .slice(0, 64);

  const mediaSizes = {
    gallery: parseGalleryImageSize(cookieStore.get(COOKIE_KEYS.galleryImageSize)?.value),
    detail: parseDetailImageSize(cookieStore.get(COOKIE_KEYS.detailImageSize)?.value),
    detailVideo: parseDetailVideoSize(cookieStore.get(COOKIE_KEYS.detailVideoSize)?.value),
  };
  const motion = MOTION_TIERS.includes(motionCookie ?? '') ? motionCookie! : 'standard';
  const speedCookie = cookieStore.get(COOKIE_KEYS.motionSpeed)?.value;
  const motionSpeed = MOTION_SPEEDS.find((speed) => speed === speedCookie) ?? 'default';
  const motionCustomCookie = cookieStore.get(COOKIE_KEYS.motionCustom)?.value;
  const motionCustom = parseMotionCustom(motionCustomCookie);
  const motionEffectsCookie = cookieStore.get(COOKIE_KEYS.motionEffects)?.value;
  const motionEffects = parseMotionEffects(motionEffectsCookie);
  const entranceTier = motion === 'custom' ? motionEffects.entrance : motion;
  /* 入场动画: only `off` and `blocking` are anything but the default, so a corrupt cookie means
     不阻塞 — the direction a default should fail in for something whose absence is the normal
     state, and the one that holds the page back least. */
  const entranceCookie = cookieStore.get(COOKIE_KEYS.entranceMotion)?.value;
  const entrance = entranceCookie === 'off' || entranceCookie === 'blocking' ? entranceCookie : undefined;
  /* 单色 only on an explicit `mono`: a corrupt cookie means 多色, the default and the CSS's own
     attribute-free state. */
  const mono = cookieStore.get(COOKIE_KEYS.paletteHues)?.value === 'mono';
  /* 节日装饰与飘雪: disabled only on an explicit `false`, so a missing or corrupt cookie keeps
     seasonal decorations enabled by default. */
  const hideFestive = cookieStore.get(COOKIE_KEYS.festiveEffects)?.value === 'false';
  /* 左右分栏 only on an explicit `split`: a corrupt cookie means 上下布局, the default and the
     CSS's own attribute-free state. */
  const splitDetailLayout = cookieStore.get(COOKIE_KEYS.detailLayout)?.value === 'split';
  /* 窄屏详情页左右切换按钮: hidden only on an explicit `false`, so a missing or corrupt cookie
     keeps the default shown state. */
  const hideMobileDetailStep = cookieStore.get(COOKIE_KEYS.detailMobileStepButtons)?.value === 'false';

  return (
    <html
      /* Simplified Chinese, not bare `zh`: it is what picks the Simplified glyph forms and the
         per-script system face (see the font note above), the hyphenation and the voice. */
      lang="zh-CN"
      className={`${geistSans.variable} ${geistMono.variable} ${notoSansSC.variable} h-full antialiased ${effectiveDarkMode ? 'dark' : ''}`}
      data-palette={paletteId}
      data-sky-phase={skyPhase?.id}
      data-palette-seed={custom?.seed}
      data-palette-accent={custom?.accent}
      data-palette-tones={custom?.tones}
      data-palette-hues={mono ? 'mono' : undefined}
      data-festive={hideFestive ? 'off' : undefined}
      data-detail-layout={splitDetailLayout ? 'split' : undefined}
      data-detail-mobile-step={hideMobileDetailStep ? 'off' : undefined}
      data-motion={motion}
      data-motion-speed={motionSpeed}
      data-motion-custom={motionCustomCookie ? formatMotionCustom(motionCustom) : undefined}
      data-motion-effects={motionEffectsCookie ? formatMotionEffects(motionEffects) : undefined}
      {...motionEffectsAttributes(motionEffects)}
      style={{ ...motionCustomStyle(motionCustom), ...motionEffectsStyle(motionEffects) }}
      data-entrance={entrance}
      data-os={isWindows ? 'windows' : undefined}
      /* First-paint chrome rows, for `--app-chrome-bottom` in globals.css (see there). */
      data-chrome-dev-banner={!maintenanceLocked ? '' : undefined}
      data-chrome-maintenance={!maintenanceLocked && maintenance.active ? '' : undefined}
      suppressHydrationWarning
    >
      <head>
        {/* The custom palette's rules, same shape as `app/theme-palettes.css` and the same
            `paletteBlocksCss`, so the two cannot diverge. A `<style>`, not inline properties on
            `<html>`: an inline style beats every selector including
            `html.dark[data-palette='custom']`, which would leave the dark scheme painting the
            light values. The id is what `applyCustomPalette` finds and replaces. */}
        {custom && <style id="palette-custom">{custom.css}</style>}
        {/* No `media`: this reports the scheme the *app* is in, which can differ from the OS's.
            Next's media-keyed tags meant that forcing dark mode on a light desktop left the
            browser chrome painted the light colour. `darkreader-lock` opts out of Dark Reader
            and compatible extensions that otherwise re-invert the app's own M3 palettes. */}
        <meta name="color-scheme" content="light dark" />
        <meta name="darkreader-lock" />
        <meta
          name="theme-color"
          content={
            skyPhase
              ? skyPhase.primary
              : onCustom
                ? onCustom.bar[effectiveDarkMode ? 1 : 0]
                : builtIn[effectiveDarkMode ? 'dark' : 'light'].primary
          }
        />
        {/* Warm the Derpibooru CDN host while the HTML parses. **No `crossOrigin`**: every
            picture here is a plain no-cors `<img>`, a credentialed request, and a connection
            opened in anonymous mode is a different pool that such a request cannot reuse — the
            attribute made the preconnect a socket nothing used. (The optimizer's own fetches are
            the server's, which no browser hint can warm.)

            No font host — `next/font/google` downloads faces at build time and serves them
            from this origin, so neither `fonts.googleapis.com` nor `fonts.gstatic.com` is
            ever contacted; a preconnect to either would open a socket to an unused host. */}
        <link rel="preconnect" href="https://derpicdn.net" />
        {/* The no-JS floor for the motion preference: with scripting off the OS query is all
            there is. Keys on `data-motion='standard'` (not the attribute's absence) — the
            layout renders the attribute unconditionally, defaulting to `standard`, so a
            `:not([data-motion])` rule could never match. "The OS asks for less and nothing
            asks for even less than that." One blunt rule rather than a copy of the tier
            block: without JS there is no hero flight, shared axis or theme wipe to degrade,
            so what is left to stop is the CSS. And no splash or held footer: there is no
            mark to write on and no hold controller without a script, so holding the page or
            footer back would hold it for nothing (also covers engines without `@media
            (scripting: none)` such as Chrome 109–119). */}
        <noscript>
          <style>{`@media (prefers-reduced-motion: reduce){html[data-motion='standard'] *,html[data-motion='standard'] *::before,html[data-motion='standard'] *::after{animation-duration:1ms!important;animation-delay:0ms!important;transition-duration:1ms!important;transition-delay:0ms!important}}.app-splash{display:none!important}.page-chrome[data-page-held]{opacity:1!important;visibility:visible!important}`}</style>
        </noscript>
        {/* `type` spelled out on both: something in the document (Next's SSR stream or, more
            likely, a script-management extension) hands the server HTML a
            `type="text/javascript"` the client render does not produce, and React reports the
            mismatch on every load. Declaring the spec default makes both sides agree. */}
        <script type="text/javascript" dangerouslySetInnerHTML={{ __html: prePaint(barColors, seasonalState) }} />
        {/* The request-line policy and the public rules. A plain inline script, not a prop
            into a client component: it must be in force before the first *effect* in the tree
            runs, and effect order across a tree is not something a layout can promise — a
            script in `<head>` runs before hydration. Always present: when the server's bootstrap
            read fails it carries an empty `api` without `blockFilters`/`blacklist`, telling the
            browser to load the live policy, filter rules and blacklist itself — holding no request
            more than 2s for it (see `lib/bootstrap.server.ts` and `ensureRoutePolicy`). */}
        <script type="text/javascript" dangerouslySetInnerHTML={{ __html: inlineRoutePolicyScript(routePolicy) }} />
      </head>

      {/* **The splash is first in the byte stream** unless 入场动画 is 关闭: its mark writes itself
          on full-screen, and it leaves when the page has loaded (不阻塞, the default) or when the
          mark has landed (阻塞). Either way it lifts by itself at its deadline when the script is
          late — it used to wait for the shell to hydrate, 6–10s on a slow phone and for ever with
          scripting off (`SplashScreen`). Not over the maintenance screen: there is no app behind
          it to enter. */}
      <body className="h-full flex flex-col overflow-hidden">
        {entrance !== 'off' && entranceTier === 'standard' && !maintenanceLocked && <SplashScreen />}
        <MediaSizeProvider value={mediaSizes}>
          <SpoilerTagsProvider value={spoilerTags}>
            <AuthProvider>
              {maintenanceLocked ? (
                /* Neither the page nor the image slot is rendered, so no route starts a read
                   the backend is refusing. */
                <MaintenanceScreen message={maintenance.message} />
              ) : (
                <AppLayout
                  initialSidebarMode={sidebarMode}
                  initialScheme={effectiveDarkMode ? 'dark' : 'light'}
                  initialPalette={paletteId}
                  maintenance={maintenance.active}
                  overlay={imageDetail}
                >
                  {children}
                </AppLayout>
              )}
            </AuthProvider>
          </SpoilerTagsProvider>
        </MediaSizeProvider>
        <ToastContainer />
        <RippleLayer />
        {/* Renders nothing. The worker registers on an idle callback and controls the *next*
            load, never this one. `buildId` versions the worker's caches — a file in `public/`
            cannot read a build-time variable, so it arrives in the registration URL. */}
        <ServiceWorker version={process.env.NEXT_PUBLIC_BUILD_ID ?? 'dev'} />
        {/* Renders nothing: the settings sync, which writes to the account — not under maintenance. */}
        {!maintenanceLocked && <SettingsSync />}
        {/* Renders nothing: the tag-subscription sync, which writes to the account too. */}
        {!maintenanceLocked && <TagSubscriptionSync />}
        {/* Renders nothing: the visit count — production builds only (`lib/visitor.ts`). */}
        <VisitorTracker />
      </body>
    </html>
  );
}
