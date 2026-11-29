/**
 * Release-to-first-frame tab latency probe (`bun run perf:tab-latency [cpu=4] [dpr=2]`).
 *
 * Dispatches real touch (`Input.dispatchTouchEvent`) or desktop mouse input against a production
 * build under CPU throttling and reports Event Timing input delay/processing, strip animation
 * start latency, travel progress at 50/100/150ms, and settle time. Prints medians; asserts nothing.
 *
 * Environment:
 *   PROBE_DESKTOP=1|1920   Mouse on 1440x900 or 1920x1080 desktop instead of 390x844 touch phone
 *   PROBE_ONLY=<text>      Run only taps whose name contains `<text>`
 *   PROBE_REPEAT=<n>       Rounds per screen (default 5)
 *   PROBE_HOLD=<ms>        Press hold duration (default 90)
 *   PROBE_NOLEAN=1         Remove `data-tab-lean` before measuring
 *   PROBE_DUMP=1           Print per-tap events, first frames, and long animation frames
 *   PROBE_TRACE=<text>     Record a CDP trace of matching taps and print main-thread breakdown
 *   PROBE_TRACE_OUT=<pfx>  Also write each trace to `<pfx>-<n>.json`
 *   PROBE_PROFILE=<text>   Collect V8 CPU profile of matching taps
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { withCdpSession } from '../lib/cdpHarness.mjs';
import { withNextFixtureServer } from '../lib/nextServer.mjs';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const CPU = Number(process.argv[2] ?? 4) || 4;
const DPR = Number(process.argv[3] ?? 2) || 2;
const DESKTOP = ['1', '1920'].includes(process.env.PROBE_DESKTOP ?? '');
const WIDE = process.env.PROBE_DESKTOP === '1920';
const WIDTH = DESKTOP ? (WIDE ? 1920 : 1440) : 390;
const HEIGHT = DESKTOP ? (WIDE ? 1080 : 900) : 844;
const ONLY = process.env.PROBE_ONLY ?? '';
const REPEAT = Number(process.env.PROBE_REPEAT ?? 5) || 5;
const HOLD = Number(process.env.PROBE_HOLD ?? 90) || 90;
const DUMP = process.env.PROBE_DUMP === '1';
const TRACE = process.env.PROBE_TRACE ?? '';
const NO_LEAN = process.env.PROBE_NOLEAN === '1';
const PROFILE = process.env.PROBE_PROFILE ?? '';

const INSTALL = `(() => {
  const lat = (window.__lat = { events: [], loafs: [], frames: [], marks: [], anims: [] });
  const animate = Element.prototype.animate;
  Element.prototype.animate = function (...args) {
    const animation = animate.apply(this, args);
    lat.anims.push(animation);
    return animation;
  };
  new PerformanceObserver((list) => {
    for (const e of list.getEntries()) {
      lat.events.push({ name: e.name, start: e.startTime, ps: e.processingStart, pe: e.processingEnd, dur: e.duration });
    }
  }).observe({ type: 'event', durationThreshold: 16 });
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        lat.loafs.push({
          start: e.startTime,
          dur: e.duration,
          blocking: e.blockingDuration,
          scripts: e.scripts.map((s) => ({
            invoker: s.invoker,
            dur: Math.round(s.duration),
            forced: Math.round(s.forcedStyleAndLayoutDuration),
            fn: s.sourceFunctionName,
          })),
        });
      }
    }).observe({ type: 'long-animation-frame' });
  } catch {}
  for (const type of ['pointerdown', 'pointerup', 'click']) {
    window.addEventListener(type, (event) => lat.marks.push({ type, at: performance.now(), ts: event.timeStamp }), true);
  }
  return true;
})()`;

const SAMPLE = `(ms) => new Promise((done) => {
  const lat = window.__lat;
  const until = performance.now() + ms;
  let leanCounted = false;
  const step = (t) => {
    const strips = lat.anims.filter((a) => a.id === 'tab-strip');
    const a = strips[strips.length - 1];
    const live = a && a.playState !== 'idle';
    const timing = live && a.effect ? a.effect.getComputedTiming() : null;
    const frame = { t, start: live ? a.startTime : null, p: timing ? timing.progress : null, live: !!live };
    if (live && typeof a.startTime === 'number' && !leanCounted) {
      leanCounted = true;
      lat.lean = document.getAnimations().filter((x) => x.id === 'tab-lean').length;
    }
    lat.frames.push(frame);
    if (performance.now() < until) requestAnimationFrame(step);
    else done(true);
  };
  requestAnimationFrame(step);
})`;

function breakdown(events, fromUs, toUs) {
  const main = new Set(
    events.filter((e) => e.name === 'thread_name' && e.args?.name === 'CrRendererMain').map((e) => `${e.pid}:${e.tid}`),
  );
  const slices = events
    .filter((e) => main.has(`${e.pid}:${e.tid}`) && e.ph === 'X' && e.ts >= fromUs && e.ts < toUs)
    .sort((a, b) => a.ts - b.ts || (b.dur ?? 0) - (a.dur ?? 0));
  const self = new Map();
  const stack = [];
  for (const e of slices) {
    while (stack.length && stack.at(-1).ts + stack.at(-1).dur <= e.ts) stack.pop();
    const parent = stack.at(-1);
    if (parent) self.set(parent, (self.get(parent) ?? parent.dur) - e.dur);
    self.set(e, e.dur);
    stack.push(e);
  }
  const byName = new Map();
  for (const [e, us] of self) byName.set(e.name, (byName.get(e.name) ?? 0) + us);
  return [...byName].sort((a, b) => b[1] - a[1]).slice(0, 16);
}

const fmt = (v) => (v === null || v === undefined || Number.isNaN(v) ? '   -' : String(Math.round(v)).padStart(4));
const median = (list) => {
  const v = list.filter((x) => typeof x === 'number' && !Number.isNaN(x)).sort((a, b) => a - b);
  return v.length ? v[Math.floor((v.length - 1) / 2)] : null;
};

function profileTop(profile, fromMs, toMs, timeOriginShiftUs) {
  const nodes = new Map(profile.nodes.map((n) => [n.id, n]));
  const self = new Map();
  let t = profile.startTime;
  for (let i = 0; i < profile.samples.length; i += 1) {
    t += profile.timeDeltas[i];
    const at = (t - timeOriginShiftUs) / 1000;
    if (at < fromMs || at > toMs) continue;
    const node = nodes.get(profile.samples[i]);
    const f = node.callFrame;
    const key = `${f.functionName || '(anonymous)'} ${f.url.split('/').pop()}:${f.lineNumber + 1}:${f.columnNumber + 1}`;
    const dt = (profile.timeDeltas[i + 1] ?? profile.timeDeltas[i]) / 1000;
    self.set(key, (self.get(key) ?? 0) + dt);
  }
  return [...self].sort((a, b) => b[1] - a[1]).slice(0, 25);
}

const PILL = 'nav[aria-label="首页导航"] [role="tab"]';
const VIEWS = '[role="tablist"][aria-label="图库视图"] [role="tab"]';
const scenarios = [
  {
    route: '/',
    taps: [
      ['home pill 图库 → 论坛', PILL, '论坛'],
      ['home pill 论坛 → 图库', PILL, '图库'],
      ['gallery 全部 → 本站讨论', VIEWS, '本站讨论'],
      ['gallery 本站讨论 → 全部', VIEWS, '全部'],
    ],
  },
  {
    route: '/policy',
    taps: [
      ['policy → 服务协议', '[role="tab"]', '服务协议'],
      ['policy → 隐私政策', '[role="tab"]', '隐私政策'],
      ['policy → Cookie', '[role="tab"]', 'Cookie'],
    ],
  },
  {
    route: '/settings',
    taps: [
      ['settings → 个性化', '[role="tab"]', '个性化'],
      ['settings → 偏好', '[role="tab"]', '偏好'],
    ],
  },
  {
    route: '/messages',
    taps: [
      ['messages → 系统', '[role="tab"]', '系统'],
      ['messages → 公告', '[role="tab"]', '公告'],
    ],
  },
];

await withNextFixtureServer({ label: 'perf:tab-latency', readyPath: '/policy' }, async ({ origin }) => {
  await withCdpSession(
    {
      width: WIDTH,
      height: HEIGHT,
      deviceScaleFactor: DESKTOP ? 1 : DPR,
      mobile: !DESKTOP,
      touch: !DESKTOP,
      /* Keep GPU compositing active so compositor start times reflect real frame scheduling. */
      disableGpu: false,
      profilePrefix: 'picpony-tablat-',
    },
    async ({ cdp }) => {
      const traceEvents = [];
      let traceDone = null;
      cdp.on('Tracing.dataCollected', (params) => traceEvents.push(...params.value));
      cdp.on('Tracing.tracingComplete', () => traceDone?.());

      await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
        source: `try{localStorage.setItem('picpony_motion','standard')}catch(e){}`,
      });

      const tap = async (selector, label) => {
        const box = await cdp.evaluate(`(() => {
          const tab = [...document.querySelectorAll(${JSON.stringify(selector)})].find((t) => t.textContent.includes(${JSON.stringify(label)}));
          if (!tab) return null;
          const r = tab.getBoundingClientRect();
          return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        })()`);
        if (!box) return false;
        if (DESKTOP) {
          await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x, y: box.y });
          const down = cdp.send('Input.dispatchMouseEvent', {
            type: 'mousePressed',
            x: box.x,
            y: box.y,
            button: 'left',
            clickCount: 1,
          });
          await sleep(HOLD);
          await down;
          await cdp.send('Input.dispatchMouseEvent', {
            type: 'mouseReleased',
            x: box.x,
            y: box.y,
            button: 'left',
            clickCount: 1,
          });
          return true;
        }
        const down = cdp.send('Input.dispatchTouchEvent', {
          type: 'touchStart',
          touchPoints: [{ x: box.x, y: box.y }],
        });
        await sleep(HOLD);
        await down;
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        return true;
      };

      const results = [];
      let traceFiles = 0;

      const measure = async (name, selector, label) => {
        const profiling = PROFILE && name.includes(PROFILE);
        if (profiling) {
          await cdp.send('Profiler.enable');
          await cdp.send('Profiler.setSamplingInterval', { interval: 100 });
          await cdp.send('Profiler.start');
        }
        const tracing = TRACE && name.includes(TRACE);
        if (tracing) {
          traceEvents.length = 0;
          await cdp.send('Tracing.start', {
            categories: 'devtools.timeline,disabled-by-default-devtools.timeline,blink,cc,input',
            transferMode: 'ReportEvents',
          });
          await sleep(300);
        }
        await cdp.evaluate(
          `(() => { const l = window.__lat; for (const k of ['events', 'loafs', 'frames', 'marks', 'anims']) l[k].length = 0; l.lean = 0; return true; })()`,
        );
        const sampling = cdp.evaluate(`(${SAMPLE})(1300)`);
        await sleep(30);
        const ok = await tap(selector, label);
        await sampling;
        if (tracing) {
          const done = new Promise((resolve) => {
            traceDone = resolve;
          });
          await cdp.send('Tracing.end');
          await done;
        }
        const clock = profiling
          ? await cdp.evaluate(`({ now: performance.now(), origin: performance.timeOrigin })`)
          : null;
        const profile = profiling ? (await cdp.send('Profiler.stop'))?.profile : null;
        const lat = await cdp.evaluate('window.__lat');
        if (!ok || !lat) {
          console.log(`${name.padEnd(26)} no tab "${label}"`);
          return;
        }
        const down = lat.marks.find((m) => m.type === 'pointerdown');
        const up = lat.marks.find((m) => m.type === 'pointerup');
        const click = lat.events.find((e) => e.name === 'click');
        const lift = up ? up.ts : click?.start;
        const started = lat.frames.find((f) => typeof f.start === 'number');
        const at = (ms) => {
          const f = [...lat.frames].reverse().find((frame) => frame.t <= lift + ms);
          return f && f.p !== null ? Math.round(f.p * 100) : f && started && f.t > started.start ? 100 : 0;
        };
        const settled = started ? lat.frames.find((f) => f.t > started.start && !f.live) : null;
        const metrics = {
          delay: click ? click.ps - click.start : null,
          work: click ? click.pe - click.ps : null,
          motion: started ? started.start - lift : null,
          press: started && down ? started.start - down.ts : null,
          p50: at(50),
          p100: at(100),
          p150: at(150),
          done: settled ? settled.t - lift : null,
          lean: lat.lean,
        };
        results.push({ name, ...metrics });
        console.log(
          `${name.padEnd(26)} click delay ${fmt(metrics.delay)} work ${fmt(metrics.work)}  motion ${fmt(metrics.motion)} (press ${fmt(metrics.press)})` +
            `  p@50 ${fmt(metrics.p50)}%  p@100 ${fmt(metrics.p100)}%  p@150 ${fmt(metrics.p150)}%  done ${fmt(metrics.done)}  lean ${metrics.lean}`,
        );
        if (DUMP) {
          for (const m of lat.marks) {
            console.log(`      ${m.type} timeStamp ${fmt(m.ts - lift)}, handled ${fmt(m.at - lift)}`);
          }
          for (const e of lat.events.filter((ev) => !/^(pointer|mouse)(over|out|enter|leave)$/.test(ev.name))) {
            console.log(`      event ${e.name.padEnd(18)} processing ${fmt(e.ps - lift)} .. ${fmt(e.pe - lift)}`);
          }
          const frames = lat.frames.filter((f) => f.t > lift - 120).slice(0, 14);
          console.log(
            `      frames ${frames.map((f) => `${Math.round(f.t - lift)}${f.p === null ? '' : `:${Math.round(f.p * 100)}%`}`).join(' ')}`,
          );
          for (const l of lat.loafs.filter(
            (entry) => entry.start + entry.dur > (down?.ts ?? lift) - 5 && entry.start < lift + 400,
          )) {
            const scripts = l.scripts
              .filter((s) => s.dur >= 3)
              .map((s) => `${s.invoker}${s.fn ? `(${s.fn})` : ''} ${s.dur}ms${s.forced ? ` [forced ${s.forced}]` : ''}`)
              .join('; ');
            console.log(
              `      long frame ${fmt(l.start - lift)} ${Math.round(l.dur)}ms (blocking ${Math.round(l.blocking)}) ${scripts}`,
            );
          }
        }
        if (profile && down) {
          const shift = profile.endTime - clock.now * 1000;
          const until = started ? started.start : lift + 300;
          console.log(
            `      JavaScript from the press to the strip's start (${Math.round(until - down.ts)}ms), self time:`,
          );
          for (const [key, ms] of profileTop(profile, down.ts, until, shift)) {
            if (ms >= 0.8) console.log(`        ${ms.toFixed(1).padStart(6)}ms  ${key}`);
          }
        }
        if (tracing && process.env.PROBE_TRACE_OUT) {
          traceFiles += 1;
          const outFile = path.resolve(`${process.env.PROBE_TRACE_OUT}-${traceFiles}.json`);
          mkdirSync(path.dirname(outFile), { recursive: true });
          writeFileSync(
            outFile,
            JSON.stringify({
              traceEvents,
              lift,
              clickProcessingStart: click?.ps ?? null,
              stripStart: started?.start ?? null,
            }),
          );
        }
        if (tracing && click && started && down) {
          const dispatch = traceEvents.find((e) => e.name === 'EventDispatch' && e.args?.data?.type === 'click');
          if (dispatch) {
            const offset = dispatch.ts - click.ps * 1000;
            const from = down.ts * 1000 + offset;
            const to = started.start * 1000 + offset;
            console.log(`      main thread from the press to the strip's start (${Math.round((to - from) / 1000)}ms):`);
            for (const [key, us] of breakdown(traceEvents, from, to)) {
              if (us >= 1000) console.log(`        ${(us / 1000).toFixed(1).padStart(6)}ms  ${key}`);
            }
          }
        }
      };

      console.log(
        `${DESKTOP ? 'desktop' : 'phone'} ${WIDTH}x${HEIGHT} @${DESKTOP ? 1 : DPR}x, CPU ${CPU}x slower, ${DESKTOP ? 'button' : 'finger'} down ${HOLD}ms` +
          `${NO_LEAN ? ', no lean' : ''} — ms from the release`,
      );
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: CPU });

      for (const { route, taps } of scenarios) {
        if (ONLY && !taps.some(([name]) => name.includes(ONLY))) continue;
        await cdp.send('Page.navigate', { url: `${origin}${route}` });
        await sleep(9000);
        await cdp.evaluate(INSTALL);
        if (NO_LEAN) {
          await cdp.evaluate(
            `document.querySelectorAll('[data-tab-lean]').forEach((el) => el.removeAttribute('data-tab-lean'))`,
          );
        }
        for (let round = 0; round < REPEAT; round += 1) {
          for (const [name, selector, label] of taps) {
            if (ONLY && !name.includes(ONLY)) continue;
            await measure(name, selector, label);
            await sleep(1200);
          }
        }
      }

      console.log(`\nmedians over ${REPEAT} rounds:`);
      for (const name of [...new Set(results.map((r) => r.name))]) {
        const rows = results.filter((r) => r.name === name);
        const m = (key) => fmt(median(rows.map((r) => r[key])));
        console.log(
          `${name.padEnd(26)} click delay ${m('delay')} work ${m('work')}  motion ${m('motion')} (press ${m('press')})` +
            `  p@50 ${m('p50')}%  p@100 ${m('p100')}%  p@150 ${m('p150')}%  done ${m('done')}`,
        );
      }
    },
  );
});
