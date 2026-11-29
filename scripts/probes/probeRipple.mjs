/**
 * Press-ripple opacity gate (`bun run perf:ripple`).
 *
 * Samples a ripple's computed opacity per frame across a press. Peak must match the ripple
 * opacity token (`--md-sys-ripple-opacity`); a full-strength flash means the fade started from
 * an absolute 1 instead of the underlying token value.
 */

import { withCdpSession } from '../lib/cdpHarness.mjs';
import { withNextFixtureServer } from '../lib/nextServer.mjs';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let failed = false;

await withNextFixtureServer({ label: 'perf:ripple', readyPath: '/' }, async ({ origin }) => {
  await withCdpSession({ width: 1280, height: 900, profilePrefix: 'pp-ripple-' }, async ({ cdp }) => {
    await cdp.send('Runtime.enable');
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `try{localStorage.setItem('picpony_motion','standard')}catch(e){}`,
    });
    await cdp.send('Page.navigate', { url: `${origin}/policy` });
    await sleep(4000);

    const out = await cdp.evaluate(`(async () => {
      const target = document.querySelector('[data-ripple]');
      if (!target) return 'no [data-ripple] on this screen';
      const r = target.getBoundingClientRect();
      const opts = {
        bubbles: true,
        cancelable: true,
        clientX: r.left + r.width / 2,
        clientY: r.top + r.height / 2,
        pointerId: 1,
        isPrimary: true,
        button: 0,
      };
      target.dispatchEvent(new PointerEvent('pointerdown', opts));
      const css = getComputedStyle(document.documentElement).getPropertyValue('--md-sys-ripple-opacity').trim();
      const samples = [];
      const t0 = performance.now();
      await new Promise((done) => {
        const step = () => {
          const el = document.querySelector('.ripple');
          samples.push([Math.round(performance.now() - t0), el ? Number(getComputedStyle(el).opacity).toFixed(3) : 'gone']);
          if (performance.now() - t0 < 700) requestAnimationFrame(step);
          else done();
        };
        requestAnimationFrame(step);
      });
      target.dispatchEvent(new PointerEvent('pointerup', opts));
      return { cssOpacityAtStart: css, samples: samples.filter((_, i) => i % 2 === 0) };
    })()`);

    if (typeof out !== 'object' || out === null) {
      console.error(`FAIL: ${out}`);
      failed = true;
    } else {
      console.log('ripple opacity token:', out.cssOpacityAtStart);
      console.log('ms:opacity  ' + out.samples.map(([t, o]) => `${t}:${o}`).join('  '));
      const nums = out.samples.map(([, o]) => (o === 'gone' ? null : Number(o))).filter((n) => n !== null);
      const peak = nums.length ? Math.max(...nums) : 0;
      const token = Number(out.cssOpacityAtStart);
      console.log('peak opacity:', peak);
      if (!nums.length) {
        console.error('FAIL: no wave was sampled');
        failed = true;
      } else if (!(token > 0)) {
        console.error(`FAIL: could not read the ripple opacity token (got ${JSON.stringify(out.cssOpacityAtStart)})`);
        failed = true;
      } else if (peak > token + 0.005) {
        console.error(`FAIL: the wave peaked at ${peak}, above its token ${out.cssOpacityAtStart}`);
        failed = true;
      } else if (peak < token - 0.02) {
        console.error(`FAIL: the wave peaked at ${peak}, below its token ${out.cssOpacityAtStart}`);
        failed = true;
      }
    }
  });
});

if (failed) process.exitCode = 1;
