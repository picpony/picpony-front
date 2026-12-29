/* Real React + Edge checks for where focus goes when content leaves (F7 FX3): `PresenceList`'s
 * removal focus on every tier — a focus inside a leaving entry goes to the same control of the
 * entry now in its place, else of the one before it, else to `fallbackFocus`; a lost focus is
 * placed only for a removal the call site claimed (`claimFocus`); a live focus is never moved —
 * and `PresenceBlock`'s, and `Tabs`' roving tab stop moved after the commit's read, never written
 * by React during a switch. Run: bun run test:presence */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { REPO_ROOT, runComponentBrowserTest } from './lib/harness.mjs';

const virtual = {
  '@/lib/appearance': `exports.MOTION_SPEED_SCALE={fast:0.7,default:1,slow:1.4};exports.motionTier=()=>window.__tier||'standard';exports.scaledMs=x=>window.__tier==='off'?0:x;`,
  '@/lib/hooks': `exports.useMediaQuery=()=>false;`,
  '@/lib/motionLazy': `exports.TabPanesMotion=()=>null;`,
  '@/lib/pageEndMotion': 'exports.trackPageEnd=()=>({height:0,commit(){},disconnect(){}});',
  './LoadingIndicator': 'exports.PageLoadingIndicator=()=>null;',
  './EmptyState': 'module.exports=()=>null;',
  './ErrorRetry': 'module.exports=()=>null;',
};

const entry = `
import React, {useRef, useState} from 'react';
import {createRoot} from 'react-dom/client';
import {flushSync} from 'react-dom';
import DataTable from '@/components/DataTable';
import PresenceList from '@/components/PresenceList';
import PresenceBlock from '@/components/PresenceBlock';
import Tabs from '@/components/Tabs';
import {bindPageEnd, isPageLoading} from '@/lib/pageLoadingHold';
window.pageLoading={bindPageEnd,isPageLoading};
const START = ['a','b','c'];
const BATCH = Array.from({length:32},(_,index)=>String(index));
function Row({id, busy}){
  return <li data-presence-key={id} id={'row-'+id}>
    <input type="checkbox" aria-label={'开关 '+id} disabled={busy}/>
    <button id={'menu-'+id} aria-label={'更多 '+id}>⋮</button>
  </li>;
}
function Fixture(){
  const [rows,setRows]=useState(START);
  const [busy,setBusy]=useState(null);
  const [blockShown,setBlockShown]=useState(true);
  const [tab,setTab]=useState('one');
  const list=useRef(null);
  window.fx={
    remove:(id)=>flushSync(()=>setRows((r)=>r.filter((x)=>x!==id))),
    reset:()=>flushSync(()=>{setRows(START);setBusy(null);}),
    busy:(id)=>flushSync(()=>setBusy(id)),
    claim:(ids)=>{window.__release=list.current.claimFocus(ids);},
    release:()=>window.__release&&window.__release(),
    hideBlock:()=>flushSync(()=>setBlockShown(false)),
    tab:(v)=>flushSync(()=>setTab(v)),
  };
  return <main>
    <h1 id="title">标题</h1>
    <button id="elsewhere">别处</button>
    <PresenceList ref={list} items={rows} getKey={(x)=>x} fallbackFocus={()=>document.getElementById('empty-heading')}>
      {(entries,ref)=><div style={{position:'relative'}}><ul ref={ref}>{entries.map(({item,key})=><Row key={key} id={item} busy={busy===item}/>)}</ul>
        {rows.length===0 && <h2 id="empty-heading">空了</h2>}</div>}
    </PresenceList>
    <div style={{position:'relative'}}>
      <PresenceBlock show={blockShown} fallbackFocus={()=>document.getElementById('block-landing')}>
        <div><button id="in-block">块内</button></div>
      </PresenceBlock>
      <h2 id="block-landing">块的去处</h2>
    </div>
    <Tabs label="标签" tabs={[{value:'one',label:'一'},{value:'two',label:'二'},{value:'three',label:'三'}]} value={tab} onChange={setTab}/>
  </main>;
}
function BatchFixture(){
  const [rows,setRows]=useState(BATCH);
  const [filter,setFilter]=useState(0);
  const [shown,setShown]=useState(true);
  const list=useRef(null);
  window.batch={
    remove:(count)=>flushSync(()=>setRows(BATCH.slice(count))),
    reset:()=>flushSync(()=>{setRows(BATCH);setShown(true);}),
    replace:()=>flushSync(()=>{setFilter(key=>key+1);setRows(BATCH);}),
    restore:()=>flushSync(()=>setRows(BATCH)),
    show:(value)=>flushSync(()=>setShown(value)),
    claim:(ids)=>list.current.claimFocus(ids),
  };
  return <section data-page-content>
    <div data-tab-panel>
      <div id="batch-pane" data-tab-pane="batch" data-tab-pane-active={shown?'':undefined}>
        <PresenceList ref={list} resetKey={filter} items={rows} getKey={(id)=>id}>
          {(entries,ref)=><ul id="batch-list" ref={ref}>{entries.map(({item,key})=>
            <li key={key} id={'batch-row-'+item} data-presence-key={key} className="m3-row batch-row">
              <button id={'batch-control-'+item}>{item}</button>
            </li>)}</ul>}
        </PresenceList>
      </div>
    </div>
    <p id="batch-follower">After the list</p>
  </section>;
}
function TableFixture(){
  const [rows,setRows]=useState(BATCH);
  const [paging,setPaging]=useState(false);
  window.table={
    rows:(value)=>flushSync(()=>setRows(value)),
    paging:(value)=>flushSync(()=>setPaging(value)),
  };
  return <section data-page-content id="records">
    <DataTable rows={rows} rowKey={id=>id} paging={paging} columns={[
      {key:'title',header:'记录',primary:true,render:id=>id==='5'?<a href="#">详情</a>:id},
      {key:'actions',header:'操作',actions:true,render:id=><>
        <button disabled={id==='1'} id={'edit-'+id}>编辑</button>
        <button id={'delete-'+id}>删除</button>
      </>},
    ]}/>
  </section>;
}
createRoot(document.getElementById('root')).render(<><Fixture/><BatchFixture/><TableFixture/></>);`;

// Run the actual grouped-row and hidden-header selectors, without a production build.
const globals = readFileSync(path.join(REPO_ROOT, 'app/globals.css'), 'utf8');
const rowStyles = globals.match(
  /^\.m3-row \{[\s\S]*?^@supports not \(grid-template-columns: subgrid\)[\s\S]*?^\}/m,
)?.[0];
if (!rowStyles) throw new Error('Missing grouped-row CSS');

const html = `<!doctype html><html lang="zh-CN"><head><style>
  ${rowStyles}
  #records { width: 360px; --radius-xs: 4px; --radius-lg: 16px; }
  #records [data-table-header] { display: none; }
  #records [data-presence-key] { display: flex; height: 36px; }
  #batch-list { margin: 0; padding: 0; list-style: none; width: 500px; }
  .batch-row { box-sizing: border-box; height: 32px; }
  .batch-row.m3-row { margin-top: 2px; border-radius: 4px; }
  .batch-row.m3-row:not(.m3-row ~ .m3-row) { margin-top: 0; border-start-start-radius: 24px; border-start-end-radius: 24px; }
  .batch-row.m3-row:not(:has(~ .m3-row)) { border-end-start-radius: 24px; border-end-end-radius: 24px; }
  @media (min-width: 600px) { .batch-row { padding-inline: 8px; } }
  #batch-pane:not([data-tab-pane-active]):not([data-tab-pane-entering]):not([data-tab-pane-leaving]),
  #batch-pane[data-tab-pane-done] { content-visibility: hidden; position: absolute; visibility: hidden; }
</style></head><body><div id="root"></div><script src="/app.js"></script></body></html>`;

await runComponentBrowserTest({
  entry,
  virtual,
  html,
  pyScript: path.join(import.meta.dirname, 'presenceFocus.py'),
  filename: 'presence-bundle',
});
