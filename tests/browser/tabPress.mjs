/**
 * The press-to-switch contract of a tab row, under real input (`bun run test:tab-press`).
 *
 * A press primes its switch, a finger's lift starts it and the click selects the tab a frame later
 * (`Tabs`, `primeTabTransition`). Runs `next start` (the last build) on a phone viewport at the
 * CPU slowdowns given (default `1 4`), then with a mouse on a 1920 desktop where the strip's
 * window is the column and a faded margin (`columnWindow`), checked mid-run:
 *   `node tests/browser/tabPress.mjs [cpu…]`
 * Exits non-zero on any failure.
 */
import { withCdpSession } from '../../scripts/lib/cdpHarness.mjs';
import { withNextFixtureServer } from '../../scripts/lib/nextServer.mjs';

const CPUS = process.argv
  .slice(2)
  .map(Number)
  .filter((n) => n > 0);
if (CPUS.length === 0) CPUS.push(1, 4);

const WIDTH = 390;
const HEIGHT = 844;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const TAB = '[role="tab"]';
const PILL = 'nav[aria-label="首页导航"]:not([inert]) [role="tab"]';
const VIEWS = '[role="tablist"][aria-label="图库视图"] [role="tab"]';

/* The state at rest, read in the page. */
const STATE = `(() => {
  const panels = [...document.querySelectorAll('[data-page-content] [data-tab-panel]')].map((panel) => {
    const panes = [...panel.querySelectorAll(':scope > [data-tab-pane]')];
    const concealed = (p) => p.hasAttribute('data-tab-pane-done') ||
      (!p.hasAttribute('data-tab-pane-active') && !p.hasAttribute('data-tab-pane-leaving') && !p.hasAttribute('data-tab-pane-entering'));
    const shown = panes.filter((p) => !concealed(p)).map((p) => p.dataset.tabPane);
    const flagged = panes.filter((p) => ['leaving', 'entering', 'done'].some((f) => p.hasAttribute('data-tab-pane-' + f))).map((p) => p.dataset.tabPane);
    const moved = panes.filter((p) => getComputedStyle(p).transform !== 'none' || p.style.clipPath).map((p) => p.dataset.tabPane);
    const edged = !!(panel.style.maskImage || panel.style.marginLeft || panel.style.paddingLeft ||
      panel.style.marginTop || panel.style.paddingTop);
    const capped = Boolean(panel.style.maxHeight || panel.parentElement.style.maxHeight || panel.hasAttribute('data-tab-sizing'));
    const ids = new Set(panes.map((p) => p.id));
    const selected = [...document.querySelectorAll('[role="tab"][aria-selected="true"]')].find((t) => ids.has(t.getAttribute('aria-controls')));
    return { shown, flagged, moved, edged, capped, selected: selected ? selected.dataset.tab : null, hidden: panel.closest('[data-tab-pane]') && !panel.closest('[data-tab-pane]').checkVisibility?.() };
  });
  return {
    panels,
    animations: document.getAnimations().filter((a) => a.id === 'tab-strip' || a.id === 'tab-lean').length,
    axis: document.querySelector('.app-scroller')?.getAttribute('data-axis-running') ?? null,
    scroll: document.querySelector('.app-scroller')?.scrollTop,
    url: location.pathname + location.search,
  };
})()`;

const MID_RUN = `new Promise((resolve) => {
  const started = performance.now();
  const look = () => {
    const strip = document.getAnimations().filter((a) => a.id === 'tab-strip');
    if (strip.length < 2) return performance.now() - started > 2000 ? resolve(null) : requestAnimationFrame(look);
    const arriving = strip[1].effect.getKeyframes()[0].transform;
    const panel = strip[0].effect.target.parentElement;
    const scroller = document.querySelector('.app-scroller');
    resolve({
      travel: Math.abs(parseFloat(arriving.slice(arriving.indexOf('(') + 1))),
      reach: -parseFloat(panel.style.marginLeft || '0'),
      padding: parseFloat(panel.style.paddingLeft || '0'),
      mask: panel.style.maskImage,
      window: panel.getBoundingClientRect().width,
      inner: scroller.clientWidth,
    });
  };
  look();
})`;

/* Read both the layout range and the painted edge: opacity alone can hide a jump. */
const PAGE_END = `(() => {
  const main = document.querySelector('main.app-scroller');
  const footer = main.querySelector('footer.site-footer');
  const style = getComputedStyle(footer);
  return {
    height: main.scrollHeight, view: main.clientHeight,
    scroll: main.scrollTop,
    top: footer.getBoundingClientRect().top,
    bottom: footer.getBoundingClientRect().bottom - main.getBoundingClientRect().bottom,
    shown: style.visibility === 'visible' && +style.opacity === 1,
    primed: !!main.querySelector('[data-tab-primed]'),
  };
})()`;

const playingPanel = (button) => `new Promise((resolve) => {
  const until = performance.now() + 2000;
  const panel = document.querySelector('[data-page-content] [data-tab-panel]');
  const scroller = document.querySelector('.app-scroller');
  const target = ${button ? `panel.querySelector(${JSON.stringify(button)})` : 'panel'};
  const look = () => {
    const retry = () => performance.now() < until ? requestAnimationFrame(look) : resolve(null);
    const strip = panel.getAnimations({ subtree: true }).filter((a) => a.id === 'tab-strip');
    const playing = () => strip.every((a) => a.playState === 'running' && a.currentTime > 0);
    if (!target || strip.length !== 2 || !playing()) return retry();
    const r = target.getBoundingClientRect();
    const v = scroller.getBoundingClientRect();
    const x = (r.left + r.right) / 2;
    const y = (Math.max(r.top, v.top) + Math.min(r.bottom, v.bottom)) / 2;
    // A leaving pane is still painted, but inert. For a pan, wait until the pointer
    // can actually land on the moving, selected pane rather than the strip window.
    if (target === panel) {
      const pane = document.elementFromPoint(x, y)?.closest('[data-tab-pane]');
      if (pane?.parentElement !== panel || pane.inert || !pane.hasAttribute('data-tab-pane-entering')) return retry();
      if (!panel.querySelector(':scope > [data-tab-pane-leaving][inert]')) return retry();
    } else {
      const pane = target.closest('[data-tab-pane]');
      const dx = new DOMMatrixReadOnly(getComputedStyle(pane).transform).m41;
      if (Math.abs(dx) > r.width / 4 || !target.contains(document.elementFromPoint(x, y))) return retry();
    }
    const top = scroller.scrollTop;
    const at = strip[0].currentTime;
    const finished = Promise.all(strip.map((a) => a.finished)).then(() => true, () => false);
    const listeners = new AbortController();
    const options = { passive: true, signal: listeners.signal };
    const events = {};
    let overlap = 0;
    for (const type of ['pointerdown', 'pointerup']) target.addEventListener(type, (event) => {
      const pane = event.target.closest('[data-tab-pane]');
      if (pane) events[type] = getComputedStyle(pane).transform === 'none' ? 'at rest' : 'moving';
    }, options);
    scroller.addEventListener('scroll', () => {
      if (events.pointerdown && playing() && strip[0].currentTime > at) overlap = Math.max(overlap, scroller.scrollTop - top);
    }, options);
    window.__tabInputResult = async () => {
      listeners.abort();
      delete window.__tabInputResult;
      const delta = scroller.scrollTop - top;
      const landed = await Promise.race([finished, new Promise((done) => setTimeout(() => done(false), 2000))]);
      return { ...events, overlap, delta, landed };
    };
    resolve({ x, y });
  };
  look();
})`;

await withNextFixtureServer({ label: 'test:tab-press', readyPath: '/policy' }, async ({ origin }) => {
  await withCdpSession(
    {
      width: WIDTH,
      height: HEIGHT,
      deviceScaleFactor: 2,
      mobile: true,
      touch: true,
      disableGpu: false,
      profilePrefix: 'picpony-tabpress-',
    },
    async ({ cdp }) => {
      const send = (method, params) => cdp.send(method, params);
      const evaluate = (expression) => cdp.evaluate(expression);

      await send('Page.addScriptToEvaluateOnNewDocument', {
        source: `try{localStorage.setItem('picpony_motion','standard')}catch(e){}`,
      });

      const failures = [];
      function check(label, state, expect = {}) {
        const problems = [];
        if (!state) problems.push('no state');
        else {
          if (state.animations) problems.push(`${state.animations} tab animation(s) still running`);
          if (state.axis) problems.push(`the scroller is still the strip's window (${state.axis})`);
          for (const panel of state.panels) {
            if (panel.hidden) continue;
            if (panel.shown.length !== 1) problems.push(`panel shows ${JSON.stringify(panel.shown)}`);
            if (panel.flagged.length) problems.push(`motion flags left on ${panel.flagged.join(', ')}`);
            if (panel.moved.length) problems.push(`transform or clip left on ${panel.moved.join(', ')}`);
            if (panel.edged) problems.push("the window's widened box or mask left on the panel");
            if (panel.capped) problems.push('a temporary tab sizing rule survived settlement');
            if (panel.selected !== null && panel.shown[0] !== panel.selected)
              problems.push(`shows ${panel.shown[0]} under selected ${panel.selected}`);
          }
          if (expect.selected && !state.panels.some((p) => p.selected === expect.selected))
            problems.push(`${expect.selected} is not selected`);
          if (expect.url && state.url !== expect.url) problems.push(`address ${state.url}, expected ${expect.url}`);
          if (
            expect.scroll !== undefined &&
            (!Number.isFinite(state.scroll) || Math.abs(state.scroll - expect.scroll) > 1)
          )
            problems.push(`scroll offset ${state.scroll}, expected ${expect.scroll}`);
        }
        console.log(
          `${problems.length ? 'FAIL' : ' ok '}  ${label}${problems.length ? ` — ${problems.join('; ')}` : ''}`,
        );
        if (problems.length) failures.push(`${label}: ${problems.join('; ')}`);
      }

      const boxOf = (selector, label) =>
        evaluate(`(() => {
          const tab = [...document.querySelectorAll(${JSON.stringify(selector)})].find((t) => t.textContent.includes(${JSON.stringify(label)}));
          if (!tab) return null;
          const r = tab.getBoundingClientRect();
          return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        })()`);

      const toTop = async () => {
        await evaluate(
          `(() => { const s = document.querySelector('.app-scroller'); if (s && s.scrollTop > 0) s.scrollTop = 0; return true; })()`,
        );
        await sleep(150);
      };

      async function touchAt(box, { hold = 90, move = null } = {}) {
        const down = send('Input.dispatchTouchEvent', {
          type: 'touchStart',
          touchPoints: [{ x: box.x, y: box.y }],
        });
        if (move) {
          await sleep(30);
          for (let i = 1; i <= 6; i += 1) {
            await send('Input.dispatchTouchEvent', {
              type: 'touchMove',
              touchPoints: [{ x: box.x + (move.x * i) / 6, y: box.y + (move.y * i) / 6 }],
            });
            await sleep(16);
          }
        } else {
          await sleep(hold);
        }
        await down;
        await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      }

      async function touch(selector, label, options) {
        const box = await boxOf(selector, label);
        if (!box) throw new Error(`no tab ${label}`);
        await touchAt(box, options);
      }

      async function mouseAt(box, { hold = 90 } = {}) {
        await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x, y: box.y });
        await send('Input.dispatchMouseEvent', {
          type: 'mousePressed',
          x: box.x,
          y: box.y,
          button: 'left',
          clickCount: 1,
        });
        await sleep(hold);
        await send('Input.dispatchMouseEvent', {
          type: 'mouseReleased',
          x: box.x,
          y: box.y,
          button: 'left',
          clickCount: 1,
        });
      }

      async function mouse(selector, label, options) {
        const box = await boxOf(selector, label);
        if (!box) throw new Error(`no tab ${label}`);
        await mouseAt(box, options);
      }

      // On a throttled phone the URL can update well before the pane commit. Wait for
      // observable readiness, never repeat the input or accept a permanently held pane.
      const waitForPane = (condition, timeout = 5000) =>
        evaluate(`new Promise((resolve, reject) => {
          const until = performance.now() + ${timeout};
          const look = () => {
            if (${condition}) return resolve(true);
            if (performance.now() >= until) return reject(new Error('Pane did not settle: ' + JSON.stringify(${STATE})));
            requestAnimationFrame(look);
          };
          look();
        })`);

      const settle = async (ms = 1500) => {
        await sleep(ms);
        await waitForPane(
          `!document.querySelector('[data-axis-running], [data-tab-pane-entering], [data-tab-pane-leaving], [data-tab-pane-done]')`,
        );
        return evaluate(STATE);
      };

      const scrollTop = () => evaluate(`document.querySelector('.app-scroller')?.scrollTop ?? 0`);

      async function inputDuringSwitch(switchTab, kind) {
        // Slow only the current transition. CDP’s global playback rate permanently skews
        // document.timeline against performance.now(), so a later reversal can be scheduled
        // in the future even after the rate goes back to 1. Leave both clocks untouched.
        await evaluate(`(() => {
          const slowed = new Set();
          let frame;
          const slow = () => {
            for (const animation of document.getAnimations()) {
              if (!['tab-strip', 'tab-lean', 'tab-follower'].includes(animation.id)) continue;
              if (animation.playState !== 'running' || slowed.has(animation)) continue;
              slowed.add(animation);
              animation.updatePlaybackRate(0.2);
            }
            frame = requestAnimationFrame(slow);
          };
          window.__restoreTabRate = () => {
            cancelAnimationFrame(frame);
            for (const animation of slowed) {
              if (animation.playState === 'running') animation.updatePlaybackRate(1);
            }
            delete window.__restoreTabRate;
          };
          slow();
        })()`);
        let point;
        try {
          await switchTab();
          point = await evaluate(playingPanel(kind === 'pan' ? null : `${VIEWS}[data-tab="home-discussed"]`));
          if (point) {
            if (kind === 'pan') await touchAt(point, { move: { x: 0, y: -160 } });
            else if (kind === 'tap') await touchAt(point, { hold: 5 });
            else await mouseAt(point, { hold: 5 });
          }
        } finally {
          await evaluate('window.__restoreTabRate()');
        }
        const result = point && (await evaluate('window.__tabInputResult()'));
        const ok =
          result &&
          (kind === 'pan'
            ? result.pointerdown === 'moving' && result.overlap > 8 && result.landed
            : kind === 'tap'
              ? result.pointerdown === 'moving' && result.pointerup === 'at rest'
              : result.pointerdown === 'at rest');
        const label =
          kind === 'pan'
            ? 'a vertical touch scroll leaves the playing strip uninterrupted'
            : `the arriving gallery button receives a ${kind} with its pane at rest`;
        const detail = result ? JSON.stringify(result) : 'no playing strip with a reachable target';
        console.log(`${ok ? ' ok ' : 'FAIL'}  ${label} — ${detail}`);
        if (!ok) failures.push(`${label}: ${detail}`);
      }

      const runs = [
        ...CPUS.map((cpu) => ({ cpu, tier: 'standard' })),
        { cpu: CPUS[0], tier: 'reduced' },
        { cpu: CPUS[0], tier: 'off' },
      ];
      let tierScript = null;
      for (const { cpu, tier } of runs) {
        console.log(`\nCPU ${cpu}x slower, ${tier}`);
        await send('Emulation.setCPUThrottlingRate', { rate: cpu });
        if (tierScript) await send('Page.removeScriptToEvaluateOnNewDocument', { identifier: tierScript });
        tierScript = (
          await send('Page.addScriptToEvaluateOnNewDocument', {
            source: `try{localStorage.setItem('picpony_motion',${JSON.stringify(tier)})}catch(e){}`,
          })
        )?.identifier;

        await send('Page.navigate', { url: `${origin}/policy` });
        await sleep(8000);
        check('policy at rest', await evaluate(STATE), { selected: 'cookie' });

        if (tier !== 'off') {
          const primed = await evaluate(`(() => {
            const tab = document.querySelector('[role="tab"][data-tab="agreement"]');
            tab.dispatchEvent(new PointerEvent('pointerdown', {
              bubbles: true, pointerType: 'touch', pointerId: 60, isPrimary: true,
            }));
            const held = !!document.querySelector('[data-tab-primed]');
            window.dispatchEvent(new Event('blur'));
            return held;
          })()`);
          if (!primed) failures.push('blur test did not prime a tab');
          check('window blur releases a held press immediately', await evaluate(STATE), { selected: 'cookie' });
        }

        if (tier === 'off') await touch(TAB, '服务协议');
        else await inputDuringSwitch(() => touch(TAB, '服务协议'), 'pan');
        check('a tap', await settle(), { selected: 'agreement', url: '/policy?tab=agreement' });

        await toTop();
        await touch(TAB, '隐私政策', { move: { x: 0, y: -160 } });
        check('a press that becomes a scroll switches nothing', await settle(), { selected: 'agreement' });

        await toTop();
        await touch(TAB, '常见问题', { hold: 700 });
        check('a long press leaves one consistent tab', await settle());

        await toTop();
        await touch(TAB, 'Cookie');
        await sleep(60);
        await touch(TAB, '服务协议');
        check('two taps in quick succession', await settle(), {
          selected: 'agreement',
          url: '/policy?tab=agreement',
        });

        await toTop();
        await touch(TAB, '隐私政策');
        await sleep(120);
        await touch(TAB, '服务协议');
        check('a tap back to the tab being left', await settle(), {
          selected: 'agreement',
          url: '/policy?tab=agreement',
        });

        await toTop();
        await mouse(TAB, '常见问题');
        check('a mouse click', await settle(), { selected: 'faq', url: '/policy?tab=faq' });

        await toTop();
        await mouse(TAB, 'Cookie', { hold: 5 });
        check('a mouse click quicker than a frame', await settle(), {
          selected: 'cookie',
          url: '/policy',
        });

        await toTop();
        await touch(TAB, 'Cookie');
        check('a tap on the tab already selected', await settle(), {
          selected: 'cookie',
          url: '/policy',
        });

        await send('Page.navigate', { url: `${origin}/` });
        await sleep(9000);
        await waitForPane(`document.querySelector('[data-tab-pane=forum]')`, 30000);
        check('home at rest', await evaluate(STATE), { selected: 'gallery' });

        await touch(PILL, '论坛');
        check('the pill to 论坛', await settle(), { selected: 'forum', url: '/?tab=forum' });

        if (tier === 'standard') {
          await inputDuringSwitch(() => touch(PILL, '图库'), 'tap');
        } else {
          await touch(PILL, '图库');
          await settle();
          await touch(VIEWS, '本站讨论');
        }
        const gallery = await settle(2500);
        check('the pill back to 图库', gallery, { selected: 'gallery' });
        check('the gallery views to 本站讨论', gallery, {
          selected: 'home-discussed',
          url: '/?view=discussed',
        });
        await touch(VIEWS, '全部');
        check('the gallery views back to 全部', await settle(), { selected: 'home-feed', url: '/' });

        await touch(PILL, '论坛');
        await sleep(80);
        await touch(PILL, '图库');
        check('the pill there and straight back', await settle(2000), { selected: 'gallery', url: '/' });

        await evaluate(
          `(() => { const s = document.querySelector('.app-scroller'); s.scrollTop = s.scrollHeight - s.clientHeight - 120; return true; })()`,
        );
        await sleep(400);
        const left = await scrollTop();
        const checkTurns = tier === 'standard' && cpu === CPUS[0];
        const homePose = () =>
          evaluate(`(() => {
            const scroller = document.querySelector('.app-scroller');
            const forum = scroller.querySelector('[data-tab-pane=forum]');
            const panel = forum.parentElement;
            return {
              top: forum.getBoundingClientRect().top,
              galleryTop: scroller.querySelector('[data-tab-pane=gallery]').getBoundingClientRect().top,
              max: scroller.scrollHeight - scroller.clientHeight,
              scroll: scroller.scrollTop,
              entering: forum.hasAttribute('data-tab-pane-entering'),
              clipTop: panel.getBoundingClientRect().top - scroller.getBoundingClientRect().top,
            };
          })()`);
        await touch(PILL, '论坛');
        const moving = tier !== 'off' && (await homePose());
        check('the pill to 论坛 from down the gallery', await settle(), {
          selected: 'forum',
          url: '/?tab=forum',
          scroll: 0,
        });
        const start = await homePose();
        // The clip covers the top gutter without moving either pane or the end of the page.
        if (
          moving &&
          (!moving.entering ||
            moving.scroll > 1 ||
            moving.clipTop > 1 ||
            Math.abs(moving.galleryTop + left - start.top) > 1 ||
            Math.abs(moving.top - start.top) > 1 ||
            Math.abs(moving.max - start.max) > 1)
        ) {
          failures.push(`deep switch cropped or moved a pane: ${JSON.stringify({ left, moving, start })}`);
        }
        if (checkTurns) {
          // Reverse towards the shorter forum before the strip has removed the scroll compensation.
          await touch(PILL, '图库');
          await sleep(65);
          await touch(PILL, '论坛', { hold: 25 });
          const reverse = await homePose();
          if (left <= start.max || !reverse.entering || Math.abs(start.top - reverse.top) > 1) {
            failures.push(`deep reversal moved the forum: ${JSON.stringify({ left, start, reverse })}`);
          }
          check('reversed a deep restore before landing', await settle(), { selected: 'forum', url: '/?tab=forum' });
        }

        // A nonzero forum offset distinguishes a correct restore from a forced reset to the top.
        const forumOffset = 240;
        await evaluate(`document.querySelector('.app-scroller').scrollTop = ${forumOffset}`);
        if (checkTurns) {
          // Turn twice within one run, then let the gallery settle before revisiting the forum.
          await touch(PILL, '图库');
          await sleep(65);
          await touch(PILL, '论坛', { hold: 25 });
          await sleep(65);
          const turn = await homePose();
          if (!turn.entering || Math.abs(turn.scroll - left) > 1) {
            failures.push(`missed the compensated return leg: ${JSON.stringify(turn)}`);
          }
        } else if (tier === 'reduced') {
          // Suppress the synthetic click. The short fade finishes before the lift fallback selects.
          await evaluate(`document.querySelector('${PILL}[data-tab=gallery]')
            .addEventListener('click', e => e.stopPropagation(), { once: true })`);
        }
        await touch(PILL, '图库', { hold: 25 });
        check('the pill back to 图库, down the gallery', await settle(), {
          selected: 'gallery',
          url: '/',
          scroll: left,
        });
        if (checkTurns) {
          // The next tap can beat React’s render of the previous selection.
          await evaluate(`(() => {
            document.querySelector('${PILL}[data-tab=forum]').click();
            document.querySelector('${PILL}[data-tab=gallery]').click();
          })()`);
          check('the last tap wins before a render', await settle(), { selected: 'gallery', url: '/', scroll: left });
        } else if (tier === 'off') {
          // The pill updates between selections, but the forum never opens.
          const skipped = await evaluate(`(async () => {
            const forum = document.querySelector('${PILL}[data-tab=forum]');
            forum.click();
            await Promise.resolve();
            const pending = forum.getAttribute('aria-selected') === 'true' &&
              !!document.querySelector('[data-tab-pane=gallery][data-tab-pane-active]');
            document.querySelector('${PILL}[data-tab=gallery]').click();
            return pending;
          })()`);
          if (!skipped) failures.push('missed the optimistic forum selection');
          check('the cancelled forum selection', await settle(), { selected: 'gallery', url: '/', scroll: left });
        }
        await touch(PILL, '论坛');
        check('the forum keeps its own offset after a pause in the gallery', await settle(), {
          selected: 'forum',
          url: '/?tab=forum',
          scroll: forumOffset,
        });
      }

      console.log('\n1920x1080 desktop, a mouse, standard');
      await send('Emulation.setCPUThrottlingRate', { rate: 1 });
      await send('Emulation.setTouchEmulationEnabled', { enabled: false });
      await send('Emulation.setDeviceMetricsOverride', {
        width: 1920,
        height: 1080,
        deviceScaleFactor: 1,
        mobile: false,
      });
      if (tierScript) await send('Page.removeScriptToEvaluateOnNewDocument', { identifier: tierScript });
      await send('Page.addScriptToEvaluateOnNewDocument', {
        source: `try{localStorage.setItem('picpony_motion','standard')}catch(e){}`,
      });

      const midRun = async (selector, label, name) => {
        const box = await boxOf(selector, label);
        if (!box) throw new Error(`no visible tab ${label}`);
        const before = await evaluate(PAGE_END);
        await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x, y: box.y });
        await send('Input.dispatchMouseEvent', {
          type: 'mousePressed',
          x: box.x,
          y: box.y,
          button: 'left',
          clickCount: 1,
        });
        await sleep(90);
        const held = await evaluate(PAGE_END);
        const running = evaluate(MID_RUN);
        await send('Input.dispatchMouseEvent', {
          type: 'mouseReleased',
          x: box.x,
          y: box.y,
          button: 'left',
          clickCount: 1,
        });
        const run = await running;
        const problems = [];
        if (!held.primed || held.height !== before.height || held.top !== before.top || !held.shown) {
          problems.push(`press changed the page end: ${JSON.stringify({ before, held })}`);
        }
        if (!run) problems.push('no run');
        else {
          if (!run.mask) problems.push('the panel is not masked');
          if (!(run.reach > 0) || run.padding !== run.reach)
            problems.push(`box widened by ${run.reach} with ${run.padding} padding`);
          if (Math.abs(run.travel - run.window) > 1)
            problems.push(`travels ${run.travel}, the window is ${run.window}`);
          if (!(run.window <= run.inner))
            problems.push(`the window ${run.window} is not inside the scroller's ${run.inner}`);
        }
        const detail = run ? ` (travel ${Math.round(run.travel)} of ${run.inner}, reach ${run.reach})` : '';
        console.log(
          `${problems.length ? 'FAIL' : ' ok '}  ${name}, mid-run${detail}${problems.length ? ` — ${problems.join('; ')}` : ''}`,
        );
        if (problems.length) failures.push(`${name}, mid-run: ${problems.join('; ')}`);
      };

      await send('Page.navigate', { url: `${origin}/policy` });
      await sleep(8000);
      check('wide: policy at rest', await evaluate(STATE), { selected: 'cookie' });
      await midRun(TAB, '服务协议', 'wide: a click');
      check('wide: a click', await settle(), { selected: 'agreement', url: '/policy?tab=agreement' });
      await mouse(TAB, '隐私政策');
      await sleep(120);
      await mouse(TAB, '服务协议');
      check('wide: a click back to the tab being left', await settle(), {
        selected: 'agreement',
        url: '/policy?tab=agreement',
      });

      // Model a late read on a scrolled page. A concealed pane must not prolong the hold.
      const reload = await evaluate(`(async () => {
        const main = document.querySelector('main.app-scroller');
        const active = main.querySelector('[data-tab-pane-active]');
        const inactive = main.querySelector('[data-tab-pane]:not([data-tab-pane-active])');
        const frame = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        main.scrollTop = 400;
        await frame();
        const start = ${PAGE_END};
        inactive.setAttribute('data-page-loading', '');
        active.setAttribute('data-page-loading', '');
        active.style.display = 'none';
        await frame();
        main.dispatchEvent(new WheelEvent('wheel', { deltaY: 100, bubbles: true }));
        await frame();
        const pending = ${PAGE_END};
        active.style.display = '';
        active.removeAttribute('data-page-loading');
        await frame();
        const end = ${PAGE_END};
        inactive.removeAttribute('data-page-loading');
        return { start, pending, end, floor: active.closest('[data-page-content]').style.minHeight };
      })()`);
      if (
        reload.start.scroll <= 0 ||
        !reload.pending.shown ||
        !reload.end.shown ||
        reload.floor ||
        [reload.pending, reload.end].some((s) => s.scroll !== reload.start.scroll || s.height !== reload.start.height)
      ) {
        failures.push('placeholder changed the scroll range or kept a stale hold');
        console.error('FAIL  page reload', reload);
      }

      // On desktop the docked drawer replaces the pill. Exercise it with the drawer hidden,
      // rather than sending a mouse click through an inert control to a gallery card.
      await evaluate(
        `localStorage.setItem('sidebar_collapsed', 'hidden'); document.cookie = 'sidebarCollapsed=hidden;path=/'`,
      );
      await send('Page.navigate', { url: `${origin}/` });
      await sleep(9000);
      await waitForPane(`document.querySelector('[data-tab-pane=forum]')`);
      check('wide: home at rest', await evaluate(STATE), { selected: 'gallery' });
      await midRun(PILL, '论坛', 'wide: the pill to 论坛');
      check('wide: the pill to 论坛', await settle(), { selected: 'forum', url: '/?tab=forum' });
      await inputDuringSwitch(() => mouse(PILL, '图库'), 'click');
      const wideGallery = await settle(2500);
      check('wide: the pill back to 图库', wideGallery, { selected: 'gallery' });
      check('wide: the gallery views to 本站讨论', wideGallery, {
        selected: 'home-discussed',
        url: '/?view=discussed',
      });
      await mouse(VIEWS, '全部');
      check('wide: the gallery views back to 全部', await settle(), { selected: 'home-feed', url: '/' });

      // Check every frame on both the cold and warm switch, not just the settled state.
      await send('Page.navigate', { url: `${origin}/messages` });
      await sleep(2500);
      await waitForPane(
        `document.querySelector('main.app-scroller [data-tab-pane=announcement][data-tab-pane-active]')`,
      );
      const watchFooter = () =>
        evaluate(`(() => {
        const samples = window.__inboxEnd = [];
        const sample = () => {
          if (!window.__inboxEnd) return;
          samples.push(${PAGE_END});
          requestAnimationFrame(sample);
        };
        sample();
      })()`);
      await watchFooter();
      await mouse(TAB, '系统');
      check('short inbox pane', await settle(), { selected: 'notification' });
      const before = await evaluate(PAGE_END);
      const frames = await evaluate(`new Promise((resolve) => {
        const frames = window.__inboxEnd;
        delete window.__inboxEnd;
        const first = frames.length;
        document.querySelector('[role=tab][data-tab=announcement]').click();
        const sample = () => {
          frames.push(${PAGE_END});
          if (frames.length < first + 120 && (document.querySelector('[data-tab-pane-leaving]') || frames.length < first + 3)) {
            requestAnimationFrame(sample);
          } else resolve(frames);
        };
        requestAnimationFrame(sample);
      })`);
      check('short inbox return', await settle(), { selected: 'announcement' });
      if (
        before.height !== before.view ||
        Math.abs(before.bottom) > 1 ||
        frames.some((f) => !f.shown || f.top !== before.top || f.height !== before.height)
      ) {
        failures.push('short pane switch displaced or hid the footer');
        console.error('FAIL  short pane footer', before, frames);
      }

      // Model a bounded console whose list motion is off. A taller visited pane must stay
      // out of the scroll range until release, even without a FollowHeight animation.
      const bounded = await evaluate(`(async () => {
        const pane = document.querySelector('[data-tab-pane=notification]');
        pane.closest('[data-tab-panel]').parentElement.setAttribute('data-tab-window', '');
        pane.appendChild(document.createElement('div')).style.height = '1600px';
        const tab = document.querySelector('[role=tab][data-tab=notification]');
        const frame = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        await frame();
        const start = ${PAGE_END};
        const press = { pointerId: 7, pointerType: 'touch', isPrimary: true, bubbles: true };
        tab.dispatchEvent(new PointerEvent('pointerdown', press));
        await frame();
        const held = ${PAGE_END};
        tab.dispatchEvent(new PointerEvent('pointercancel', press));
        await frame();
        return { start, held, end: ${PAGE_END} };
      })()`);
      if (
        !bounded.held.primed ||
        bounded.held.height !== bounded.start.height ||
        bounded.held.top !== bounded.start.top ||
        bounded.end.primed ||
        bounded.end.height !== bounded.start.height
      ) {
        failures.push('bounded press moved the footer or left a height cap');
        console.error('FAIL  bounded press', bounded);
      }
      check('cancelled bounded press', await evaluate(STATE), { selected: 'announcement' });

      if (failures.length) {
        console.error(`\n${failures.length} failure(s):\n${failures.join('\n')}`);
        process.exitCode = 1;
        return;
      }
      console.log('\nevery gesture left one consistent tab');
    },
  );
});
