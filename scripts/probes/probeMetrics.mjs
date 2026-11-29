/**
 * Main-thread cost of a cold home load and a tab switch (`bun run perf:metrics [runs=5]`).
 *
 * Samples `Performance.getMetrics` deltas over N runs and prints medians for script, style,
 * layout, and task totals.
 */

import { withCdpSession } from '../lib/cdpHarness.mjs';
import { withNextFixtureServer } from '../lib/nextServer.mjs';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const RUNS = Number(process.argv[2] ?? 5) || 5;

const KEYS = [
  'ScriptDuration',
  'RecalcStyleDuration',
  'LayoutDuration',
  'TaskDuration',
  'RecalcStyleCount',
  'LayoutCount',
];

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};

const report = (label, rows) => {
  console.log(`\n${label}  (median of ${RUNS})`);
  for (const k of KEYS) {
    const v = median(rows.map((r) => r[k]));
    console.log(`  ${k.padEnd(22)} ${k.endsWith('Count') ? v : `${v.toFixed(3)}s`}`);
  }
};

await withNextFixtureServer({ label: 'perf:metrics', readyPath: '/' }, async ({ origin }) => {
  await withCdpSession({ width: 1440, height: 900, profilePrefix: 'pp-metrics-' }, async ({ cdp }) => {
    await cdp.send('Runtime.enable');
    await cdp.send('Performance.enable');
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `try{localStorage.setItem('picpony_motion','standard')}catch(e){}`,
    });

    const readMetrics = async () => {
      const result = await cdp.send('Performance.getMetrics');
      return Object.fromEntries(result.metrics.map((m) => [m.name, m.value]));
    };

    const load = [];
    const tab = [];

    for (let run = 0; run < RUNS; run += 1) {
      await cdp.send('Page.navigate', { url: 'about:blank' });
      await sleep(400);
      const before = await readMetrics();
      await cdp.send('Page.navigate', { url: `${origin}/` });
      await sleep(5000);
      const afterLoad = await readMetrics();
      load.push(Object.fromEntries(KEYS.map((k) => [k, afterLoad[k] - before[k]])));

      await cdp.evaluate(`(() => {
        const t = [...document.querySelectorAll('[role="tablist"] [data-tab]')].find((e) => e.dataset.tab === 'forum');
        if (t) t.click();
        return 1;
      })()`);
      await sleep(2500);
      const afterTab = await readMetrics();
      tab.push(Object.fromEntries(KEYS.map((k) => [k, afterTab[k] - afterLoad[k]])));
    }

    report('cold load of /', load);
    report('tab switch 图库 -> 论坛', tab);
  });
});
