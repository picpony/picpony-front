/* Real React + Edge checks for authentication response ownership, controlled
 * editor lifecycle and form/selection semantics. APIs and decorations are local
 * fixtures; the tested components, overlay hooks and the editor engine are unchanged. */
import path from 'node:path';
import { runComponentBrowserTest } from './lib/harness.mjs';
import { EDITOR_PACKAGES } from './lib/editorPackages.mjs';

const virtual = {
  /* ColorSwatch's dialog (components/Input.tsx) loads on demand and carries the HCT tools; no fixture here opens it. */
  './ColorPicker': `module.exports=()=>null;`,
  '@/lib/appearance': `exports.MOTION_SPEED_SCALE={slow:1};exports.motionTier=()=> 'off';exports.scaledMs=x=>x;exports.useMotionTier=()=>'off';exports.useMotionScale=()=>0;`,
  '@/lib/hero': `exports.isImageHeroTransitionRunning=()=>false;exports.waitForImageHeroTransition=()=>Promise.resolve();`,
  '@/lib/resources': `exports.sessionUser={read:({token})=>window.fixtureUser(token)};`,
  'react-icons/md': `const React=require('react');module.exports=new Proxy({}, {get:()=>props=>React.createElement('svg',props)});`,
  'next/dynamic': `const React=require('react');module.exports=()=>props=>props.isOpen?React.createElement('button',{type:'button','data-mode':props.loginAccount?'auto':'slider',onClick:()=>props.onVerify('fixture-captcha')},'Pass captcha'):null;`,
  'next/navigation': `exports.useRouter=()=>({push:(...args)=>window.navigations.push(args)});`,
  './CaptchaModal': `module.exports=()=>null;`,
  './LottieIcon': `const React=require('react');module.exports=()=>{React.useEffect(()=>{window.authArtworkMounts+=1;},[]);return React.createElement('span',{'data-auth-artwork':''});};`,
  './Logo': `module.exports=()=>null;`,
  './FadeInImage': `const React=require('react');module.exports=({src,alt})=>React.createElement('img',{src,alt});`,
  '@/components/Spinner': `const React=require('react');module.exports=()=>React.createElement('span',{'role':'status'},'Loading');`,
  '@/components/ErrorRetry': `const React=require('react');module.exports=({title,message,onRetry,retryLabel})=>React.createElement('div',null,title,message,React.createElement('button',{onClick:onRetry},retryLabel));`,
  './IconButton': `const React=require('react');module.exports=({icon,dismiss,variant,tooltip,...props})=>React.createElement('button',{type:'button',...props},icon);`,
  './Button': `const React=require('react');module.exports=({children,loading,disabled,variant,icon,size,fullWidth,...props})=>React.createElement('button',{type:'button',disabled:disabled||loading,...props},children);`,
  './Toast': `exports.showToast=(message)=>window.toasts.push(message);`,
  '@/components/Toast': `exports.showToast=(message)=>window.toasts.push(message);`,
  '@/lib/api/picpony': `for(const name of ['login','register','confirmRegistration','resendRegistrationCode','resetPasswordRequest','resetPassword','searchImage']) exports[name]=(...args)=>window.fixtureRequest(name,args);
exports.CAPTCHA_RETRY_CODES=['CAPTCHA_REQUIRED','CAPTCHA_SESSION_REQUIRED','CAPTCHA_EXPIRED'];
exports.isRefusal=(error,...codes)=>!!error&&error.kind==='http'&&(codes.length?codes.includes(error.code):error.status>=400&&error.status<500&&![401,408,429].includes(error.status));`,
  '@/lib/api/semantic': `exports.searchImageByUrl=(...args)=>window.fixtureRequest('searchImageByUrl',args);`,
  /* The fixture mounts RichTextEditor in its default BBCode mode; Markdown conversion is lazy-loaded. */
  '@/lib/markdown': `exports.markdownToHtml=(s)=>s;exports.htmlToMarkdown=(s)=>s;`,
};

const entry = `
import React, {useState} from 'react';
import {createRoot} from 'react-dom/client';
import {flushSync} from 'react-dom';
import {AuthProvider,useAuthModal} from '@/components/AuthModal';
import {Field,Input,Textarea} from '@/components/Input';
import Select from '@/components/Select';
import ProgressBar from '@/components/ProgressBar';
import RichTextEditor from '@/components/RichTextEditor';
import ImageSearchModal from '@/components/ImageSearchModal';
import ImageCropper from '@/components/ImageCropper';
import {useConfirm,usePrompt} from '@/components/ConfirmDialog';
import {writeUserInfo,clearUserInfo,readToken} from '@/lib/hooks';
window.requests=[];window.toasts=[];window.editorChanges=[];window.navigations=[];
window.authConsumerRenders=0;window.authArtworkMounts=0;
window.fixtureRequest=(name,args)=>new Promise((resolve,reject)=>window.requests.push({name,args,resolve,reject}));
window.respond=(index,data)=>window.requests[index].resolve(data);
window.fixtureUser=async()=>({kind:'ok',user:{username:'Fixture'}});
window.changeSession=(token)=>token?writeUserInfo({token,username:token}):clearUserInfo(readToken());
function Controls(){const auth=useAuthModal();window.authConsumerRenders+=1;window.auth=auth;window.openAuthNow=()=>flushSync(()=>auth.openAuth('login'));return null;}
function Questions(){const c=useConfirm(),p=usePrompt();window.askConfirm=()=>c.confirm({title:'Confirm fixture',message:'Fixture'}).then(x=>window.confirmResult=x);window.askPrompt=()=>p.prompt({title:'Prompt fixture',label:'Fixture'}).then(x=>window.promptResult=x);return <>{c.confirmDialog}{p.promptDialog}</>;}
function App(){
  const [searchOpen,setSearchOpen]=useState(false),[questions,setQuestions]=useState(true);
  const [cropFile,setCropFile]=useState(null);
  window.openBrokenCrop=()=>flushSync(()=>setCropFile(new File(['not an image'],'broken.png',{type:'image/png'})));
  window.setSearchOpen=x=>flushSync(()=>setSearchOpen(x));window.hideQuestions=()=>flushSync(()=>setQuestions(false));
  const [editor,setEditor]=useState({show:true,disabled:true,value:'Initial',revision:0,callback:'first'});
  const [selection,setSelection]=useState({disabled:false,value:'a',options:[{value:'a',label:'Unavailable first',disabled:true},{value:'b',label:'Available middle'},{value:'c',label:'Unavailable last',disabled:true}]});
  window.updateEditor=patch=>flushSync(()=>setEditor(prev=>({...prev,...patch})));
  window.updateSelection=patch=>flushSync(()=>setSelection(prev=>({...prev,...patch})));
  return <AuthProvider><Controls/>
    {questions&&<Questions/>}<ImageSearchModal isOpen={searchOpen} onClose={()=>setSearchOpen(false)}/>
    <ImageCropper file={cropFile} onClose={()=>setCropFile(null)} onCropped={()=>{}} aspect={1} outputWidth={256}/>
    <Input label="Fixture field" helper="Required format" aria-describedby="external-hint"/>
    <span id="external-hint">Additional hint</span>
    <Textarea label="Fixture textarea" error="Fixture validation error" count={{value:2,max:3}}/>
    <Field error="Please choose a model"><Select value="" options={[]} onChange={()=>{}} label="Form selection"/></Field>
    <Select value="b" label="Duplicate names" options={[{value:'a',label:'A · Daily',shortLabel:'Daily'},{value:'b',label:'B · Daily',shortLabel:'Daily'}]} onChange={()=>{}}/>
    <Select {...selection} onChange={value=>setSelection(prev=>({...prev,value}))} aria-label="Fixture selection"/>
    <ProgressBar value={NaN} label="Unknown progress"/><ProgressBar value={120} label="Bounded progress"/>
    <section id="editor-fixture">{editor.show&&<RichTextEditor key={editor.revision} value={editor.value} disabled={editor.disabled} placeholder="Fixture editor" onChange={value=>{window.editorChanges.push({value,callback:editor.callback});setEditor(prev=>({...prev,value}));}}/>}</section>
  </AuthProvider>;
}
createRoot(document.getElementById('root')).render(<App/>);`;

const html = `<!doctype html><html><body><style>
  :root{--z-dialog:100;--z-popover:200}button{padding:8px;margin:2px}.fixed{position:fixed}.inset-0{inset:0}.z-dialog{z-index:100}.z-popover{z-index:200}.bg-scrim-veil{background:#8888}[role=dialog]{background:white;padding:20px;margin:20px;max-height:90vh;overflow:auto}input,textarea{display:block}.ProseMirror{min-height:80px}.invisible{visibility:hidden}
</style><div id="root"></div><script src="/app.js"></script></body></html>`;

await runComponentBrowserTest({
  entry,
  virtual,
  packages: { overlayscrollbars: 'overlayscrollbars/overlayscrollbars.cjs.js', ...EDITOR_PACKAGES },
  html,
  pyScript: path.join(import.meta.dirname, 'uiForms.py'),
  filename: 'ui-forms-bundle',
});
