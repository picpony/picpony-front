/**
 * Page-turn card visibility gate (`bun run perf:pageturn`).
 *
 * Samples scroll offset, card counts, and in-view card state during forward/backward page turns.
 * Asserts two invariants:
 *   1. Every in-view card paints a shimmer, image, or failure plate (never blank or hidden).
 *   2. Cold-load SSR cards are never hidden after paint by a late entrance cascade.
 */

import { withCdpSession } from '../lib/cdpHarness.mjs';
import { withNextFixtureServer } from '../lib/nextServer.mjs';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let failed = false;

await withNextFixtureServer({ label: 'perf:pageturn', readyPath: '/' }, async ({ origin }) => {
  await withCdpSession({ width: 1440, height: 900, profilePrefix: 'pp-page-' }, async ({ cdp }) => {
    await cdp.send('Runtime.enable');
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `try{localStorage.setItem('picpony_motion','standard')}catch(e){}`,
    });
    await cdp.send('Page.navigate', { url: `${origin}/` });
    /* Short wait: the entrance cascade check runs at the top of the evaluated block. */
    await sleep(900);

    const out = await cdp.evaluate(`(async () => {
      const sc = document.querySelector('[data-image-hero-gallery-scroll]');
      if (!sc) return 'no scroller';

      const cascadeSeen = await (async () => {
        const start = performance.now();
        while (performance.now() - start < 6000) {
          const hit = [...document.querySelectorAll('.image-card')].some((c) => {
            const cs = getComputedStyle(c);
            return cs.visibility === 'hidden' || Number(cs.opacity) <= 0.05;
          });
          if (hit) return true;
          await new Promise((r) => requestAnimationFrame(r));
        }
        return false;
      })();

      await new Promise((r) => setTimeout(r, 3500));
      sc.scrollTop = sc.scrollHeight;
      await new Promise((r) => setTimeout(r, 1600));

      const buttons = [...document.querySelectorAll('button')];
      const pager = buttons.filter((b) => b.closest('nav, [aria-label*="分页"], [role="navigation"]'));
      const next = buttons.find((b) => (b.getAttribute('aria-label') || '').includes('下一页'))
        ?? buttons.find((b) => b.textContent.trim() === '2');
      if (!next) {
        return 'no next control; buttons=' + JSON.stringify(buttons.slice(0, 40).map((b) =>
          (b.getAttribute('aria-label') || b.textContent || '').trim().slice(0, 14)));
      }
      window.__nextLabel = (next.getAttribute('aria-label') || next.textContent || '').trim();
      window.__pagerCount = pager.length;

      const sample = () => {
        const vh = sc.clientHeight;
        const top = sc.getBoundingClientRect().top;
        const cards = [...document.querySelectorAll('.image-card')];
        let inView = 0;
        let shimmering = 0;
        let failedPlate = 0;
        let visible = 0;
        let bare = 0;
        let hidden = 0;
        for (const c of cards) {
          const r = c.getBoundingClientRect();
          if (r.bottom < top || r.top > top + vh) continue;
          inView++;
          const cs = getComputedStyle(c);
          if (cs.visibility === 'hidden' || Number(cs.opacity) <= 0.05) {
            hidden++;
            if (!window.__diag) {
              window.__diag = {
                inline: c.getAttribute('style'),
                opacity: cs.opacity,
                visibility: cs.visibility,
                contentVisibility: cs.contentVisibility,
                cls: c.className,
                parentInline: c.parentElement?.getAttribute('style'),
                parentCls: c.parentElement?.className,
                anim: c.getAnimations ? c.getAnimations().length : -1,
                href: c.querySelector('a[href^="/pic/"]')?.getAttribute('href'),
                at: Math.round(performance.now()),
              };
            }
            continue;
          }
          if (c.querySelector('.skeleton, [class*="skeleton"], [data-loading-placeholder]')) {
            shimmering++;
            continue;
          }
          const img = c.querySelector('img');
          if (!img) {
            failedPlate++;
            continue;
          }
          if (Number(getComputedStyle(img).opacity) > 0.05) visible++;
          else bare++;
        }
        const first = cards[0]?.querySelector('a[href^="/pic/"]')?.getAttribute('href') ?? '-';
        return {
          t: Math.round(performance.now() - t0),
          scrollTop: Math.round(sc.scrollTop),
          h: sc.scrollHeight,
          cards: cards.length,
          inView,
          shimmering,
          plate: failedPlate,
          visible,
          HIDDEN: hidden,
          BARE: bare,
          first,
        };
      };

      const collect = (ms) => new Promise((done) => {
        const rows = [];
        const start = performance.now();
        const step = () => {
          rows.push(sample());
          if (performance.now() - start < ms) requestAnimationFrame(step);
          else done(rows);
        };
        requestAnimationFrame(step);
      });

      const firstHref = () =>
        document.querySelector('.image-card a[href^="/pic/"]')?.getAttribute('href') ?? '-';
      const trace = { url0: location.search || '(none)', first0: firstHref() };

      const t0 = performance.now();
      next.click();
      await new Promise((r) => setTimeout(r, 0));
      const fwd = await collect(2000);

      await new Promise((r) => setTimeout(r, 1200));
      trace.url1 = location.search || '(none)';
      trace.first1 = firstHref();
      sc.scrollTop = sc.scrollHeight;
      await new Promise((r) => setTimeout(r, 700));
      const prev = [...document.querySelectorAll('button')].find((b) =>
        (b.getAttribute('aria-label') || '').includes('上一页'));
      if (!prev) return { error: 'no prev control', fwd: fwd.filter((_, i) => i % 8 === 0) };
      const backFrom = Math.round(sc.scrollTop);
      prev.click();
      const back = await collect(2000);

      trace.diag = window.__diag ?? null;
      trace.url2 = location.search || '(none)';
      trace.first2 = firstHref();
      return {
        cascadeSeen,
        trace,
        backFrom,
        clicked: window.__nextLabel,
        feedRequests: performance.getEntriesByType('resource')
          .map((r) => r.name)
          .filter((n) => n.indexOf('search/images') !== -1 || n.indexOf('%2Fsearch%2Fimages') !== -1)
          .map((n) => {
            const u = decodeURIComponent(n);
            const m = u.match(/[?&]page=(\d+)/);
            return 'page=' + (m ? m[1] : '?');
          }),
        pagerButtons: window.__pagerCount,
        fwd: fwd.filter((_, i) => i % 8 === 0),
        back: back.filter((_, i) => i % 8 === 0),
      };
    })()`);

    if (typeof out !== 'object' || out === null) {
      console.error(`FAIL: page-turn setup failed: ${out}`);
      failed = true;
    } else if (out.error) {
      console.error(`FAIL: page-turn incomplete: ${out.error}`);
      failed = true;
    } else {
      console.log('clicked:', out.clicked, ' pager buttons:', out.pagerButtons);
      console.log('page state:', JSON.stringify(out.trace));
      console.log('cards hidden after a cold paint:', out.cascadeSeen ? 'YES' : 'no');
      console.log('feed requests:', JSON.stringify(out.feedRequests, null, 1));
      for (const [label, rows] of [
        ['fwd', out.fwd],
        ['back', out.back],
      ]) {
        if (!Array.isArray(rows) || !rows.length || typeof rows[0] !== 'object') continue;
        console.log(`\n${label === 'fwd' ? '下一页' : '上一页 (already fetched)'}`);
        console.log('  t(ms)  scrollTop  scrollH  cards  inView  shimmer  plate  visible  HIDDEN   BARE  first');
        for (const r of rows) {
          console.log(
            `  ${String(r.t).padStart(5)}  ${String(r.scrollTop).padStart(9)}  ${String(r.h).padStart(7)}  ${String(r.cards).padStart(5)}  ${String(r.inView).padStart(6)}  ${String(r.shimmering).padStart(7)}  ${String(r.plate).padStart(5)}  ${String(r.visible).padStart(7)}  ${String(r.HIDDEN).padStart(6)}  ${String(r.BARE).padStart(5)}  ${r.first}`,
          );
        }
      }

      let worst = 0;
      for (const rows of [out.fwd, out.back]) {
        if (!Array.isArray(rows) || typeof rows[0] !== 'object') continue;
        for (const r of rows) worst = Math.max(worst, (r.BARE ?? 0) + (r.HIDDEN ?? 0));
      }
      const hiddenAfterPaint = out.cascadeSeen === true;
      if (worst === 0) {
        console.log('\nevery card in view showed a shimmer or a plate; none was blank');
      } else {
        console.error(`\nFAIL: up to ${worst} card(s) in view were blank: no shimmer, no image, no plate`);
      }
      if (hiddenAfterPaint) {
        console.error(
          'FAIL: a card was hidden after the cold load had already painted it. The entrance cascade is' +
            ' running over server-rendered content — check that StaggerGrid still decides readiness' +
            ' once at mount rather than waiting for the motion chunk.',
        );
      }
      failed = worst !== 0 || hiddenAfterPaint;
    }
  });
});

if (failed) process.exitCode = 1;
