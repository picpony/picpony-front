/**
 * Captures a PNG screenshot of one route against the audit's fixtures.
 *
 * Usage:
 *   bun run net:shot -- [route] [outPath] [--auth]
 *   node scripts/audit/netAuditShot.mjs --route=/user/1 --out=out.png --auth
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { withCdpSession } from '../lib/cdpHarness.mjs';
import { withNextFixtureServer } from '../lib/nextServer.mjs';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const rawArgs = process.argv.slice(2);
const flagValue = (name) => {
  const hit = rawArgs.find((arg) => arg.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : null;
};
const positional = rawArgs.filter((arg) => !arg.startsWith('--'));

const route = flagValue('route') ?? positional[0] ?? '/';
const outPath = path.resolve(flagValue('out') ?? positional[1] ?? path.join(tmpdir(), 'picpony-shot.png'));
const authed = rawArgs.includes('--auth');

await withNextFixtureServer({ label: 'net:shot', readyPath: '/policy' }, async ({ origin }) => {
  await withCdpSession({ width: 1440, height: 1400, profilePrefix: 'picpony-shot-' }, async ({ cdp }) => {
    const userInfo = JSON.stringify({
      token: 'shot',
      id: 1,
      username: 'fixture',
      api_key: 'k',
      role: 'user',
    });
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `try{localStorage.setItem('picpony_motion','standard');${
        authed ? `localStorage.setItem('user_info', ${JSON.stringify(userInfo)});` : ''
      }}catch(e){}`,
    });
    const nav = await cdp.send('Page.navigate', { url: `${origin}${route}` });
    if (nav?.errorText) throw new Error(`navigate failed: ${nav.errorText}`);
    await sleep(5000);
    const where = await cdp.evaluate('location.pathname + " | " + document.title');
    const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
    mkdirSync(path.dirname(outPath), { recursive: true });
    writeFileSync(outPath, Buffer.from(shot.data, 'base64'));
    console.log(`${where ?? '?'}\n${outPath}`);
  });
});
