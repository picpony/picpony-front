/* The phone drawer's swipe (`useDrawerSwipe`, lib/motion.ts) in a real browser: every way a gesture
 * can end hands the panel and the scrim back to their classes and leaves the drawer where React
 * says — a release, a close from elsewhere while the finger is down (Back), a close while a release
 * springs open, a finger that never ends, and `enabled` flipping mid-gesture — and in the 关闭 tier.
 * `lib/motion.ts` is bundled for real with GSAP, its Observer and `@gsap/react`. */
import path from 'node:path';
import { runComponentBrowserTest } from './lib/harness.mjs';

const virtual = {
  // Hold the panel through exit so both GSAP endpoints are inspectable.
  '@/lib/overlay': `exports.useMounted=()=>true;exports.useExitAnimation=()=>true;`,
  '@/lib/appearance': `exports.motionTier=()=>window.__tier||'standard';exports.useMotionTier=()=>window.__tier||'standard';
    exports.motionScale=()=>1;exports.motionRatio=()=>1;exports.scaledMs=x=>x;exports.setMotionScaleListener=()=>{};exports.useEntranceMotion=()=>true;
    exports.MOTION_SPEED_SCALE={fast:0.7,default:1,slow:1.4};exports.CUSTOM_PALETTE='custom';`,
  '@/lib/appScroller': `exports.getAppScroller=()=>null;exports.heroOwnsScreen=()=>false;exports.setHeroBusyCheck=()=>{};`,
  '@/lib/pageTransit': `exports.notifyThemeWipeStart=()=>{};exports.routeTransitActive=()=>false;exports.setThemeWipeGuard=()=>{};`,
  '@/lib/tabIntent': `exports.setTabIntent=()=>{};exports.tabIntent=()=>null;`,
  '@/lib/masonry': `exports.replacedSkeleton=()=>false;`,
  '@/lib/utils': `exports.runWhenIdle=f=>{const t=setTimeout(f,0);return()=>clearTimeout(t)};exports.clamp01=v=>Math.min(1,Math.max(0,v));`,
  '@/lib/tabScroll': `exports.recallTabScroll=()=>undefined;exports.rememberTabScroll=()=>{};exports.tabPanelTop=()=>0;exports.TAB_SHARED_CHROME_PX=64;`,
};

const packages = {
  gsap: 'gsap/dist/gsap.js',
  'gsap/CustomEase': 'gsap/dist/CustomEase.js',
  'gsap/Flip': 'gsap/dist/Flip.js',
  'gsap/Observer': 'gsap/dist/Observer.js',
  '@gsap/react': '@gsap/react/dist/index.js',
};

const entry = `
import React, {useRef, useState} from 'react';
import {createRoot} from 'react-dom/client';
import {flushSync} from 'react-dom';
import {useDrawerSwipe} from '@/lib/motion';
import {useEdgePanelMotion} from '@/components/useEdgePanelMotion';
window.changes = [];
function EdgePanel({axis, open}) {
  const {panelRef, scrimRef} = useEdgePanelMotion(axis, open);
  return <><div ref={scrimRef}/><div ref={panelRef} className="edge" style={{width:288,height:600}}/></>;
}
function App() {
  const drawerRef = useRef(null), scrimRef = useRef(null);
  const [panel, setPanel] = useState(null);
  window.setPanel = (axis, open) => flushSync(() => setPanel({axis,open}));
  const [open, setOpen] = useState(false);
  const [enabled, setEnabled] = useState(true);
  const [showSlider, setShowSlider] = useState(false);
  useDrawerSwipe({drawerRef, scrimRef, open, enabled, onOpenChange: (next) => { window.changes.push(next); setOpen(next); }});
  window.setOpen = (value) => flushSync(() => setOpen(value));
  window.setEnabled = (value) => flushSync(() => setEnabled(value));
  window.setShowSlider = (value) => flushSync(() => setShowSlider(value));
  window.state = () => ({open});
  return <>
    {panel && <EdgePanel key={panel.axis} {...panel}/>}
    <div ref={scrimRef} className={'scrim' + (open ? ' open' : '')} />
    <aside ref={drawerRef} className={'drawer' + (open ? ' open' : '')}>
      drawer
      {showSlider && (
        <div data-no-drawer-swipe="" className="guard" style={{marginTop: 20, padding: 12}}>
          <div data-slider=""><input type="range" min={0} max={2} defaultValue={1} /></div>
        </div>
      )}
    </aside>
  </>;
}
createRoot(document.getElementById('root')).render(<App/>);`;

const html = `<!doctype html><html><body style="margin:0"><style>
  .drawer{position:fixed;top:0;bottom:0;left:0;width:288px;background:#ddd;translate:calc(-100% - 8px) 0;transition:translate 108ms}
  .drawer.open{translate:0 0}
  [data-tier="reduced"] .drawer:not(.open){translate:-8px 0;opacity:0}
  .scrim{position:fixed;inset:0;background:#0005;opacity:0;pointer-events:none;transition:opacity 108ms}
  .scrim.open{opacity:1;pointer-events:auto}
</style><div id="root"></div><script src="/app.js"></script></body></html>`;

await runComponentBrowserTest({
  entry,
  virtual,
  packages,
  ignoreCssAndJson: false,
  html,
  pyScript: path.join(import.meta.dirname, 'drawerSwipe.py'),
  filename: 'drawer-swipe-bundle',
});
