// SPDX-License-Identifier: Apache-2.0
(()=>{
// Added to the compiled frontend by the existing native build. This module has
// no native, provider, connector or Growthub credential access.
const script=document.querySelector('script[data-growthub-preview-origin]');
const permitted=script?.getAttribute('data-growthub-preview-origin');
let port,mode='preview',application=null,restoring=false,lastRestore=null;
const waiting=new Map();let connect;
const connected=new Promise(resolve=>{connect=resolve});
const nativeFetch=window.fetch.bind(window);
async function hostedFetch(request){
  let response;
  try{response=await nativeFetch(new Request(request,{credentials:'omit'}))}
  catch(error){
    // A provider quota page may omit CORS. Independently check the fixed
    // health endpoint; never replay the dispatched request or infer quota
    // from a transport failure alone.
    if(port)port.postMessage({id:crypto.randomUUID(),capacity:true});
    throw error;
  }
  if(response.status===429&&response.headers.get('X-Growthub-Preview-Executed')!=='1'){
    const text=(await response.clone().text()).slice(0,65536);
    if(/\b1027\b|workers? exceeded (?:the )?free tier daily request limit/i.test(text)&&port){
      // Ask the owner to independently verify capacity. Never replay this
      // dispatched request: it may be a lead or another external write.
      port.postMessage({id:crypto.randomUUID(),capacity:true});
    }
  }
  return response;
}
const fields=()=>[...document.querySelectorAll('input,textarea,select')].slice(0,50);
const allowed=el=>!/password|file|hidden/.test(el.type)&&!/(password|secret|token|credential|api.?key)/i.test(el.name)&&!/password|one-time-code/.test(el.autocomplete);
function capture(){
  if(!port||restoring)return;
  const saved={};fields().forEach((el,i)=>{if(allowed(el))saved[el.name||el.id||String(i)]=el.type==='checkbox'?el.checked:el.value.slice(0,4000)});
  const results={};for(const el of [...document.querySelectorAll('[data-growthub-result]')].slice(0,20)){if(el.id)results[el.id]=el.textContent.slice(0,8000)}
  port.postMessage({checkpoint:{fields:saved,results,application}});
}
function restore(state){
  restoring=true;
  try{
    fields().forEach((el,i)=>{
      const value=state.fields?.[el.name||el.id||String(i)];
      if(!allowed(el)||!['string','number','boolean'].includes(typeof value))return;
      if(el.type==='checkbox')el.checked=value===true;
      else {const prototype=el instanceof HTMLInputElement?HTMLInputElement.prototype:el instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:HTMLSelectElement.prototype;Object.getOwnPropertyDescriptor(prototype,'value').set.call(el,String(value))}
      el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}));
    });
    for(const [id,value]of Object.entries(state.results??{})){const el=document.getElementById(id);if(el?.hasAttribute('data-growthub-result')&&typeof value==='string')el.textContent=value}
    application=state.application??null;window.dispatchEvent(new CustomEvent('growthub-preview-restore',{detail:application}));
  }finally{restoring=false}
}
window.addEventListener('message',event=>{
  if(event.source!==parent||event.origin!==permitted||!event.ports[0]||event.data?.type!=='growthub-preview-connect')return;
  port?.close();port=event.ports[0];mode=event.data.mode??'preview';
  port.onmessage=event=>{
    const data=event.data;
    if(data.restore){lastRestore=data.restore;restore(data.restore);return}
    const callback=waiting.get(data.id);if(!callback)return;waiting.delete(data.id);
    if(data.error)callback.reject(new Error(data.error));
    else callback.resolve(new Response([204,205,304].includes(data.status)?null:data.body,{status:data.status,headers:data.contentType?{'content-type':data.contentType}:{}}));
  };port.start();connect();
});
window.fetch=async(input,init)=>{
  const request=input instanceof Request?new Request(input,init):new Request(new URL(input,document.baseURI),init);
  const url=new URL(request.url),base=new URL(document.baseURI);
  if(parent===window||url.origin!==base.origin||!url.pathname.startsWith('/api/')||(base.pathname.startsWith('/api/customer-apps/preview/assets/')&&url.pathname.startsWith(base.pathname)))return nativeFetch(request);
  if(mode==='hosted')return hostedFetch(request);
  await connected;
  const body=['GET','HEAD'].includes(request.method)?undefined:await request.text();
  if(body&&new TextEncoder().encode(body).length>65536)throw new Error('This preview request needs hosting.');
  const id=crypto.randomUUID();
  return new Promise((resolve,reject)=>{waiting.set(id,{resolve,reject});port.postMessage({id,input:{url:url.pathname+url.search,method:request.method,headers:request.headers.has('content-type')?{'content-type':request.headers.get('content-type')}:{},body}})});
};
window.addEventListener('load',()=>{if(lastRestore)restore(lastRestore)},{once:true});
document.addEventListener('input',capture);document.addEventListener('change',capture);
window.growthubPreview={get initialState(){return application},saveState(state){if(JSON.stringify(state).length>16384)throw new Error('Keep the preview checkpoint below 16 KB.');application=state;capture()}};
if(parent!==window&&permitted)parent.postMessage({type:'growthub-preview-ready'},permitted);

})();
