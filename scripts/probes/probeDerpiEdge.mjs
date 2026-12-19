/**
 * Standalone Cloudflare module Worker. Paste into a temporary Worker and open / over HTTPS.
 * No bindings or PicPony changes. Remove the trial after testing.
 */
// Keep the original /sample.png endpoint. Only these exact CDN objects may be requested.
const samples = [
  {
    path: '/sample.png',
    url: 'https://derpicdn.net/img/view/2019/3/1/1974132.png',
    bytes: 1793803,
    sha256: 'c35ec79cf7bb4b771ab5068ff7961543e5bbf1ba045656b12c762df175fe5b29',
  },
  {
    path: '/sample/702641.png',
    url: 'https://derpicdn.net/img/view/2014/8/18/702641.png',
    bytes: 5375507,
    sha256: '01988e577ce9edcc8234e724a9dea06f45cdc9cdf1c750469867abcf5c2b83b4',
  },
  {
    path: '/sample/2885793.png',
    url: 'https://derpicdn.net/img/view/2022/6/12/2885793.png',
    bytes: 10018747,
    sha256: 'c9e0fff37053a409d9260bd223fe859ce29ebc22da91ceb2c44f813cc6d3f0b3',
  },
  {
    path: '/sample/2835111.png',
    url: 'https://derpicdn.net/img/view/2022/3/30/2835111.png',
    bytes: 20181235,
    sha256: 'c19583fac706f8540737d8291d18685d896f7fde2bcbdf4941c9bbecf0517d18',
  },
];

const worker = {
  async fetch(request) {
    const { pathname, search } = new URL(request.url);
    if (request.method !== 'GET') return new Response(null, { status: 405, headers: { Allow: 'GET' } });
    const sample = samples.find((item) => item.path === pathname);
    if (search || (pathname !== '/' && !sample)) return new Response(null, { status: 404 });
    const headers = { 'Cache-Control': 'no-store, no-transform', 'X-Content-Type-Options': 'nosniff' };
    if (!sample) {
      return new Response(page, {
        headers: {
          ...headers,
          'Content-Type': 'text/html; charset=utf-8',
          'Referrer-Policy': 'no-referrer',
          'X-Robots-Tag': 'noindex',
          'Content-Security-Policy':
            "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self' https://derpicdn.net; frame-ancestors 'none'; base-uri 'none'",
        },
      });
    }

    // Never proxy a supplied URL, forward cookies or follow a redirect. Pass the stream through untouched.
    try {
      const upstream = await fetch(sample.url, { redirect: 'manual' });
      if (upstream.status !== 200 || upstream.headers.get('Content-Type')?.split(';')[0] !== 'image/png') {
        await upstream.body?.cancel();
        return new Response('回源异常：HTTP ' + upstream.status, { status: 502, headers });
      }
      return new Response(upstream.body, {
        headers: { ...headers, 'Content-Type': 'image/png', 'X-Edge': request.cf?.colo ?? 'local' },
      });
    } catch {
      return new Response('无法连接 DerpiCDN', { status: 502, headers });
    }
  },
};
export default worker;

const page = `<!doctype html>
<html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>原图线路对比 · PicPony</title>
<style>
  :root { --md-sys-color-surface:#fff8f6; --md-sys-color-on-surface:#221a15; --md-sys-color-primary:#fdcad3;
    --md-sys-color-on-primary:#65032a; --md-sys-color-primary-ink:#a93d5c; --md-sys-color-outline-variant:#d7c2b9; }
  body { margin:0; background:var(--md-sys-color-surface); color:var(--md-sys-color-on-surface);
    font: .875rem/1.5 "PingFang SC", "Microsoft YaHei", sans-serif; font-variant-numeric:tabular-nums; }
  main { max-width:40rem; margin:6vh auto; padding:0 16px; }
  header, .controls { display:flex; align-items:center; justify-content:space-between; gap:12px; }
  header { border-top:4px solid; padding-top:12px; color:var(--md-sys-color-primary-ink); font:bold 1rem/1.5 Georgia,serif; }
  h1 { font-size:2rem; line-height:1.25; margin:32px 0 8px; }
  label { display:block; margin:24px 0 8px; font-weight:bold; }
  select, button { font:inherit; color:inherit; padding:12px 16px; cursor:pointer; }
  select { flex:1; min-width:0; background:inherit; border:1px solid var(--md-sys-color-outline-variant); border-radius:12px; }
  button { background:var(--md-sys-color-primary); color:var(--md-sys-color-on-primary); border:0;
    border-radius:32px; font-weight:bold; padding-inline:24px; }
  button:hover { outline:2px solid currentColor; }
  output { display:block; margin-top:16px; color:var(--md-sys-color-primary-ink); font-weight:bold; }
  progress { width:100%; height:8px; accent-color:var(--md-sys-color-primary-ink); }
  table { width:100%; border-collapse:collapse; margin-top:24px; }
  th,td { padding:12px 0; border-bottom:1px solid var(--md-sys-color-outline-variant); text-align:right; }
  :is(th,td):first-child { text-align:left; }
  .sample { padding-top:20px; font-weight:bold; color:var(--md-sys-color-primary-ink); }
  .sample span { float:right; }
  @media (max-width:28rem) { table { font-size:.75rem; } button,select { padding-inline:12px; } }
</style>
<main>
  <header><span>PicPony / Network</span><span>PNG · A/B</span></header>
  <h1>原图线路对比</h1>
  每张图按「直连 → Worker → Worker → 直连」依次下载，校验文件和解码，不自动切线。
  <label for="sample">测试样本</label>
  <div class="controls">
    <select id="sample"></select>
    <button type="button">开始测试</button>
  </div>
  <p id="cost"></p>
  <output></output>
  <progress aria-label="当前原图下载进度" hidden></progress>
  <table hidden>
    <thead><tr><th>线路</th><th>收到响应</th><th>完整下载</th><th>平均速度</th></tr></thead>
    <tbody></tbody>
  </table>
</main>
<script type="module">
const samples = ${JSON.stringify(samples)};
const choice = document.querySelector('select');
const button = document.querySelector('button');
const output = document.querySelector('output');
const progress = document.querySelector('progress');
const rows = document.querySelector('tbody');
const seconds = ms => (ms / 1000).toFixed(2) + ' 秒';
const speed = (bytes, ms) => (bytes / 1000 / ms).toFixed(2) + ' MB/s';
const title = sample => (sample.bytes / 1e6).toFixed(2) + ' MB · #' + sample.url.split('/').pop().split('.')[0];
const selected = () => samples.filter(s => choice.value === 'all' || choice.value === s.path);
const order = [false, true, true, false];
let active;

for (const sample of samples) choice.add(new Option(title(sample), sample.path));
choice.add(new Option('全部 ' + samples.length + ' 张', 'all'));
function showCost() {
  const bytes = selected().reduce((sum, s) => sum + s.bytes, 0) * order.length;
  document.querySelector('#cost').textContent = '预计流量 ' + (bytes / 1e6).toFixed(1) + ' MB · 仅在点击后下载';
  document.querySelector('table').hidden = true;
  output.textContent = '';
}
choice.onchange = showCost;
showCost();

async function measure(sample, edge, controller) {
  const { signal } = controller;
  const row = rows.insertRow();
  const label = row.insertCell();
  label.textContent = edge ? 'Worker' : '直连';
  const status = row.insertCell();
  status.colSpan = 3;
  status.textContent = '连接中…';
  progress.max = sample.bytes;
  progress.value = 0;
  // A large file can take minutes. Only an idle connection should time out.
  let timer;
  function resetTimeout() {
    clearTimeout(timer);
    timer = setTimeout(() => controller.abort('连续 45 秒未收到数据'), 45000);
  }
  try {
    resetTimeout();
    const start = performance.now();
    const response = await fetch(edge ? sample.path : sample.url, {
      credentials:'omit', cache:'no-store', redirect:'error', signal,
    });
    const first = performance.now() - start;
    if (!response.ok) throw new Error(edge && response.status === 502 ? await response.text() : 'HTTP ' + response.status);
    if (edge) label.textContent += ' · ' + response.headers.get('X-Edge');
    status.textContent = '正在下载…';
    const reader = response.body.getReader();
    const bytes = new Uint8Array(sample.bytes);
    let received = 0, painted = 0;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value.byteLength) continue;
      if (received + value.byteLength > sample.bytes) {
        await reader.cancel();
        throw new Error('文件超出预期大小');
      }
      resetTimeout();
      bytes.set(value, received);
      received += value.byteLength;
      const elapsed = performance.now() - start;
      if (elapsed - painted >= 200) {
        progress.value = received;
        status.textContent = Math.floor(received * 100 / sample.bytes) + '% · ' + speed(received, elapsed);
        painted = elapsed;
      }
    }
    const total = performance.now() - start;
    clearTimeout(timer);
    if (received !== sample.bytes) throw new Error('文件不完整');
    progress.value = received;
    status.textContent = '正在校验…';
    const hash = await crypto.subtle.digest('SHA-256', bytes);
    const hex = Array.from(new Uint8Array(hash), n => n.toString(16).padStart(2,'0')).join('');
    if (hex !== sample.sha256) throw new Error('文件不一致');
    signal.throwIfAborted();
    (await createImageBitmap(new Blob([bytes], { type:'image/png' }))).close();
    signal.throwIfAborted();
    status.colSpan = 1;
    status.textContent = seconds(first);
    row.insertCell().textContent = seconds(total);
    row.insertCell().textContent = speed(received, total);
    return total;
  } catch (error) {
    status.textContent = signal.aborted ? signal.reason : error.message;
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function run(batch) {
  let step = 0, direct = 0, worker = 0, complete = 0;
  for (const sample of batch) {
    const heading = rows.insertRow().insertCell();
    heading.colSpan = 4;
    heading.className = 'sample';
    heading.textContent = title(sample);
    const result = heading.appendChild(document.createElement('span'));
    const times = [];
    for (const edge of order) {
      output.textContent = ++step + ' / ' + batch.length * order.length + ' · ' + title(sample) + (edge ? ' · Worker' : ' · 直连');
      active = new AbortController();
      times.push(await measure(sample, edge, active));
      if (active.signal.reason === '已停止') return '已停止，未完成的测试不计入比较。';
    }
    if (times.includes(null)) {
      result.textContent = '样本不完整';
      continue;
    }
    const [a, b, c, d] = times;
    direct += a + d;
    worker += b + c;
    complete++;
    if (b < a && c < d) result.textContent = 'Worker ' + ((a + d) / (b + c)).toFixed(2) + '×';
    else if (a < b && d < c) result.textContent = '直连 ' + ((b + c) / (a + d)).toFixed(2) + '×';
    else result.textContent = '两轮结果不一致';
  }
  if (complete < batch.length) return '完整样本 ' + complete + ' / ' + batch.length + '，不比较总耗时。';
  return '下载总耗时：直连 ' + seconds(direct) + ' · Worker ' + seconds(worker);
}

button.onclick = async () => {
  if (active) return active.abort('已停止');
  rows.replaceChildren();
  document.querySelector('table').hidden = false;
  progress.hidden = false;
  choice.disabled = true;
  button.textContent = '停止测试';
  try {
    output.textContent = await run(selected());
  } finally {
    active = null;
    choice.disabled = false;
    progress.hidden = true;
    button.textContent = '重新测试';
  }
};
</script></html>`;
