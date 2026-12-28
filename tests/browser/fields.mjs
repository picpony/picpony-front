/* Exercise real field primitives against the compiled global stylesheet. No app route,
 * external requests or per-control CSS. Run after bun run build. */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { REPO_ROOT, runComponentBrowserTest } from './lib/harness.mjs';
import { assertNextBuild } from '../../scripts/lib/nextServer.mjs';

assertNextBuild(REPO_ROOT, 'test:fields');
const staticRoot = path.join(REPO_ROOT, '.next', 'static');
const chunks = path.join(staticRoot, 'chunks');
const routes = {};
const links = [];
const fonts = [];
for (const name of readdirSync(chunks)) {
  if (!name.endsWith('.css')) continue;
  const body = readFileSync(path.join(chunks, name), 'utf8');
  if (!body.includes('.m3-field[') && !body.includes('--font-')) continue;
  const href = `/chunks/${name}`;
  routes[href] = { body, contentType: 'text/css' };
  links.push(`<link rel="stylesheet" href="${href}">`);
  for (const [, token] of body.matchAll(/\.([\w-]+)\{--font-(?:noto-sc|geist-sans|geist-mono):/g)) fonts.push(token);
}
for (const name of readdirSync(path.join(staticRoot, 'media'))) {
  if (name.endsWith('.woff2'))
    routes[`/media/${name}`] = () => ({
      body: readFileSync(path.join(staticRoot, 'media', name)),
      contentType: 'font/woff2',
    });
}

const virtual = {
  /* Exercise the real swatch, portal and editor. Only the HCT colour calculations are fixtures. */
  'next/dynamic': "module.exports=require('react').lazy;",
  '@/lib/paletteLazy': `exports.usePaletteTools=()=>({hctOf:()=>({hue:0,chroma:1,tone:60}),maxChroma:()=>1,hexFromHct:()=>'#808080'});`,
  '@/components/PalettePreview': 'module.exports=()=>null;',
  '@/lib/appearance': `exports.MOTION_SPEED_SCALE={fast:1,default:1,slow:1};exports.motionTier=()=> 'off';exports.motionScale=()=>0;exports.scaledMs=()=>0;exports.useScheme=()=>'light';`,
  '@/lib/historyLayers': "const React=require('react');exports.useHistoryLayer=()=>React.useRef(null);",
  '@/lib/hooks': 'exports.useMediaQuery=()=>false;',
  '@/lib/hero':
    'exports.isImageHeroTransitionRunning=()=>false;exports.waitForImageHeroTransition=()=>Promise.resolve();',
};

const entry = `
import React, {useState} from 'react';
import {createRoot} from 'react-dom/client';
import {Field,Input,Textarea} from '@/components/Input';
import Button from '@/components/Button';
import CodeInput from '@/components/CodeInput';
import ColorField, {isHexColor} from '@/components/admin/ColorField';
import Select from '@/components/Select';
import SearchInput from '@/components/SearchInput';
import ToggleSwitch from '@/components/ToggleSwitch';
import Radio from '@/components/Radio';
import Checkbox from '@/components/Checkbox';
import {BRAND_SEED} from '@/lib/paletteSpec';
window.completedCodes = [];
function Controls() {
  const [code,setCode]=useState('258');
  const [text,setText]=useState('分享日常速写，也记录每张作品背后的故事。');
  const [kind,setKind]=useState('sketch');
  const [search,setSearch]=useState('');
  const [sort,setSort]=useState('new');
  const [colour,setColour]=useState(BRAND_SEED);
  const [updates,setUpdates]=useState(true);
  const [mail,setMail]=useState('cloud@');
  const [mode,setMode]=useState('public');
  const [reply,setReply]=useState(true);
  return <main>
    <section><h2>个人资料</h2>
      <div className="pair"><Input label="昵称" defaultValue="云朵画室" required helper="显示在个人主页和作品下方"/>
        <Select label="创作分类" options={[{value:"sketch",label:"绘画"},{value:"photo",label:"摄影"}]} value={kind} onChange={setKind}/></div>
      <div className="pair"><Input type="date" label="生日" value="" onChange={()=>{}}/>
        <ColorField label="主题颜色" value={colour} onChange={setColour} error={isHexColor(colour)?undefined:"请修正主题颜色"}/></div>
      <Textarea label="个人简介" value={text} rows={3} maxLength={120} onChange={e=>setText(e.target.value)} helper="选填" count={{value:text.length,max:120}}/>
      <fieldset><legend className="text-label-l mb-2">作品可见范围</legend>
        <div className="flex flex-wrap items-center gap-4">
          <Radio name="visible" label="所有人" value="public" checked={mode==="public"} onChange={()=>setMode("public")}/>
          <Radio name="visible" label="仅自己" value="private" checked={mode==="private"} onChange={()=>setMode("private")}/>
        </div>
      </fieldset>
      <Checkbox label="允许他人评论" checked={reply} onChange={setReply}/>
      <ToggleSwitch layout="row" label="公开作品动态" description="在个人主页显示最近发布的作品" checked={updates} onChange={setUpdates}/>
    </section>
    <section><h2>账号验证</h2>
      <Input label="邮箱地址" type="email" helper="用于接收验证码" value={mail} onChange={e=>setMail(e.target.value)} error={mail.endsWith("@")?"请填写完整的邮箱地址":undefined}/>
      <div className="code"><h3>邮箱验证码</h3><Field helper="请输入收到的六位数字">
        <CodeInput value={code} onChange={setCode} onComplete={value=>window.completedCodes.push(value)}/>
      </Field></div>
      <Input label="新密码" type="password" defaultValue="demo-only" autoComplete="new-password"/>
    </section>
    <section><h2>搜索与筛选</h2>
      <SearchInput variant="search" aria-label="搜索作品" placeholder="搜索作品或标签" value={search} onChange={setSearch}/>
      <div className="bar"><SearchInput className="flex-1" placeholder="筛选作者" value="" onChange={()=>{}}/><Select aria-label="排序" value={sort} options={[{value:"new",label:"最新发布"},{value:"fav",label:"收藏最多"}]} onChange={setSort} size="sm" shape="pill"/></div>
      <div data-contrast-check="" className="flex flex-wrap gap-2">
        <Button variant="danger">删除</Button><Button variant="success">通过</Button><Button variant="warning">警告</Button>
      </div>
    </section>
  </main>;
}
createRoot(document.getElementById('root')).render(<Controls/>);`;

const html = `<!doctype html><html lang="zh-CN" data-os="windows" data-motion="off" class="${fonts.join(' ')}"><head>
  <meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${links.join('')}
  <style>
    body {font-family:var(--font-geist-sans),var(--font-han);color:var(--md-sys-color-on-surface);background:var(--md-sys-color-surface)}
    main {display:grid;grid-template-columns:1fr 1fr;align-items:start;max-width:960px;gap:24px;margin:auto;padding:24px}
    section {display:grid;grid-template-columns:minmax(0,1fr);gap:16px;min-width:0;background:var(--md-sys-color-surface-container-low);padding:24px;border-radius:var(--radius-lg)}
    section:first-child {grid-row:span 2;align-self:stretch;align-content:start}
    h2 {font-size:var(--text-title-l);font-weight:var(--text-title-l--font-weight);line-height:var(--text-title-l--line-height)}
    h3 {font-size:var(--text-label-l);font-weight:var(--text-label-l--font-weight);margin-bottom:8px}
    .code {width:fit-content;min-width:0;max-width:100%}
    .pair {display:grid;grid-template-columns:1fr 1fr;gap:16px}
    .bar {display:flex;gap:12px;align-items:center}
    @media(max-width:820px){main, .pair {grid-template-columns:minmax(0,1fr)}main,section {padding:16px;gap:16px}}
  </style></head><body><div id="root"></div><script src="/app.js"></script></body></html>`;

await runComponentBrowserTest({
  entry,
  html,
  virtual,
  routes,
  packages: { overlayscrollbars: 'overlayscrollbars/overlayscrollbars.cjs.js' },
  pyScript: path.join(import.meta.dirname, 'fields.py'),
  filename: 'fields',
});
