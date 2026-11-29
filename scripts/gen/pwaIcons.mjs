/**
 * PWA icons: default (or `--check`) verifies that every generated icon PNG exists with the
 * expected IHDR dimensions and its inputs are present; `--write` regenerates them from
 * `public/icon-128.png` and `--md-sys-color-surface` in `app/globals.css`.
 */
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { readPngDimensions } from '../lib/png.mjs';
import { resolveRepoPath } from '../lib/tsResolve.mjs';

const args = process.argv.slice(2);
let writing = false;
let checking = false;
for (const arg of args) {
  if (arg === '--write') writing = true;
  else if (arg === '--check') checking = true;
  else {
    console.error(`icons: unknown option ${JSON.stringify(arg)} (expected --check or --write)`);
    process.exit(1);
  }
}
if (writing && checking) {
  console.error('icons: choose --check or --write, not both');
  process.exit(1);
}

const SOURCE_PATH = resolveRepoPath('public', 'icon-128.png');
const GLOBALS_PATH = resolveRepoPath('app', 'globals.css');
const EXPECTED = [
  ['public/icon-192.png', 192, 192],
  ['public/icon-512.png', 512, 512],
  ['public/icon-maskable-512.png', 512, 512],
];

const css = await readFile(GLOBALS_PATH, 'utf8');
const background = css.match(/--md-sys-color-surface:\s*(#[\da-f]{6});/i)?.[1];
if (!background) {
  console.error('icons: missing default --md-sys-color-surface token in app/globals.css');
  process.exit(1);
}
if (!existsSync(SOURCE_PATH)) {
  console.error('icons: missing source icon public/icon-128.png');
  process.exit(1);
}

if (!writing) {
  const problems = [];
  for (const [rel, wantWidth, wantHeight] of EXPECTED) {
    const full = resolveRepoPath(rel);
    if (!existsSync(full)) {
      problems.push(`${rel} is missing — run \`bun run icons:write\``);
      continue;
    }
    try {
      const { width, height } = readPngDimensions(full);
      if (width !== wantWidth || height !== wantHeight) {
        problems.push(
          `${rel} is ${width}x${height}, expected ${wantWidth}x${wantHeight} — run \`bun run icons:write\``,
        );
      }
    } catch (error) {
      problems.push(`${rel} is invalid PNG (${error.message}) — run \`bun run icons:write\``);
    }
  }
  if (problems.length) {
    for (const problem of problems) console.error(`icons: ${problem}`);
    process.exit(1);
  }
  console.log('PWA icons are current (192, 512, maskable 512)');
  process.exit(0);
}

const { default: sharp } = await import('sharp');
const source = await readFile(SOURCE_PATH);
for (const size of [192, 512]) {
  await sharp(source)
    .resize(size, size)
    .png()
    .toFile(resolveRepoPath('public', `icon-${size}.png`));
}
// A 56% square fits wholly within the maskable 80%-diameter circular safe area.
const markSize = Math.floor(512 * 0.56);
const mark = await sharp(source).resize(markSize, markSize).png().toBuffer();
// Installed-app artwork precedes CSS; use the default surface from the theme authority.
await sharp({ create: { width: 512, height: 512, channels: 4, background } })
  .composite([{ input: mark, gravity: 'centre' }])
  .png()
  .toFile(resolveRepoPath('public', 'icon-maskable-512.png'));
console.log('PWA icons written: 192, 512, maskable 512');
