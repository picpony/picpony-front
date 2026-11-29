/**
 * Verifies lazily-loaded motion playback (`bun run perf:motion`).
 *
 * Samples four lazy boundaries against a production build: idle chunk warmup, tab indicator glide
 * and pane strip WAAPI animations, the route cross-fade clone, and active WAAPI Reveal elements.
 */

import { withCdpSession } from '../lib/cdpHarness.mjs';
import { withNextFixtureServer } from '../lib/nextServer.mjs';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

await withNextFixtureServer({ label: 'perf:motion', readyPath: '/' }, async ({ origin }) => {
  await withCdpSession({ width: 1280, height: 900, profilePrefix: 'pp-motion-' }, async ({ cdp }) => {
    await cdp.send('Runtime.enable');
    /* Pin standard motion tier and entrance motion: headless Edge reports reduced motion. */
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `try{localStorage.setItem('picpony_motion','standard');localStorage.setItem('picpony_entrance_motion','non-blocking')}catch(e){}`,
    });
    await cdp.send('Page.navigate', { url: `${origin}/` });
    await sleep(4000);

    console.log('\n1. lazy chunks warmed on idle');
    const chunks = await cdp.evaluate(`(() => {
      const inDoc = new Set([...document.querySelectorAll('script[src]')].map((s) => s.src));
      const fetched = performance.getEntriesByType('resource')
        .filter((r) => r.name.indexOf('/_next/static/chunks/') !== -1)
        .map((r) => r.name);
      return {
        inDoc: inDoc.size,
        fetched: fetched.length,
        extra: fetched.filter((n) => !inDoc.has(n)).length,
        tier: document.documentElement.dataset.motion,
        visibility: document.visibilityState,
      };
    })()`);
    console.log('  ', JSON.stringify(chunks));

    console.log('\n2. tab indicator glide and the pane strip (WAAPI)');
    const indicator = await cdp.evaluate(`(async () => {
      const bar = document.querySelector('[role="tablist"][aria-label="首页分区"]');
      if (!bar) return 'no tablist';
      const tabs = [...bar.querySelectorAll('[data-tab]')];
      const pill = bar.querySelector('span[class*="absolute"], span');
      const forum = tabs.find((t) => t.dataset.tab === 'forum');
      if (!forum) return 'no forum tab';
      const before = getComputedStyle(pill).transform;
      forum.click();
      const strip = [...document.querySelectorAll('[data-tab-panel] > [data-tab-pane]')].map((pane) => ({
        pane: pane.dataset.tabPane,
        anims: pane.getAnimations().map((a) => {
          const frame = a.effect.getKeyframes()[0] || {};
          const timing = a.effect.getTiming();
          return {
            props: Object.keys(frame).filter((k) => !['offset', 'easing', 'composite', 'computedOffset'].includes(k)),
            duration: Math.round(timing.duration),
            easing: String(timing.easing).slice(0, 10),
          };
        }),
      }));
      const samples = [];
      await new Promise((done) => {
        let n = 0;
        const step = () => {
          samples.push(getComputedStyle(pill).transform);
          if (++n < 14) requestAnimationFrame(step);
          else done();
        };
        requestAnimationFrame(step);
      });
      const anims = pill.getAnimations().length;
      return { before, distinct: [...new Set(samples)].length, samples: samples.slice(0, 3), last: samples.at(-1), anims, strip };
    })()`);
    console.log('  ', JSON.stringify(indicator));

    console.log('\n3. route cross-fade clone appears on a navigation');
    const clone = await cdp.evaluate(`(async () => {
      const links = [...document.querySelectorAll('a[href="/search"]')];
      const link = links[0];
      if (!link) return 'no /search link';
      const diag = {
        count: links.length,
        inert: links.map((l) => Boolean(l.closest('[inert]'))),
        urlBefore: location.pathname + location.search,
      };
      let seen = 0;
      let frames = 0;
      let max = 0;
      const layer = () => document.querySelector('[data-route-crossfade-layer]');
      link.click();
      const until = performance.now() + 2000;
      await new Promise((done) => {
        const step = () => {
          const l = layer();
          if (l) max = Math.max(max, l.childElementCount);
          if (l && l.childElementCount > 0) seen++;
          frames++;
          if (performance.now() < until) requestAnimationFrame(step);
          else done();
        };
        requestAnimationFrame(step);
      });
      return { ...diag, framesWithClone: seen, of: frames, url: location.pathname + location.search, maxKids: max };
    })()`);
    console.log('  ', JSON.stringify(clone));

    console.log('\n4. Reveal cascade (WAAPI) on an empty state');
    const reveal = await cdp.evaluate(`(() => {
      const found = [...document.querySelectorAll('*')].filter((el) => el.getAnimations().length > 0).length;
      return { animatingElements: found };
    })()`);
    console.log('  ', JSON.stringify(reveal));
  });
});
