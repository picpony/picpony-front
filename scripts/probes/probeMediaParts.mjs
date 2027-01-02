/** Replay the actual Range reader over a virtual clock. No network, browser, decoder or wall-time scores. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { setImmediate as flush } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { requireTypeStripping } from '../lib/tsResolve.mjs';

requireTypeStripping('perf:media');
const args = process.argv.slice(2);
const against = args.find((a) => a.startsWith('--against='))?.slice(10);
process.env.NEXT_PUBLIC_PICPONY_MEDIA_RELAY_ORIGIN = 'https://media-relay.invalid';
const { readImageParts } = await import('@/lib/mediaParts');
const baseline = against && (await import(pathToFileURL(against).href)).readImageParts;
if (against !== undefined) assert.equal(typeof baseline, 'function', '--against must export readImageParts');
const { mediaUrlFor } = await import('@/lib/mediaRoute');
const direct = 'https://derpicdn.net/img/view/2024/1/1/3000.png';
const MiB = 1024 ** 2;
const holdout = args.includes('--holdout');
const independent = args.includes('--per-request');
const packet = (holdout ? 17 : 32) * 1024;

// MiB/s per route, setup ms per request. Reads on the same origin share its capacity.
// Validation uses different sizes, packet boundaries and independently perturbed rates and delays.
const networks = args.includes('--stress')
  ? [
      ['4:1-direct', 'relay', 4, 1, 40, 40],
      ['4:1-relay', 'worker', 1, 4, 40, 40],
      ['4:1-wire', 'taiwan', 1, 4, 180, 180],
      ['delayed-head-reset', 'relay', 1, 2, 90, 70, 'late-reset'],
      ['delayed-head-stall', 'worker', 1, 2, 90, 70, 'late-stall'],
      ['post-sample-drop', 'worker', 4, 4, 90, 70, 'after'],
      ['late-second', 'relay', 5, 6, 55, 65, 'overrun'],
      ['slow-wifi', 'direct', 1, 1, 60, 60],
      ['slow-direct-stream', 'direct', 6, 6, 80, 80, 'sibling'],
    ]
  : [
      ['shared', 'direct', 4, 4, 65, 65],
      ['shared-high-rtt', 'direct', 18, 18, 240, 240],
      ['equal', 'worker', 6, 6, 45, 45],
      ['equal-high-rtt', 'taiwan', 15, 15, 210, 210],
      ['slow-link', 'relay', 0.45, 0.45, 135, 145],
      ['cold-start', 'worker', 9, 9, 30, 340],
      ['cold-direct', 'relay', 9, 9, 320, 35],
      ['faster-direct', 'relay', 8, 4, 70, 55],
      ['faster-relay', 'taiwan', 4, 8, 55, 70],
      ['slow-direct', 'worker', 0.55, 8, 110, 60],
      ['slow-relay', 'relay', 8, 0.55, 60, 110],
      ['congestion', 'worker', 8, 8, 50, 60, 'slowdown'],
      ['silent-first', 'relay', 5, 5, 70, 75, 'silent'],
      ['stuck-tail', 'worker', 4, 5, 90, 60, 'stall'],
      ['reset', 'taiwan', 6, 5, 110, 75, 'reset'],
      ['quota', 'relay', 6, 5, 110, 75, 'quota'],
    ];
const sizes = holdout ? [1_212_866, 3_660_739, 9_012_179, 23_124_307] : [MiB, 2_233_183, 5_375_507, 16 * MiB, 64 * MiB];
let seed = Number(args.find((a) => a.startsWith('--seed='))?.slice(7) ?? 3268565);
assert.ok(Number.isSafeInteger(seed));
function vary(value) {
  seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
  return holdout ? value * (0.7 + 0.6 * (seed / 2 ** 32)) : value;
}

async function replay(read, bytes, proof, [name, method, a, b, lagA, lagB, fault]) {
  const size = bytes.length;
  const speed = [vary(a), vary(b)].map((v) => (v * MiB) / 1000);
  const setup = [vary(lagA), vary(lagB)];
  const selected = method === 'direct' ? direct : mediaUrlFor(true, method)(direct);
  const active = new Set();
  const timers = new Map();
  const invalid = [];
  let time = 0,
    sent = 0,
    requests = 0,
    aborted = 0,
    discarded = 0,
    peak = 0;
  let first,
    block,
    half,
    area = 0,
    prefix = 0;
  const original = { fetch, setTimeout, clearTimeout };
  const now = Date.now;
  Date.now = () => 1_000_000 + Math.floor(time);
  globalThis.setTimeout = (fn, ms) => {
    const timer = { at: time + ms, fn };
    timers.set(timer, timer);
    return timer;
  };
  globalThis.clearTimeout = (timer) => timers.delete(timer);
  globalThis.fetch = async (url, { headers, signal }) => {
    const lane = Number(url !== direct);
    const range = new Headers(headers).get('range');
    requests++;
    // The reader catches fetch failures. Record bad requests outside that catch boundary.
    const [start, end] = range?.slice(6).split('-').map(Number) ?? [];
    if (!(start >= 0 && end >= start && end < size) || (url !== selected && url !== direct)) {
      invalid.push({ url, range });
      return new Response(null, { status: 416 });
    }
    peak = Math.max(peak, active.size + 1);
    if (selected !== direct && [...active].filter((job) => job.lane === lane).length >= (lane ? 1 : 2)) {
      invalid.push({ url, range, reason: 'route concurrency exceeded' });
    }
    if (fault === 'quota' && lane) {
      return new Promise((resolve) => setTimeout(() => resolve(new Response(null, { status: 429 })), setup[lane]));
    }
    const stream = new ReadableStream({
      start(controller) {
        const job = {
          id: requests,
          lane,
          start,
          cursor: start,
          end: end + 1,
          at: time + setup[lane],
          controller,
          pending: 0,
        };
        active.add(job);
        signal.addEventListener(
          'abort',
          () => {
            if (!active.delete(job)) return;
            aborted++;
            discarded += job.pending;
          },
          { once: true },
        );
      },
    });
    const meta = { 'content-type': 'image/png', 'content-length': String(end - start + 1) };
    if (lane) meta['content-range'] = `bytes ${start}-${end}/${size}`;
    return new Response(stream, { status: 206, headers: meta });
  };
  try {
    const result = read(selected, proof, undefined, undefined, (chunk) => {
      const n = chunk.length;
      if (n >= 128 * 1024) first ??= time;
      if (n >= MiB / 2) block ??= time;
      if (n >= size / 2) half ??= time;
      // Average time each byte became part of a continuous, decodable prefix.
      area += ((n - prefix) * time) / size;
      prefix = n;
    });
    await flush();
    // Advance to the next packet, setup completion or watchdog. Drain promises
    // before advancing again so a finished lane can claim or release ownership.
    while (active.size || timers.size) {
      const timer = [...timers.keys()].sort((x, y) => x.at - y.at)[0];
      let next = timer?.at ?? Infinity;
      const ready = [];
      for (const job of active) {
        if (job.at > time) next = Math.min(next, job.at);
        else if (job.lane && fault === 'stall' && job.cursor - job.start >= 96 * 1024) continue;
        else if (job.lane && fault === 'overrun' && job.cursor >= 2 * MiB) continue;
        else if (!job.lane && (fault === 'silent' || (fault === 'late-stall' && job.cursor >= 288 * 1024))) continue;
        else ready.push(job);
      }
      for (const job of ready) {
        const peers = independent ? 1 : ready.filter((other) => job.lane === other.lane).length;
        const slow =
          (fault === 'sibling' && job.id === 2 && job.cursor - job.start >= 128 * 1024) ||
          (!job.lane &&
            ((fault === 'slowdown' && job.cursor >= 384 * 1024) || (fault === 'after' && job.cursor >= MiB)));
        job.rate = speed[job.lane] / peers / (slow ? 12 : 1);
        job.step = Math.min(packet, job.end - job.cursor);
        next = Math.min(next, time + (job.step - job.pending) / job.rate);
      }
      assert.ok(next < 1e6 && requests <= 256, `stuck ${name}/${size}`);
      for (const job of ready) job.pending += (next - time) * job.rate;
      time = next;
      for (const job of ready) {
        if (job.pending < job.step - 1e-6) continue;
        job.pending = 0;
        job.controller.enqueue(bytes.subarray(job.cursor, job.cursor + job.step));
        job.cursor += job.step;
        sent += job.step;
        if (job.cursor === job.end) {
          active.delete(job);
          job.controller.close();
        } else if (
          (fault === 'reset' && job.lane && job.cursor - job.start >= 128 * 1024) ||
          (fault === 'late-reset' && !job.lane && job.cursor >= 288 * 1024)
        ) {
          active.delete(job);
          setTimeout(() => job.controller.error(new Error('reset')), 1);
        }
      }
      if (timer?.at === time && timers.delete(timer)) timer.fn();
      await flush();
    }
    const file = await result;
    assert.deepEqual(invalid, []);
    assert.equal(file.length, size);
    assert.equal(prefix, size);
    assert.ok(peak <= 3 && sent === size, JSON.stringify({ name, size, peak, sent, requests }));
    return {
      name,
      peak,
      size,
      first,
      block,
      half,
      area,
      finish: time,
      requests,
      aborted,
      sent,
      discarded: Math.round(discarded),
    };
  } finally {
    Date.now = now;
    Object.assign(globalThis, original);
  }
}

const samples = [];
const reference = [];
for (const size of sizes) {
  const bytes = new Uint8Array(size);
  for (let i = 0; i < size; i++) bytes[i] = i % 251;
  const proof = { size, sha512_hash: createHash('sha512').update(bytes).digest('hex') };
  for (const profile of networks) {
    if (baseline) {
      const saved = seed;
      reference.push(await replay(baseline, bytes, proof, profile));
      seed = saved;
    }
    samples.push(await replay(readImageParts, bytes, proof, profile));
  }
}

if (args.includes('--json')) console.log(JSON.stringify({ samples, reference }, null, 2));
else {
  const total = (rows, key) => rows.reduce((n, r) => n + r[key], 0);
  for (const [label, rows] of [
    ['reference', reference],
    ['current', samples],
  ]) {
    if (!rows.length) continue;
    console.log(label, {
      cases: rows.length,
      requests: total(rows, 'requests'),
      aborts: total(rows, 'aborted'),
      delivered: total(rows, 'sent'),
      partialPackets: total(rows, 'discarded'),
    });
  }
  if (baseline) {
    console.log('Paired time ratios (current / reference):');
    for (const key of ['first', 'block', 'half', 'area', 'finish']) {
      const ratios = samples.map((s, i) => s[key] / reference[i][key]).sort((a, b) => a - b);
      const geometric = Math.exp(ratios.reduce((sum, x) => sum + Math.log(x), 0) / ratios.length);
      console.log(key, { geometric, p95: ratios[Math.ceil(0.95 * ratios.length) - 1], worst: ratios.at(-1) });
    }
  } else
    console.table(
      samples.map(({ name, size, first, finish, requests }) => ({
        name,
        size,
        first: Math.round(first),
        finish: Math.round(finish),
        requests,
      })),
    );
}
