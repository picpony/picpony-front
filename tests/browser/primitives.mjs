/* Real React + Edge checks for the design-system primitives' behaviour contracts:
 * busy buttons keep focus and block activation, toggle semantics, chip and drop-zone
 * structure, the labelled Select, Menu focus return, manual tab activation, one-time-code
 * autofill, badge/checkbox entrance rules, the cursor pager, switch naming, the `fill`
 * heading, avatar retry, the sign-in state, clearable search, the password toggle and the
 * shared combobox contract. The primitives are real; only the seams that would pull in the
 * motion engine, routing or the session (appearance, motion, history layers, auth) are
 * fixtures. No stylesheet: these are behaviour checks; geometry checks live in the
 * browser probes. */
import path from 'node:path';
import { runComponentBrowserTest } from './lib/harness.mjs';

const AVATAR_URL = '/api/v1/media/avatar.png';
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

const virtual = {
  'next/dynamic': `module.exports=()=>()=>null;`,
  'next/link': `const React=require('react');module.exports=({children,scroll,prefetch,onNavigate,...props})=>React.createElement('a',{...props,'data-scroll':String(scroll)},children);`,
  /* ColorSwatch's dialog (components/Input.tsx) loads on demand and carries the HCT tools; no fixture here opens it. */
  './ColorPicker': `module.exports=()=>null;`,
  '@/lib/appearance': `exports.MOTION_SPEED_SCALE={fast:1,default:1,slow:1};exports.motionTier=()=>window.tier??'off';exports.motionScale=()=>exports.motionTier()==='off'?0:1;exports.scaledMs=x=>x;exports.glyphMotion=()=>false;
    exports.useMotionTier=exports.motionTier;exports.useMotionScale=exports.motionScale;`,
  '@/lib/motionLazy': `exports.TabPanesMotion=()=>null;`,
  '@/lib/hooks': `exports.useMediaQuery=()=>false;`,
  '@/lib/historyLayers': `const React=require('react');exports.useHistoryLayer=()=>React.useRef(null);`,
  '@/lib/useIntentPrefetch': `exports.useIntentPrefetch=()=>({onPointerEnter(){},onPointerLeave(){},onFocus(){},onBlur(){},onPointerDown(){}});`,
  '@/lib/scrollTo': `exports.scrollAppToTop=()=>{};exports.scrollAppToElement=()=>{};`,
  './Reveal': `const React=require('react');module.exports=({children,className})=>React.createElement('div',{className},children);`,
  './FadeInImage': `const React=require('react');module.exports=({src,alt})=>React.createElement('img',{src,alt});`,
  './AuthModal': `exports.useAuthModal=()=>({openAuth:(view)=>window.log.push('auth:'+view)});`,
  'react-icons/md': `const React=require('react');module.exports=new Proxy({}, {get:()=>()=>React.createElement('svg',{'aria-hidden':'true'})});`,
};

const entry = `
import React, {useMemo, useRef, useState} from 'react';
import {createRoot} from 'react-dom/client';
import {flushSync} from 'react-dom';
import Button from '@/components/Button';
import ButtonLink from '@/components/ButtonLink';
import Collapse from '@/components/Collapse';
import IconButton from '@/components/IconButton';
import Chip from '@/components/Chip';
import Select from '@/components/Select';
import Menu from '@/components/Menu';
import Tabs from '@/components/Tabs';
import TabPanes, {TabPane} from '@/components/TabPanes';
import CodeInput from '@/components/CodeInput';
import DropZone from '@/components/DropZone';
import {CountBadge} from '@/components/Badge';
import Checkbox from '@/components/Checkbox';
import Pagination, {LoadMoreButton} from '@/components/Pagination';
import ToggleSwitch from '@/components/ToggleSwitch';
import EmptyState from '@/components/EmptyState';
import Avatar from '@/components/Avatar';
import SignInRequired from '@/components/SignInRequired';
import SearchInput from '@/components/SearchInput';
import {Field,Input} from '@/components/Input';
import Popover from '@/components/Popover';
import {Tooltip} from '@/components/Tooltip';
import {ToastContainer,lightboxToastSlot,showToast} from '@/components/Toast';
import {useCombobox} from '@/lib/useCombobox';
window.log=[];
const WORDS=['apple','apricot','banana'];
function Combo(){
  const [text,setText]=useState('');const [open,setOpen]=useState(false);const anchor=useRef(null);
  const options=useMemo(()=>text?WORDS.filter(w=>w.startsWith(text)):[],[text]);
  const [locked,setLocked]=useState(false);window.lockCombo=next=>flushSync(()=>setLocked(next));
  const edit=next=>{setText(next);setOpen(true)};window.editCombo=next=>flushSync(()=>edit(next));
  const box=useCombobox({options,open,completeOnTab:text==="ap",disabled:locked,onOpenChange:setOpen,onSelect:o=>{window.log.push('pick:'+o);setText('')},onEnterWithoutActive:()=>window.log.push('enter:'+text),resetKey:text});
  return <div><input ref={anchor} id="combo" readOnly={locked} aria-label="水果" {...box.inputProps} value={text} onChange={e=>edit(e.target.value)}/>
    <Popover variant="search" open={box.isOpen} {...box.listboxProps} aria-label="建议" anchorRef={anchor} onClose={()=>setOpen(false)}>
      {options.map((o,i)=><div key={o} {...box.getOptionProps(i)} className={box.optionClassName(i)}>{o}</div>)}
    </Popover><button id="after-combo">之后</button></div>;
}
function Positioning(){
  const anchor=useRef(null);const [open,setOpen]=useState(true);
  return <>
    <div id="anchor-scroll" style={{position:'fixed',right:8,top:80,width:220,height:240,overflow:'auto'}}>
      <div style={{height:900,paddingTop:80}}><button ref={anchor} id="position-anchor" style={{width:200,height:40}}>定位控件</button></div>
    </div>
    <div id="unrelated-scroll" style={{position:'fixed',left:8,top:80,width:180,height:100,overflow:'auto'}}><div style={{height:1000}}>旁边的列表</div></div>
    <Popover open={open} anchorRef={anchor} onClose={()=>setOpen(false)} matchAnchorWidth={false} estimatedHeight={160} maxHeight={160} role="listbox" aria-label="定位选项" className="position-panel">
      {Array.from({length:30},(_,i)=><div role="option" aria-selected={false} key={i} style={{height:24}}>选项 {i}</div>)}
    </Popover>
    <Tooltip label="定位提示" anchorRef={anchor} open id="position-tooltip"/>
  </>;
}
function Fixture(){
  const [busy,setBusy]=useState(false),[faved,setFaved]=useState(false),[sex,setSex]=useState('');
  const [menuOpen,setMenuOpen]=useState(false);const menuAnchor=useRef(null);
  const [tabA,setTabA]=useState('one'),[tabM,setTabM]=useState('m1');
  const [code,setCode]=useState(''),[code2,setCode2]=useState('12');
  const [count,setCount]=useState(3),[checked,setChecked]=useState(true),[on,setOn]=useState(false);
  const [q,setQ]=useState(''),[pw,setPw]=useState(''),[avatar,setAvatar]=useState('http://127.0.0.1:9/broken.png');
  const [positioning,setPositioning]=useState(false);
  const [page,setPage]=useState(3);
  const [foldOpen,setFoldOpen]=useState(false),[foldLocked,setFoldLocked]=useState(false);
  window.fx={setBusy:v=>flushSync(()=>setBusy(v)),setCount:v=>flushSync(()=>setCount(v)),setChecked:v=>flushSync(()=>setChecked(v)),setAvatar:v=>flushSync(()=>setAvatar(v)),code:()=>code,positioning:()=>flushSync(()=>setPositioning(true))};
  window.codeValue=code;
  window.fx.setMenu=next=>flushSync(()=>setMenuOpen(next));
  window.fx.setFold=(open,locked=false)=>flushSync(()=>{setFoldOpen(open);setFoldLocked(locked);});
  window.fx.toast=()=>showToast('已删除','success',{action:{label:'撤销',onClick:()=>{window.log.push('undo');window.fx.toast();}}});
  window.fx.enterViewer=()=>{const slot=document.createElement('div');document.body.append(slot);const release=lightboxToastSlot(slot);window.fx.exitViewer=()=>{release();slot.remove()}};
  if(positioning)return <Positioning/>;
  return <main>
    <ToastContainer/>
    <form onSubmit={e=>{e.preventDefault();window.log.push('submit');}}><input id="field" aria-label="字段"/>
      <Button id="busy" type="submit" loading={busy} onClick={()=>window.log.push('busy-click')}>保存</Button></form>
    <IconButton id="fave" aria-label="收藏" toggle selected={faved} onClick={()=>setFaved(!faved)} icon={<svg/>}/>
    <IconButton id="plain" aria-label="更多" selected icon={<svg/>}/>
    <div id="chips"><Chip>just a tag</Chip><Chip onRemove={()=>window.log.push('removed')}>twilight</Chip></div>
    <Select label="性别" value={sex} onChange={setSex} options={[{value:'m',label:'男'},{value:'f',label:'女'}]}/>
    <button ref={menuAnchor} id="menu-anchor" aria-haspopup="menu" onClick={()=>setMenuOpen(true)}>分享</button>
    <Menu open={menuOpen} onClose={()=>setMenuOpen(false)} anchorRef={menuAnchor} aria-label="分享菜单" items={[{value:'copy',label:'复制链接'},{value:'x',label:'其他'}]} onSelect={v=>window.log.push('menu:'+v)}/>
    <Tabs label="自动" tabs={[{value:'one',label:'一'},{value:'two',label:'二'},{value:'three',label:'三',badge:2}]} value={tabA} onChange={setTabA}/>
    <TabPanes value={tabA}><TabPane value="one"><p>面板一</p></TabPane><TabPane value="two"><p>面板二</p></TabPane><TabPane value="three"><p>面板三</p></TabPane></TabPanes>
    <Tabs label="手动" activation="manual" tabs={[{value:'m1',label:'甲'},{value:'m2',label:'乙'},{value:'m3',label:'丙'}]} value={tabM} onChange={v=>{setTabM(v);window.log.push('manual:'+v);}} panelId={v=>'panel-'+v}/>
    <div id="code1"><CodeInput value={code} onChange={setCode} aria-label="验证码甲"/></div>
    <div id="code2"><Field error="验证码不正确"><CodeInput value={code2} onChange={setCode2} aria-label="验证码乙"/></Field></div>
    <DropZone accept="image/*" onFile={f=>window.log.push('file:'+f.name)} onReject={f=>window.log.push('reject:'+f.name)} aria-label="拖放区"><span>提示</span><button id="inner-btn" onClick={()=>window.log.push('inner')}>内部</button></DropZone>
    <div id="count"><CountBadge count={count} label={count+' 条未读'}/></div>
    <div id="checkbox"><Checkbox checked={checked} onChange={setChecked} label="勾选"/></div>
    <div id="pager-a"><Pagination currentPage={1} hasMore={false} onPageChange={()=>{}} scrollToTop={false}/></div>
    <div id="pager-b"><Pagination currentPage={3} hasMore onPageChange={()=>{}} scrollToTop={false}/></div>
    <div id="pager-jump"><Pagination currentPage={page} totalPages={999} onPageChange={setPage} guardPageChange={go=>{window.log.push('guard');if(!window.blockTurn)go()}} scrollToTop={false}/></div>
    <div id="more"><LoadMoreButton onClick={()=>window.log.push('more')} isLoading={busy}/></div>
    <ToggleSwitch checked={on} onChange={setOn} label="开关" description="说明文字" layout="row"/>
    <div id="fill"><EmptyState fill title="页面不存在"/></div>
    <div id="avatar"><Avatar unoptimized src={avatar} name="头像"/></div>
    <div id="signin"><SignInRequired description="登录后即可查看"/></div>
    <SearchInput value={q} onChange={setQ} placeholder="筛选"/>
    <Input type="password" label="密码" value={pw} onChange={e=>setPw(e.target.value)}/>
    <Combo/>
    <ButtonLink id="action-link" href="/destination" target="_blank" rel="noopener noreferrer" responsiveLabel icon={<svg/>}
      onClick={event=>{event.preventDefault();window.log.push('action-link:'+event.ctrlKey);}}>查看目标</ButtonLink>
    <Collapse id="fold" open={foldOpen} inert={foldLocked}><Button id="fold-action">折叠内容</Button></Collapse>
  </main>;
}
createRoot(document.getElementById('root')).render(<Fixture/>);`;

const html = `<!doctype html><html lang="zh-CN"><body><style>
  .sr-only{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
  [role=listbox],[role=menu]{background:white;border:1px solid #888}
  [role=menu]{width:160px;min-height:96px}
  #combo{margin-left:16px}
  .position-panel{width:280px}
  .position-panel [data-popover-scroller]{max-height:140px;overflow-y:auto}
</style><div id="root"></div><script src="/app.js"></script></body></html>`;

await runComponentBrowserTest({
  entry,
  virtual,
  packages: { overlayscrollbars: 'overlayscrollbars/overlayscrollbars.cjs.js' },
  html,
  routes: {
    [AVATAR_URL]: { contentType: 'image/png', body: PNG },
  },
  pyScript: path.join(import.meta.dirname, 'primitives.py'),
  pyArgs: [AVATAR_URL],
  filename: 'primitives-bundle',
});
