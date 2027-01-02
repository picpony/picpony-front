/* Real browser regression checks for overlay keyboard contracts and captcha input.
 * Uses the installed Python Playwright and system Edge; no Next build or real API.
 * Modal, Select, Popover, Menu, CaptchaModal, SliderCaptcha, overlay hooks and track encoding are real. */
import path from 'node:path';
import { runComponentBrowserTest } from './lib/harness.mjs';
import { EDITOR_PACKAGES } from './lib/editorPackages.mjs';

const virtual = {
  'next/dynamic': `module.exports=()=>()=>null;`,
  'next/image': `const React=require('react');module.exports=({unoptimized,...props})=>React.createElement('img',props);`,
  './ColorPicker': `module.exports=()=>null;`,
  '@/lib/appearance': `exports.MOTION_SPEED_SCALE={slow:1};exports.motionTier=(category='feedback')=>window[category+'Tier']||'off';
exports.scaledMs=(x,category)=>exports.motionTier(category)==='off'?0:x;
exports.useMotionTier=exports.motionTier;exports.useMotionScale=()=>1;`,
  '@/lib/motion': `exports.spring=()=>({});exports.gsap={to:(_,options)=>{const run={killed:false,complete:()=>options.onComplete?.()};window.resetRuns.push(run);return {kill(){run.killed=true;}};}};`,
  '@/lib/api/picpony': `const { ApiError }=require('@/lib/api/errors');
exports.CAPTCHA_RETRY_CODES=['CAPTCHA_REQUIRED','CAPTCHA_SESSION_REQUIRED','CAPTCHA_EXPIRED'];
exports.captchaGet=(signal)=>window.captchaGet(signal);
exports.captchaVerify=(id,x,trace,signal)=>window.captchaVerify(id,x,trace,signal);
exports.isRefusal=(error,...codes)=>error.kind==='http' && codes.includes(error.code);
exports.guardChallenge=async(signal,account)=>{
  window.guardStarts++; window.guardSignal=signal;
  if(account==='pending')await new Promise(resolve=>window.resolveGuard=resolve);
  if(account==='limited')throw new ApiError('http',{status:429});
  if(account==='slider')return window.captchaGet(signal);
  return {kind:'browser',background:'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" width="310" height="155"/>'};
};
exports.guardVerify=(_,signal)=>new Promise((resolve,reject)=>{
  window.guardChecks++; window.guardSignal=signal;
  window.finishGuard=status=>status ? reject(new ApiError('http',{status})) : resolve({proof:'auto-token'});
});`,
  'react-icons/md': `const React=require('react');module.exports=new Proxy({}, {get:()=>props=>React.createElement('svg',props)});`,
  './IconButton': `const React=require('react');module.exports=({icon,dismiss,variant,tooltip,...props})=>React.createElement('button',{type:'button',...props},icon);`,
  './Button': `const React=require('react');module.exports=({children,variant,icon,...props})=>React.createElement('button',{type:'button',...props},children);`,
  './Spinner': `const React=require('react');module.exports=()=>React.createElement('span',{'role':'status'},'Loading');`,
  './LoadingIndicator': `const React=require('react');const stub=({variant,size,tone,label,decorative,paused,settled,instantHide,quiet,delay,autoPause,responsive,holdFooter,indicatorSize,...rest})=>React.createElement('div',rest);module.exports=Object.assign(stub,{default:stub,MediaLoadingPlaceholder:stub,PageLoadingIndicator:stub});`,
  './Skeleton': `const React=require('react');module.exports=props=>React.createElement('div',props);`,
  './ErrorRetry': `const React=require('react');module.exports=({title,message,onRetry,retryLabel})=>React.createElement('div',null,title,message,onRetry&&React.createElement('button',{onClick:onRetry},retryLabel));`,
};

const entry = `
import React, {useRef,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {flushSync} from 'react-dom';
import Modal from '@/components/Modal';
import FollowHeight from '@/components/FollowHeight';
import Select from '@/components/Select';
import Menu from '@/components/Menu';
import CaptchaModal from '@/components/CaptchaModal';
import { Editor } from '@tiptap/core';
import { richTextExtensions } from '@/components/richTextExtensions';
import {useOverlayLayer} from '@/lib/overlay';
import { ApiError } from '@/lib/api/errors';
window.createRealEditor=(selector,content)=>new Editor({
  element:document.querySelector(selector),
  extensions:richTextExtensions(()=>''),
  content,
  editorProps:{attributes:{role:'textbox','aria-multiline':'true'}},
});
window.calls=[]; window.getCalls=0; window.failGet=true; window.verifySuccess=true; window.resetRuns=[];
window.outerExits=0;
window.guardStarts=0; window.guardChecks=0;
window.captchaGet=async signal=>{
  const index=++window.getCalls; window.getSignal=signal;
  if(window.pendingGet) await new Promise(resolve=>window.resolveGet=resolve);
  if(window.failGet) throw new Error('offline');
  if(window.limitGet) throw new ApiError('http',{status:429});
  return {id:'fixture-challenge-'+index,kind:'slider',background:'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" width="310" height="155"/>',piece:window.brokenPiece?'data:image/png;base64,broken':'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" width="50" height="50"/>',y:30,width:310,height:155,piece_width:50,piece_height:50,expires_in:300};
};
window.captchaVerify=async(id,x,trace,signal)=>{
  window.verifySignal=signal;
  window.calls.push({id,x,trace});
  if(window.pendingVerify) await new Promise(resolve=>window.resolveVerify=resolve);
  if(window.limitVerify) throw new ApiError('http',{status:429});
  if(window.timeoutVerify) throw new ApiError('timeout');
  if(!window.verifySuccess) throw new ApiError('http',{status:403,code:'CAPTCHA_MISMATCH',serverMessage:'校验未通过'});
  return {proof:'fixture-token',expires_in:120};
};
function App(){
  const [outer,setOuter]=useState(false),[inner,setInner]=useState(false),[menu,setMenu]=useState(false);
  const [captcha,setCaptcha]=useState(false),[value,setValue]=useState('a'),[rerenders,setRerenders]=useState(0);
  const [drawer,setDrawer]=useState(false),[detail,setDetail]=useState(false),[allowEscape,setAllowEscape]=useState(true);
  const [loose,setLoose]=useState(false),[login,setLogin]=useState(false);
  const [contentHeight,setContentHeight]=useState(0);
  window.showSizedModal=height=>flushSync(()=>setContentHeight(height));
  const menuAnchor=useRef(null), drawerRef=useRef(null),detailRef=useRef(null),backRef=useRef(null),looseRef=useRef(null);
  useOverlayLayer(drawer,drawerRef,{onClose:()=>setDrawer(false)});
  useOverlayLayer(detail,detailRef,{onClose:()=>setDetail(false),additionalRefs:[backRef]});
  useOverlayLayer(loose,looseRef,{onClose:()=>setLoose(false),containFocus:false});
  window.rerender=()=>flushSync(()=>setRerenders(n=>n+1));
  window.setCaptcha=open=>flushSync(()=>setCaptcha(open));
  window.setMenu=open=>flushSync(()=>setMenu(open));
  window.setInnerEscape=value=>flushSync(()=>setAllowEscape(value));
  window.openBoth=()=>flushSync(()=>{setOuter(true);setInner(true)});
  return <>
    <header><button onClick={()=>setLogin(true)}>Chrome login</button></header>
    <main inert={drawer||detail||loose}>
      <button onClick={()=>setOuter(true)}>Open modal</button>
      <button onClick={()=>setCaptcha(true)}>Open captcha</button>
      <button onClick={()=>setDrawer(true)}>Open drawer</button>
      <button onClick={()=>setDetail(true)}>Open detail</button>
      <button onClick={()=>setLoose(true)}>Open loose</button>
      <button id="outside">Outside</button>
    </main>
    {loose&&<section ref={looseRef} tabIndex={-1} role="dialog" aria-label="Loose"><button>Loose first</button><button onClick={()=>setLoose(false)}>Loose close</button></section>}
    <Modal isOpen={login} onClose={()=>setLogin(false)} title="Login" hideCloseButton><button>Login action</button></Modal>
    <Modal isOpen={contentHeight>0} onClose={()=>setContentHeight(0)} title="Sized" hideCloseButton>
      <FollowHeight><div id="sized-content" style={{height:contentHeight}}/></FollowHeight>
    </Modal>
    {drawer&&<aside ref={drawerRef} tabIndex={-1} role="dialog" aria-label="Drawer"><button>Drawer first</button><button onClick={()=>setDrawer(false)}>Drawer close</button></aside>}
    {detail&&<><section ref={detailRef} tabIndex={-1} role="dialog" aria-label="Detail"><button>Detail first</button></section><button ref={backRef} onClick={()=>setDetail(false)}>Detail back</button></>}
    <Modal isOpen={outer} onClose={()=>setOuter(false)} onExited={()=>window.outerExits++} title="Outer" hideCloseButton>
      <button>First</button><button tabIndex={-1}>Not tabbable</button><button disabled>Disabled</button>
      <Select value={value} onChange={setValue} options={[{value:'a',label:'Alpha'},{value:'b',label:'Beta'}]} aria-label="Choice" />
      <button ref={menuAnchor} onClick={()=>setMenu(true)}>Menu</button>
      <Menu open={menu} onClose={refocus=>{setMenu(false);if(refocus)menuAnchor.current?.focus()}} anchorRef={menuAnchor} aria-label="Actions" items={[{value:'item',label:'Menu action'}]} onSelect={()=>setMenu(false)}/>
      <button onClick={()=>setInner(true)}>Open inner</button><div id="real-editor"/><button>Last</button><span>{rerenders}</span>
      <Modal isOpen={inner} onClose={()=>setInner(false)} title="Inner" hideCloseButton closeOnEscape={allowEscape}><button>Inner action</button></Modal>
    </Modal>
    <CaptchaModal loginAccount={window.loginAccount} isOpen={captcha} onClose={()=>setCaptcha(false)} onVerify={token=>{window.verified=token;setCaptcha(false)}}/>
  </>;
}
createRoot(document.getElementById('root')).render(<App/>);`;

const html = `<!doctype html><html><body><style>
  :root{--z-dialog:100;--z-popover:200}body{font-family:sans-serif}button{padding:10px;margin:3px}.fixed{position:fixed}.inset-0{inset:0}.z-dialog{z-index:100}.z-popover{z-index:200}.bg-scrim-veil{background:#8888}[role=dialog]{background:white;padding:20px;max-width:500px;margin:20px}.cursor-grab,.cursor-grabbing{width:50px;height:40px;border:1px solid;position:relative}.max-w-78{width:310px}img{width:310px;height:155px}.relative{position:relative}
</style><div id="root"></div><script src="/app.js"></script></body></html>`;

await runComponentBrowserTest({
  entry,
  virtual,
  packages: { overlayscrollbars: 'overlayscrollbars/overlayscrollbars.cjs.js', ...EDITOR_PACKAGES },
  ignoreCssAndJson: false,
  html,
  pyScript: path.join(import.meta.dirname, 'overlays.py'),
  filename: 'overlays-bundle',
});
