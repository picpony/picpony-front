/**
 * Does turning a page keep the scroll position? (`bun run net:scroll`)
 *
 * Samples the scroller's height and offset per frame across a page turn and fails if the content
 * ever empties — one empty frame clamps `scrollTop` and undoes the pager's scroll-to-list.
 */

import { withCdpSession } from '../lib/cdpHarness.mjs';
import { withNextFixtureServer } from '../lib/nextServer.mjs';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let failed = false;

await withNextFixtureServer({ label: 'net:scroll', readyPath: '/policy' }, async ({ origin }) => {
  await withCdpSession({ width: 1440, height: 900, profilePrefix: 'picpony-scroll-' }, async ({ cdp }) => {
    /* Motion tier pinned: headless Edge reports `prefers-reduced-motion: reduce`, and the scroll
       animation this measures is gated on it. */
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `try{localStorage.setItem('picpony_motion','standard')}catch(e){}`,
    });
    await cdp.send('Page.navigate', { url: origin });
    await sleep(5000);

    const cardCount = `document.querySelectorAll('[data-image-hero-role="thumbnail"]').length`;
    const scroller = `document.querySelector('.app-scroller')`;
    const banner = `document.querySelector('[data-sidebar-banner]')`;

    const before = await cdp.evaluate(`(() => {
      const s = ${scroller};
      s.scrollTop = 1200;
      return { cards: ${cardCount}, height: s.scrollHeight, top: s.scrollTop, banner: !!${banner} };
    })()`);
    console.log(`before  cards ${before.cards}  scrollHeight ${before.height}  scrollTop ${before.top}`);

    /* Sampled every frame across the turn — one empty frame is enough to clamp the offset. */
    await cdp.evaluate(`(() => {
      window.__samples = [];
      const s = ${scroller};
      const tick = () => {
        window.__samples.push({ cards: ${cardCount}, height: s.scrollHeight, top: s.scrollTop });
        if (window.__samples.length < 90) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
      const next = [...document.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === '下一页');
      if (!next) throw new Error('no 下一页 button found');
      next.click();
      return true;
    })()`);
    await sleep(2500);

    const samples = await cdp.evaluate('window.__samples');
    const minCards = Math.min(...samples.map((s) => s.cards));
    const minHeight = Math.min(...samples.map((s) => s.height));
    const after = samples[samples.length - 1];
    console.log(
      `during  min cards ${minCards}  min scrollHeight ${minHeight}\n` +
        `after   cards ${after.cards}  scrollHeight ${after.height}  scrollTop ${after.top}`,
    );

    if (minCards === 0) {
      console.error('\nFAIL: the grid emptied during the page turn — the scroller will collapse');
      failed = true;
    }
    if (after.cards === 0) {
      console.error('\nFAIL: no cards after the turn');
      failed = true;
    }
    const landing = () =>
      cdp.evaluate(`(() => {
      const s = ${scroller};
      const grid = document.querySelector('[data-tab-pane-active] > [data-pagination-anchor]');
      const inset = grid.getBoundingClientRect().top - s.getBoundingClientRect().top;
      return {
        page: new URLSearchParams(location.search).get('page') ?? '1',
        banner: !!${banner},
        inset: inset - (parseFloat(getComputedStyle(s).scrollPaddingTop) || 0),
      };
    })()`);
    const second = await landing();
    await cdp.evaluate(`(() => {
      ${scroller}.scrollTop = 1200;
      document.querySelector('[data-tab-pane=home-feed] button[aria-label="上一页"]').click();
      return true;
    })()`);
    await sleep(2500);
    const first = await landing();
    for (const [page, result] of [
      [2, second],
      [1, first],
    ]) {
      console.log(`page ${page}: banner ${result.banner}, grid inset ${result.inset}px`);
      if (
        !before.banner ||
        result.page !== String(page) ||
        result.banner !== (page === 1) ||
        Math.abs(result.inset - 8) > 1
      ) {
        console.error(`\nFAIL: expected the banner only on page 1 and an 8px grid inset on page ${page}`);
        failed = true;
      }
    }
    console.log(failed ? '' : '\nthe grid never emptied; the scroller kept its height');
  });
});

if (failed) process.exitCode = 1;
