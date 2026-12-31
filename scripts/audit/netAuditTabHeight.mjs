/**
 * Where does a tab switch leave the page — and does the whole pane travel? (`bun run net:tabs`)
 *
 * Verifies three contracts against the production build:
 *   1. Whole-pane movement and lean: every visible element in either pane travels with its pane,
 *      and on a leaning panel the upper third leads the lower third in space and time.
 *   2. Shared chrome: switching 全部 / 本站讨论 keeps the tab row at its screen position.
 *   3. Settled height and scroll memory: the inactive pane conceals cleanly, a first-visit tab
 *      starts at its top, returning to the gallery restores its remembered offset, and no residual
 *      inline height pins the panel.
 */

import { withCdpSession } from '../lib/cdpHarness.mjs';
import { withNextFixtureServer } from '../lib/nextServer.mjs';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const PROBE_EXPR = `(() => {
  const panel = document.querySelector('[data-tab-panel]');
  const scroller = document.querySelector('.app-scroller');
  const panes = [...document.querySelectorAll('[data-tab-panel] > [data-tab-pane]')].map((p) => ({
    name: p.getAttribute('data-tab-pane'),
    display: getComputedStyle(p).display,
    concealed: getComputedStyle(p).display === 'none' || getComputedStyle(p).contentVisibility === 'hidden',
    h: Math.round(p.getBoundingClientRect().height),
    flags: ['active','leaving','entering','done'].filter((f) => p.hasAttribute('data-tab-pane-' + f)).join(',') || '-',
  }));
  return {
    panelH: Math.round(panel.getBoundingClientRect().height),
    panelInline: panel.style.height || '-',
    scrollH: scroller.scrollHeight,
    scrollTop: Math.round(scroller.scrollTop),
    clientH: scroller.clientHeight,
    panes,
  };
})()`;

const WHOLE_PANE_SAMPLER = `async (tabLabel) => {
  const scroller = document.querySelector('.app-scroller');
  const panel = document.querySelector('[data-tab-panel]');
  const panes = [...panel.querySelectorAll(':scope > [data-tab-pane]')];
  const view = scroller.getBoundingClientRect();
  let window_ = scroller.clientWidth + 96;
  const readWindow = () => {
    const starts = document.getAnimations().filter((a) => a.id === 'tab-strip')
      .map((a) => a.effect.getKeyframes()[0]?.transform ?? '')
      .map((t) => Math.abs(new DOMMatrix(t || 'none').m41));
    return starts.length >= 2 ? Math.max(...starts) : null;
  };
  let windowRead = false;
  const describe = (el) => {
    const bits = [el.tagName.toLowerCase() + (el.className && typeof el.className === 'string' ? '.' + el.className.split(' ').slice(0, 2).join('.') : '')];
    if (el.getAttribute('role')) bits.push('role=' + el.getAttribute('role'));
    if (el.getAttribute('aria-label')) bits.push(el.getAttribute('aria-label'));
    const text = (el.textContent || '').trim().slice(0, 24);
    if (text) bits.push(text);
    return bits.join(' ');
  };
  const onScreen = (pane) =>
    [...pane.querySelectorAll('*')]
      .map((el) => ({ el, rect: el.getBoundingClientRect() }))
      .filter(({ rect }) => rect.width > 0 && rect.height > 0 && rect.bottom > view.top && rect.top < view.bottom)
      .slice(0, 800)
      .map(({ el, rect }) => ({ el, top: rect.top }));
  const shown = panes.find((p) => p.hasAttribute('data-tab-pane-active'));
  const tracked = new Map([[shown, onScreen(shown)]]);
  const history = [];
  // WAAPI positions belong to the frame timestamp. Time spent discovering incoming
  // nodes or reading layout can move performance.now() far past that sample.
  const read = (timestamp) => {
    const frame = [];
    frame.t = timestamp;
    for (const [pane, els] of tracked) {
      frame.push({
        pane,
        x: new DOMMatrix(getComputedStyle(pane).transform).m41,
        lefts: els.map(({ el }) => {
          if (!el.isConnected) return null;
          const r = el.getBoundingClientRect();
          return r.width > 0 || r.height > 0 ? r.left : null;
        }),
      });
    }
    history.push(frame);
  };
  const tab = [...document.querySelectorAll('[role="tab"]')].find((t) => t.textContent.includes(tabLabel));
  if (!tab) return { error: 'no tab ' + tabLabel };
  read(document.timeline.currentTime ?? performance.now());
  tab.click();
  let collected = false;
  await new Promise((done) => {
    const until = performance.now() + 1600;
    const step = (timestamp) => {
      if (!collected) {
        const arriving = panes.find((p) => p !== shown && p.hasAttribute('data-tab-pane-entering'));
        if (arriving) {
          tracked.set(arriving, onScreen(arriving));
          collected = true;
        }
      }
      if (!windowRead) {
        const travel = readWindow();
        if (travel) {
          window_ = travel;
          windowRead = true;
        }
      }
      read(timestamp);
      if (performance.now() < until) requestAnimationFrame(step);
      else done();
    };
    requestAnimationFrame(step);
  });
  const leans = panel.hasAttribute('data-tab-lean');
  const upper = view.top + view.height / 3;
  const lower = view.top + (2 * view.height) / 3;
  const report = [];
  for (const [pane, els] of tracked) {
    const frames = history
      .map((frame) => {
        const f = frame.find((entry) => entry.pane === pane);
        return f ? { ...f, t: frame.t } : null;
      })
      .filter(Boolean);
    const first = frames[0];
    let paneTravel = 0;
    let sign = 1;
    for (const f of frames) {
      const d = f.x - first.x;
      if (Math.abs(d) > paneTravel) {
        paneTravel = Math.abs(d);
        sign = Math.sign(d) || 1;
      }
    }
    const behind = new Map();
    const travel = els.map(() => 0);
    let moving = 0;
    const present = els.map(() => 0);
    let lean = 0;
    const departed = els.map(() => null);
    const lastDisp = els.map(() => null);
    for (const f of frames) {
      const paneDisp = f.x - first.x;
      if (Math.abs(paneDisp) > 0.1 * window_) {
        moving += 1;
        f.lefts.forEach((left, i) => { if (left !== null) present[i] += 1; });
      }
      let up = 0, upN = 0, down = 0, downN = 0;
      f.lefts.forEach((left, i) => {
        if (left === null || first.lefts[i] === null) return;
        const disp = left - first.lefts[i];
        travel[i] = Math.max(travel[i], Math.abs(disp));
        const mark = 0.5 * window_;
        if (departed[i] === null && Math.abs(disp) >= mark) {
          const before = lastDisp[i];
          departed[i] = before && Math.abs(disp) > Math.abs(before.disp)
            ? before.t + ((f.t - before.t) * (mark - Math.abs(before.disp))) / (Math.abs(disp) - Math.abs(before.disp))
            : f.t;
        }
        lastDisp[i] = { t: f.t, disp };
        const gap = Math.abs(disp - paneDisp);
        if (gap > 0.45 * window_) behind.set(i, Math.max(behind.get(i) || 0, gap));
        if (els[i].top < upper) { up += disp * sign; upN += 1; }
        else if (els[i].top > lower) { down += disp * sign; downN += 1; }
      });
      if (upN && downN) lean = Math.max(lean, up / upN - down / downN);
    }
    const unmoved = [];
    travel.forEach((t, i) => { if (present[i] >= moving / 2 && t < 0.5 * paneTravel) unmoved.push(i); });
    const mean = (list) => (list.length ? list.reduce((a, b) => a + b, 0) / list.length : null);
    const leaveUp = mean(els.map((e, i) => (e.top < upper ? departed[i] : null)).filter((t) => t !== null));
    const leaveDown = mean(els.map((e, i) => (e.top > lower ? departed[i] : null)).filter((t) => t !== null));
    const viewRow = els.findIndex(({ el }) => el.matches('[role="tablist"][aria-label="图库视图"]'));
    report.push({
      pane: pane.getAttribute('data-tab-pane'),
      sampled: els.length,
      paneTravel: Math.round(paneTravel),
      behind: [...behind.keys()].slice(0, 6).map((i) => describe(els[i].el)),
      behindCount: behind.size,
      unmoved: unmoved.slice(0, 6).map((i) => describe(els[i].el)),
      unmovedCount: unmoved.length,
      lean: +(lean / window_).toFixed(3),
      stagger: leaveUp === null || leaveDown === null ? null : Math.round(leaveDown - leaveUp),
      viewRow: viewRow === -1 ? null : { travel: Math.round(travel[viewRow]), behind: behind.has(viewRow) },
    });
  }
  return { frames: history.length, leans, window: Math.round(window_), report };
}`;

const VIEW_SCROLL_SAMPLER = `async (tabLabel) => {
  const tab = [...document.querySelectorAll('[role="tablist"][aria-label="图库视图"] [role="tab"]')].find((t) => t.textContent.includes(tabLabel));
  if (!tab) return { error: 'no tab ' + tabLabel };
  const row = tab.closest('[role=tablist]');
  const offsets = [row.getBoundingClientRect().top];
  tab.click();
  await new Promise((done) => {
    const until = performance.now() + 1600;
    const step = () => {
      offsets.push(row.getBoundingClientRect().top);
      if (performance.now() < until) requestAnimationFrame(step);
      else done();
    };
    requestAnimationFrame(step);
  });
  const panel = tab.closest('[data-tab-pane]').querySelector('[data-tab-panel]');
  return {
    before: offsets[0],
    min: Math.min(...offsets),
    max: Math.max(...offsets),
    after: row.getBoundingClientRect().top,
    banner: Boolean(document.querySelector('[data-sidebar-banner]')),
    hasCards: Boolean(panel?.querySelector('[data-tab-pane-active] [data-masonry-id]')),
    frames: offsets.length,
    floor: panel ? panel.style.minHeight || '-' : '?',
  };
}`;

const show = (label, s) => {
  console.log(
    `${label.padEnd(22)} panel ${String(s.panelH).padStart(5)}  inline ${s.panelInline.padEnd(6)}` +
      `  scrollHeight ${String(s.scrollH).padStart(5)}  scrollTop ${String(s.scrollTop).padStart(5)}` +
      `  max ${String(Math.max(0, s.scrollH - s.clientH)).padStart(5)}`,
  );
  for (const p of s.panes) {
    console.log(
      `    ${p.name.padEnd(8)} ${(p.concealed ? 'hidden' : 'shown').padEnd(6)} h ${String(p.h).padStart(5)}  [${p.flags}]`,
    );
  }
};

let failed = false;

await withNextFixtureServer({ label: 'net:tabs', readyPath: '/policy' }, async ({ origin }) => {
  await withCdpSession({ width: 1440, height: 900, profilePrefix: 'picpony-tabh-' }, async ({ cdp }) => {
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `try{localStorage.setItem('picpony_motion','standard')}catch(e){}`,
    });
    await cdp.send('Page.navigate', { url: origin });
    await sleep(6000);

    const wholePane = async (label) => {
      const result = await cdp.evaluate(`(${WHOLE_PANE_SAMPLER})(${JSON.stringify(label)})`);
      console.log(
        `whole pane, tap ${label}: ${result?.frames ?? 0} frames over a ${result?.window ?? '?'}px window, panel ${result?.leans ? 'leans' : 'does not lean'}` +
          `${result?.error ? ` (${result.error})` : ''}`,
      );
      let bad = !result?.report;
      for (const r of result?.report ?? []) {
        console.log(
          `    ${r.pane.padEnd(8)} ${String(r.sampled).padStart(4)} elements, pane travelled ${r.paneTravel}px, ` +
            `left behind ${r.behindCount}, unmoved ${r.unmovedCount}, lean ${(r.lean * 100).toFixed(1)}% of the window, ` +
            `lower third leaves ${r.stagger ?? '?'}ms after the upper` +
            `${r.viewRow ? `, the 全部 / 本站讨论 row travelled ${r.viewRow.travel}px` : ''}`,
        );
        if (r.paneTravel < 4) {
          console.error(`\nFAIL: the ${r.pane} pane never moved during the switch`);
          bad = true;
        }
        if (r.behindCount > 0) {
          console.error(
            `\nFAIL: ${r.behindCount} element(s) of the ${r.pane} pane were left behind while it moved: ${r.behind.join(' | ')}`,
          );
          bad = true;
        }
        if (r.unmovedCount > 0) {
          console.error(
            `\nFAIL: ${r.unmovedCount} element(s) of the ${r.pane} pane hardly moved: ${r.unmoved.join(' | ')}`,
          );
          bad = true;
        }
        if (result.leans && r.lean < 0.03) {
          console.error(
            `\nFAIL: the ${r.pane} pane left without a lean (${(r.lean * 100).toFixed(1)}% of the window, 3% wanted)`,
          );
          bad = true;
        }
        if (result.leans && !(r.stagger >= 4)) {
          console.error(
            `\nFAIL: the ${r.pane} pane's lower third did not leave after its upper third (${r.stagger ?? '?'}ms, 4 wanted)`,
          );
          bad = true;
        }
      }
      if (label === '论坛' && !result?.report?.some((r) => r.viewRow)) {
        console.error('\nFAIL: the 全部 / 本站讨论 row was not among the sampled elements');
        bad = true;
      }
      return bad;
    };

    await cdp.evaluate(`document.querySelector('.app-scroller').scrollTop = 0`);
    await sleep(400);
    let paneFailed = await wholePane('论坛');
    await sleep(2500);
    paneFailed = (await wholePane('图库')) || paneFailed;
    await sleep(2500);

    const viewHolds = async (label) => {
      const r = await cdp.evaluate(`(${VIEW_SCROLL_SAMPLER})(${JSON.stringify(label)})`);
      console.log(
        `view row, tap ${label}: top ${r?.before} -> ${r?.after} (range ${r?.min}..${r?.max} over ${r?.frames} frames), floor ${r?.floor}${r?.error ? ` (${r.error})` : ''}`,
      );
      if (
        !r ||
        r.error ||
        !r.hasCards ||
        r.banner !== (label === '全部') ||
        Math.abs(r.max - r.before) > 1 ||
        Math.abs(r.min - r.before) > 1 ||
        Math.abs(r.after - r.before) > 1
      ) {
        console.error(`\nFAIL: the 全部 / 本站讨论 switch moved the page under the reader (${JSON.stringify(r)})`);
        return true;
      }
      return false;
    };

    await cdp.evaluate(`(() => {
      const scroller = document.querySelector('.app-scroller');
      const banner = document.querySelector('[data-sidebar-banner]');
      scroller.scrollTop = Math.ceil(banner.getBoundingClientRect().height + parseFloat(getComputedStyle(banner).marginBottom)) + 12;
    })()`);
    await sleep(600);
    paneFailed = (await viewHolds('本站讨论')) || paneFailed;
    await sleep(2500);
    paneFailed = (await viewHolds('全部')) || paneFailed;
    await sleep(1500);

    await cdp.evaluate(`document.querySelector('.app-scroller').scrollTop = 1500`);
    await sleep(300);
    show('gallery @1500', await cdp.evaluate(PROBE_EXPR));

    await cdp.evaluate(`(() => {
      const tab = [...document.querySelectorAll('[role="tab"]')].find((t) => t.textContent.includes('论坛'));
      tab.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, isPrimary: true, button: 0 }));
      tab.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, isPrimary: true, button: 0 }));
      tab.click();
      return true;
    })()`);
    await sleep(250);
    show('mid-switch', await cdp.evaluate(PROBE_EXPR));
    await sleep(3000);
    const after = await cdp.evaluate(PROBE_EXPR);
    show('settled (forum)', after);

    await cdp.evaluate(`(() => {
      const tab = [...document.querySelectorAll('[role="tab"]')].find((t) => t.textContent.includes('图库'));
      tab.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, isPrimary: true, button: 0 }));
      tab.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, isPrimary: true, button: 0 }));
      tab.click();
      return true;
    })()`);
    await sleep(3000);
    const back = await cdp.evaluate(PROBE_EXPR);
    show('back (gallery)', back);

    const forum = after.panes.find((p) => p.name === 'forum');
    const gallery = after.panes.find((p) => p.name === 'gallery');
    failed = paneFailed;
    if (gallery && !gallery.concealed) {
      console.error(`\nFAIL: the gallery pane is still shown (display ${gallery.display}) after the switch`);
      failed = true;
    }
    if (forum && Math.abs(after.panelH - forum.h) > 2) {
      console.error(
        `\nFAIL: the panel is ${after.panelH}px but the forum pane needs ${forum.h}px — ` +
          'something else is holding the height',
      );
      failed = true;
    }
    if (after.scrollTop > 4) {
      console.error(
        `\nFAIL: the forum opened at scrollTop ${after.scrollTop} rather than its top` +
          `${after.scrollTop === Math.max(0, after.scrollH - after.clientH) ? ' — and that is its maximum, i.e. the last row' : ''}`,
      );
      failed = true;
    }
    if (Math.abs(back.scrollTop - 1500) > 8) {
      console.error(`\nFAIL: returning to the gallery landed at ${back.scrollTop}, not the remembered 1500`);
      failed = true;
    }
    if (after.panelInline !== '-') {
      console.error(`\nFAIL: a residual inline height (${after.panelInline}) is pinning the panel`);
      failed = true;
    }
    console.log(
      failed ? '' : '\nthe whole pane moves, the view row holds the offset, and the panel measures the visible pane',
    );
  });
});

if (failed) process.exitCode = 1;
