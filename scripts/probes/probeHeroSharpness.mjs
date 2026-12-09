/**
 * Hero flight sharpness probe (`bun run perf:sharpness` / `bun run perf:sharpness:assert`).
 *
 * Samples the `.image-hero-flyer-image` bitmap resolution (canvas dimensions or topmost complete
 * child `<img>` `naturalWidth`) against its painted device-pixel box during an opening flight. Uses
 * a cached live Derpibooru page so Next's image optimizer optimizes real images. With `--fake-cdn`
 * (and no `--throttle` / `--no-hover`), asserts that the flyer upgrades from the decoded final
 * above the card's bitmap width and stays within a 1.5x upscale.
 *
 * Flags / environment:
 *   [width]                Viewport width (default 1920)
 *   --fake-cdn             Fulfil browser `derpicdn.net` requests with padded checkerboard PNGs
 *   --no-hover             Skip hover intent warming (measure cold tap)
 *   --throttle=<mbps>      Shape faked CDN fulfilment latency by rung byte size
 *   PROBE_DPR=<n>          Device scale factor override
 *   PROBE_HOVER_MS=<ms>    Hover wait duration (default 1500)
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { crc32 } from 'node:zlib';
import { withCdpSession } from '../lib/cdpHarness.mjs';
import { withNextFixtureServer } from '../lib/nextServer.mjs';
import { encodePng } from '../lib/png.mjs';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const ARGS = process.argv.slice(2);
const WIDTH = Number(ARGS.find((a) => /^\d+$/.test(a)) || 1920);
const FAKE_CDN = process.env.PROBE_FAKE_CDN === '1' || ARGS.includes('--fake-cdn');
const NO_HOVER = process.env.PROBE_NO_HOVER === '1' || ARGS.includes('--no-hover');
const MBPS = Number((ARGS.find((a) => a.startsWith('--throttle=')) || '').split('=')[1] || 0);
const DPR = Number(process.env.PROBE_DPR || 1) || 1;
const HOVER_MS = Number(process.env.PROBE_HOVER_MS || 1500) || 1500;
const LATENCY_MS = 40;
const shapeDelay = (bytes) => (MBPS > 0 ? LATENCY_MS + (bytes * 8) / (MBPS * 1000) : 0);

const CACHE = path.join(tmpdir(), 'picpony-hero-fixture.json');
let live;
try {
  live = JSON.parse(readFileSync(CACHE, 'utf8'));
  console.log('using cached live fixture');
} catch {
  const res = await fetch('https://derpibooru.org/api/v1/json/search/images?q=pony&per_page=50&sf=score&sd=desc', {
    signal: AbortSignal.timeout(30_000),
  });
  const text = await res.text();
  if (!text.startsWith('{')) throw new Error(`derpibooru answered ${res.status} with non-JSON; try again later`);
  live = JSON.parse(text);
  writeFileSync(CACHE, text);
}

live.images = live.images.filter(
  (i) => ['png', 'jpg', 'jpeg', 'webp'].includes((i.format || '').toLowerCase()) && (i.width || 0) >= 2400,
);
if (!live.images.length) throw new Error('no large static images in the cached fixture');
const byId = new Map(live.images.map((i) => [i.id, i]));
console.log(
  `live fixture: ${live.images.length} static images, ids ${live.images
    .slice(0, 3)
    .map((i) => i.id)
    .join(',')}`,
);
if (MBPS > 0) console.log(`shaping the faked CDN to ${MBPS}Mbps, ${LATENCY_MS}ms latency`);

function buildCheckerboardPng(width, height, targetBytes) {
  const pixels = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const v = ((x >> 1) + (y >> 1)) % 2 ? 235 : 25;
      const offset = (y * width + x) * 3;
      pixels[offset] = v;
      pixels[offset + 1] = v;
      pixels[offset + 2] = v;
    }
  }
  let buf = encodePng(width, height, pixels, { channels: 3 });
  if (buf.length < targetBytes) {
    const pad = Buffer.alloc(Math.max(0, targetBytes - buf.length - 16), 0x41);
    const data = Buffer.concat([Buffer.from([0x70, 0x61, 0x64, 0x00]), pad]);
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const withType = Buffer.concat([Buffer.from('tEXt', 'ascii'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(withType) >>> 0, 0);
    const chunkBuf = Buffer.concat([len, withType, crc]);
    buf = Buffer.concat([buf.subarray(0, buf.length - 12), chunkBuf, buf.subarray(buf.length - 12)]);
  }
  return buf.toString('base64');
}

const RUNGS = [
  { match: /\/thumb[_a-z]*\./, w: 128, bytes: 8 * 1024 },
  { match: /\/small\./, w: 320, bytes: 25 * 1024 },
  { match: /\/medium\./, w: 800, bytes: 110 * 1024 },
  { match: /\/(large|full|tall)\./, w: 1280, bytes: 370 * 1024 },
];

let failed = false;

await withNextFixtureServer(
  {
    label: 'perf:sharpness',
    readyPath: '/',
    readyTimeoutMs: 60_000,
    upstream: {
      onRequest(_req, res, url) {
        const sendJson = (body) => {
          res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
          res.end(JSON.stringify(body));
        };
        if (url.pathname.endsWith('/search/images')) {
          sendJson(live);
          return true;
        }
        const one = /\/images\/(\d+)$/.exec(url.pathname);
        if (one) {
          sendJson({ image: byId.get(Number(one[1])) ?? live.images[0] });
          return true;
        }
        return false;
      },
    },
  },
  async ({ origin }) => {
    await withCdpSession(
      {
        width: WIDTH,
        height: 1080,
        deviceScaleFactor: DPR,
        args: process.env.PROBE_DPR ? [`--force-device-scale-factor=${process.env.PROBE_DPR}`] : [],
        profilePrefix: 'pp-sharp-',
        bypassServiceWorker: true,
        stub: null,
      },
      async ({ cdp }) => {
        await cdp.send('Runtime.enable');
        const arrivals = [];

        if (FAKE_CDN) {
          const bodies = new Map();
          for (const rung of RUNGS) {
            bodies.set(rung.w, buildCheckerboardPng(rung.w, Math.round(rung.w / 1.78), rung.bytes));
          }
          console.log(
            'faking derpicdn: ' +
              RUNGS.map((r) => `${r.w}px/${Math.round((bodies.get(r.w).length * 3) / 4 / 1024)}KB`).join(' '),
          );
          cdp.on('Fetch.requestPaused', ({ requestId, request }) => {
            const rung = RUNGS.find((r) => r.match.test(request.url)) ?? RUNGS[RUNGS.length - 1];
            const wait = shapeDelay(rung.bytes);
            const asked = Date.now();
            const fulfil = () => {
              arrivals.push({ w: rung.w, kb: Math.round(rung.bytes / 1024), ms: Date.now() - asked });
              void cdp
                .send('Fetch.fulfillRequest', {
                  requestId,
                  responseCode: 200,
                  responseHeaders: [
                    { name: 'content-type', value: 'image/png' },
                    { name: 'cache-control', value: 'no-store' },
                  ],
                  body: bodies.get(rung.w),
                })
                .catch(() => {
                  /* request cancelled on navigation */
                });
            };
            if (wait > 0) setTimeout(fulfil, wait);
            else fulfil();
          });
          await cdp.send('Fetch.enable', {
            patterns: [{ urlPattern: '*derpicdn.net*', requestStage: 'Request' }],
          });
        }

        await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
          source: `try{localStorage.setItem('picpony_motion','standard')}catch(e){}`,
        });
        await cdp.send('Page.navigate', { url: `${origin}/` });
        await sleep(9000);

        const out = await cdp.evaluate(`(async () => {
          const cards = [...document.querySelectorAll('.image-card')]
            .map((c) => ({ c, img: c.querySelector('img') }))
            .filter((x) => x.img && x.img.naturalWidth > 0)
            .sort((a, b) => b.img.naturalWidth / b.img.naturalHeight - a.img.naturalWidth / a.img.naturalHeight);
          const card = cards[0]?.c;
          const cardImg = cards[0]?.img;
          if (!cardImg) return { error: 'no decoded card image' };
          const cardInfo = {
            cssWidth: Math.round(cardImg.getBoundingClientRect().width),
            naturalWidth: cardImg.naturalWidth,
            src: (cardImg.currentSrc || '').slice(-70),
            aspect: (cardImg.naturalWidth / cardImg.naturalHeight).toFixed(2),
            dpr: window.devicePixelRatio,
          };

          const hover = ${NO_HOVER ? 'false' : 'true'};
          const link = card.querySelector('a');
          window.__hoverAt = performance.now();
          if (hover) {
            link.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerId: 1 }));
            await new Promise((r) => setTimeout(r, ${HOVER_MS}));
          }

          const hoverRequests = performance.getEntriesByType('resource')
            .filter((r) => r.startTime > window.__hoverAt)
            .map((r) => decodeURIComponent(r.name).slice(-58));

          const readFlyerBitmap = (el) => {
            if (el instanceof HTMLCanvasElement) {
              return { kind: 'canvas', naturalW: el.width, naturalH: el.height };
            }
            const imgs = el.querySelectorAll('img');
            for (let i = imgs.length - 1; i >= 0; i -= 1) {
              const img = imgs[i];
              if (img.complete && img.naturalWidth > 0 && img.naturalHeight > 0) {
                return { kind: 'img', naturalW: img.naturalWidth, naturalH: img.naturalHeight };
              }
            }
            return { kind: 'img', naturalW: 0, naturalH: 0 };
          };
          const samples = [];
          const t0 = performance.now();
          link.click();
          await new Promise((done) => {
            const step = () => {
              const fly = document.querySelector('.image-hero-flyer-image');
              const prev = document.querySelector('[data-image-detail-layer="preview"]');
              const fin = document.querySelector('[data-image-detail-layer="final"]');
              const finOn = fin && fin.naturalWidth > 0 && Number(getComputedStyle(fin).opacity) > 0.5;
              if (fly) {
                const r = fly.getBoundingClientRect();
                const bitmap = readFlyerBitmap(fly);
                samples.push({
                  t: Math.round(performance.now() - t0),
                  layer: 'flyer',
                  kind: bitmap.kind,
                  paintedW: Math.round(r.width * (window.devicePixelRatio || 1)),
                  naturalW: bitmap.naturalW,
                });
              } else {
                const p = finOn ? fin : prev;
                if (p) {
                  const r = p.getBoundingClientRect();
                  samples.push({
                    t: Math.round(performance.now() - t0),
                    layer: finOn ? 'final' : 'preview',
                    paintedW: Math.round(r.width * (window.devicePixelRatio || 1)),
                    naturalW: p.naturalWidth,
                  });
                }
              }
              if (performance.now() - t0 < 5000) requestAnimationFrame(step);
              else done();
            };
            requestAnimationFrame(step);
          });
          return {
            cardInfo,
            hoverRequests,
            samples,
            cdn: performance.getEntriesByType('resource')
              .filter((r) => r.name.includes('derpicdn') && !r.name.includes('/_next/image'))
              .map((r) => ({
                rung: (decodeURIComponent(r.name).match(/[/]([a-z_]+)[.][a-z0-9]+$/) || [])[1] || '?',
                kb: Math.round(r.transferSize / 1024) || Math.round(r.encodedBodySize / 1024),
                ms: Math.round(r.duration),
                start: Math.round(r.startTime),
              })),
            url: location.pathname,
            overlay: Boolean(document.querySelector('[data-image-detail-overlay]')),
            layers: [...document.querySelectorAll('[data-image-detail-layer]')].map((e) => ({
              layer: e.dataset.imageDetailLayer,
              naturalW: e.naturalWidth,
              opacity: getComputedStyle(e).opacity,
              complete: e.complete,
              w: (() => {
                try {
                  return new URL(e.currentSrc || e.src, location.href).searchParams.get('w');
                } catch {
                  return null;
                }
              })(),
              sizes: e.getAttribute('sizes'),
            })),
            opened: (() => {
              const host = document.querySelector('[data-image-hero-role="detail"]');
              return { id: host?.getAttribute('data-image-hero-id') };
            })(),
            heroActiveAttr: document.querySelector('[data-image-detail-hero-active]')?.getAttribute('data-image-detail-hero-active'),
            finalReady: document.querySelector('[data-image-detail-final-ready]') ? 'yes' : 'no',
          };
        })()`);

        if (out?.error) {
          console.log(out.error);
        } else {
          const c = out.cardInfo;
          console.log(`card: ${c.cssWidth}px css, bitmap ${c.naturalWidth}px, aspect ${c.aspect}, dpr ${c.dpr}`);
          console.log('  t(ms)  layer    devicePx  bitmapW  upscale');
          let prevKey = '';
          for (const s of out.samples) {
            const key = `${s.layer}:${s.naturalW}`;
            if (key === prevKey) continue;
            prevKey = key;
            const up = s.naturalW ? (s.paintedW / s.naturalW).toFixed(2) : '-';
            console.log(
              `  ${String(s.t).padStart(5)}  ${s.layer.padEnd(8)} ${String(s.paintedW).padStart(8)}  ${String(s.naturalW).padStart(7)}  ${String(up).padStart(7)}x`,
            );
          }
          if (FAKE_CDN && arrivals.length) {
            console.log('faked CDN, as served (rung, weight, held before fulfilling):');
            for (const a of arrivals) {
              console.log(
                `   ${String(a.w).padStart(4)}px ${String(a.kb).padStart(4)}KB  held ${String(a.ms).padStart(4)}ms`,
              );
            }
          }
          if (out.cdn?.length) {
            console.log('derpicdn fetches (rung, weight, duration):');
            for (const item of out.cdn) {
              console.log(
                `   ${item.rung.padEnd(8)} ${String(item.kb).padStart(4)}KB  ${String(item.ms).padStart(4)}ms  (started ${item.start}ms)`,
              );
            }
          }
          console.log('requests during hover:');
          for (const r of (out.hoverRequests || []).slice(0, 8)) console.log('   ...' + r);
          console.log('opened:', JSON.stringify(out.opened));
          console.log(
            `after: url=${out.url} overlay=${out.overlay} heroActive=${out.heroActiveAttr} finalReady=${out.finalReady}`,
          );
          for (const l of out.layers) console.log('   ' + JSON.stringify(l));
          const fly = out.samples.filter((s) => s.layer === 'flyer' && s.naturalW > 0);
          if (fly.length) {
            const worst = fly.reduce((a, b) => (b.paintedW / b.naturalW > a.paintedW / a.naturalW ? b : a));
            console.log(
              `\nflight (${fly[0].kind}): bitmap ${fly[0].naturalW}px, worst ${worst.paintedW}px painted = ` +
                `${(worst.paintedW / worst.naturalW).toFixed(2)}x upscale at t=${worst.t}ms`,
            );
          } else {
            console.log('\nflight: no flyer bitmap sampled (no flight ran)');
          }
          const last = out.samples.at(-1);
          if (last) {
            console.log(
              `\nat landing: ${last.paintedW}px painted from a ${last.naturalW}px bitmap = ${(last.paintedW / (last.naturalW || 1)).toFixed(2)}x upscale`,
            );
          }
        }

        const ASSERT = FAKE_CDN && !NO_HOVER && MBPS === 0;
        if (out?.error && ASSERT) {
          console.error(`\nFAIL: nothing was measured (${out.error}), so the assertions could not run.`);
          failed = true;
        }
        if (!out?.error && ASSERT) {
          const flyerSamples = out.samples.filter((s) => s.layer === 'flyer' && s.naturalW > 0);
          const card = out.cardInfo.naturalWidth;
          const sharpFrom = flyerSamples.findIndex((s) => s.naturalW > card);
          const sharp = sharpFrom >= 0 ? flyerSamples.slice(sharpFrom) : [];
          const worst = sharp.length ? Math.max(...sharp.map((s) => s.paintedW / s.naturalW)) : Infinity;
          if (!sharp.length) {
            console.error(
              `\nFAIL: the flight never painted more than the card's own ${card}px bitmap — ` +
                'the in-flight repaint from the final did not happen. This is the regression this probe exists for.',
            );
            failed = true;
          } else if (worst > 1.5) {
            console.error(
              `\nFAIL: after the repaint at t=${sharp[0].t}ms, flight upscale peaked at ${worst.toFixed(2)}x, over the 1.5x bound.`,
            );
            failed = true;
          } else {
            console.log(
              `\nOK: flight (${sharp[0].kind}) upgraded to a ${sharp[0].naturalW}px bitmap at t=${sharp[0].t}ms (card has ${card}px), peak ${worst.toFixed(2)}x after.`,
            );
          }
        }
      },
    );
  },
);

if (failed) process.exitCode = 1;
