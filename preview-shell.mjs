// SPDX-License-Identifier: Apache-2.0
import { createBrowserIsolate } from './browser.mjs';

// Trusted shell; all customer HTML stays inside the opaque-origin app frame.
const frame=document.querySelector('#app'),notice=document.querySelector('#notice'),setup=document.querySelector('#setup'),hosting=document.querySelector('#hosting');
const capability=new URLSearchParams(location.hash.slice(1)).get('preview');
const endpoint=location.pathname.replace(/\/view$/,'/control');
let worker=null,starting=null,generation=0,grant=null,used=0,hosted=null,channel=null,pendingHosting=null;
let resource,helperSource,checkpoint={},storageKey,saveTimer,remoteTimer,clientToken,sequence=0,workers=[];
let acknowledgedSequence=0,savingCheckpoint=false;
async function control(operation,extra={}) {
  const response=await fetch(endpoint,{method:'POST',credentials:'omit',headers:{'content-type':'application/json'},body:JSON.stringify({operation,capability,...extra})});
  const body=await response.json();if(!response.ok)throw new Error(body.error||'Reopen this preview from the Project.');return body;
}
function persist(){try{localStorage.setItem(storageKey,JSON.stringify({state:checkpoint,sequence,acknowledgedSequence,workers}))}catch{/* retain the in-memory state; never clear the app */}}
function unsavedCheckpoint(){
  if(clientToken&&sequence>acknowledgedSequence)return {sequence,state:checkpoint,workers};
}
async function syncCheckpoint(){
  const write=unsavedCheckpoint();
  if(!write||savingCheckpoint)return;
  savingCheckpoint=true;
  try{
    const receipt=await control('checkpoint',{clientToken,write});
    if(!Number.isSafeInteger(receipt.sequence)||receipt.sequence<write.sequence)return;
    acknowledgedSequence=Math.max(acknowledgedSequence,write.sequence);
    persist();
  }catch{return} // The next input or focus can retry the same durable sequence.
  finally{savingCheckpoint=false}
  // An application edit may have arrived while this request was in flight.
  if(sequence>write.sequence)void syncCheckpoint();
}
function remember(value){if(!value||typeof value!=='object')return;let encoded;try{encoded=JSON.stringify(value)}catch{return}if(typeof encoded!=='string'||encoded.length>32768||encoded===JSON.stringify(checkpoint))return;checkpoint=JSON.parse(encoded);sequence++;clearTimeout(saveTimer);saveTimer=setTimeout(persist,150);clearTimeout(remoteTimer);remoteTimer=setTimeout(()=>{void syncCheckpoint()},2000)}
function recordWorker(event){
  if(event.state==='started')workers=[...workers,{id:event.id,digest:resource.digest,startedAt:event.at}].slice(-12);
  else workers=workers.map(worker=>worker.id===event.id?{...worker,releasedAt:event.at}:worker);
  // Worker churn is diagnostic data. Only application-state changes advance
  // the durable sequence. The next state save may include this local history.
  persist();
}
function dispose(){generation++;worker?.dispose();worker=null;starting=null;}
function switchHostingDestination(url){hosted=url;persist();dispose();frame.removeAttribute('srcdoc');frame.src=url;}
function setupHosting(result){
  setup.style.display='block';hosting.textContent=result.state==='permission-required'?'Review plugin permissions to continue':result.state==='pending'?'Your preview is saved. Open hosting while its destination is confirmed.':'Connect hosting to keep this app running';hosting.href=result.settingsUrl??'/dashboard/settings?tab=hosting';hosting.target='_blank';hosting.rel='noopener noreferrer';
  if(!pendingHosting)pendingHosting=new Promise(resolve=>{pendingHostingResolve=resolve});
  if(result.state==='pending'&&!confirmationTimer){
    let checks=0;
    const check=async()=>{confirmationTimer=null;await hostingCheck();if(pendingHosting&&++checks<3)confirmationTimer=setTimeout(check,5000)};
    confirmationTimer=setTimeout(check,2000);
  }
  return pendingHosting;
}
let pendingHostingResolve,confirmationTimer;
async function hostingCheck(){
  if(!pendingHosting)return;
  try{const result=await control('hosting');if(result.state==='hosted'){hosted=result.url;setup.style.display='none';const resolve=pendingHostingResolve;pendingHosting=null;pendingHostingResolve=null;resolve(result)}}catch{/* preserve the preview and explicit setup action */}
}
window.addEventListener('focus',()=>{void hostingCheck();void syncCheckpoint()});
document.addEventListener('visibilitychange',()=>{if(document.visibilityState!=='visible'){persist();dispose()}else void hostingCheck()});
window.addEventListener('pagehide',()=>{
  clearTimeout(saveTimer);
  clearTimeout(remoteTimer);
  dispose();
  persist();
  const write=unsavedCheckpoint();
  if(write)void fetch(endpoint,{method:'POST',credentials:'omit',keepalive:true,headers:{'content-type':'application/json'},body:JSON.stringify({operation:'checkpoint',capability,clientToken,write})}).catch(()=>{});
});
function readHelperSource(){
  if(helperSource)return helperSource;
  const asset=resource.assets.find(value=>value.url==='/growthub-client-helper.mjs');
  if(!asset)return Promise.resolve(null);
  // This shell's capability, resource and digest are fixed. Recreating a
  // worker can reuse the bytes it already admitted into this page.
  helperSource=fetch(assetUrl(asset.url),{credentials:'omit'}).then(async response=>{
    if(!response.ok)throw new Error('Reopen this preview from the Project.');
    const source=await response.text();
    if(new TextEncoder().encode(source).byteLength>1024*1024)throw new Error('Compile a browser helper smaller than 1 MB.');
    return source;
  }).catch(error=>{helperSource=undefined;throw error});
  return helperSource;
}
async function ensureWorker(){
  if(worker?.active)return worker;
  if(starting)return starting;
  const current=++generation;
  starting=(async()=>{
    const source=await readHelperSource();
    if(current!==generation)throw new Error('This preview is not active.');
    if(source===null)return null;
    const created=await createBrowserIsolate({source,consent:true,timeoutMs:2000,onLifecycle:recordWorker});
    if(current!==generation){created.dispose();throw new Error('This preview is not active.')}
    worker=created;return created;
  })();
  try{return await starting}finally{if(current===generation)starting=null}
}
async function allowance(){
  if(hosted)return {state:'hosted',url:hosted};
  if(grant&&used<grant.count&&Date.parse(grant.expiresAt)>Date.now())return {state:'preview'};
  // Retain the reservation identity until its response is known. Transport
  // retries cannot acquire another block for this same reservation.
  const operationId=reservationId??=crypto.randomUUID();
  const result=await control('reserve',{operationId});
  if(result.state==='preview'){grant=result.grant;used=0;reservationId=null}
  if(result.state==='hosted'){hosted=result.url;dispose()}
  if(result.state==='hosting-required'||result.state==='permission-required'||result.state==='pending')return setupHosting(result);
  return result;
}
let reservationId=null;
async function execute(input){
  if(typeof input?.url!=='string'||typeof input.method!=='string'||(input.body?.length??0)>65536)throw new Error('Invalid preview request.');
  const url=new URL(input.url,location.origin);if(!url.pathname.startsWith('/api/')||url.pathname.includes('..'))throw new Error('Choose an application API route.');
  let target=await allowance();
  if(target.state==='pending'||target.state==='retry')throw new Error('Hosting has not confirmed this preview yet. Your inputs are saved.');
  if(target.state==='hosted'){
    const endpoint=new URL(url.pathname+url.search,target.url);
    // Only the verified hosting origin receives application data. Never pass
    // preview, browser, provider or Growthub auth credentials to customer code.
    const response=await fetch(endpoint,{method:input.method,credentials:'omit',headers:input.headers?.['content-type']?{'content-type':input.headers['content-type']}:{},body:['GET','HEAD'].includes(input.method)?undefined:input.body});
    return result(response); // Keep the current frame so the completed action can checkpoint its result.
  }
  const executor=await ensureWorker();
  if(!executor){const next=await control('hosting');if(next.state==='hosting-required'||next.state==='permission-required')await setupHosting(next);else if(next.state==='hosted')hosted=next.url;else throw new Error('Hosting setup has not finished. Your inputs are saved.');return execute(input)}
  used++;
  const current=generation;
  // No automatic replay after dispatch. A timeout may have an uncertain effect.
  const response=await executor.fetch(new Request('https://portable.invalid'+url.pathname+url.search,{method:input.method,headers:input.headers,body:['GET','HEAD'].includes(input.method)?undefined:input.body}));
  if(current!==generation)throw new Error('The preview changed during this request. Its saved inputs are preserved.');
  return result(response);
}
async function result(response){const body=await response.text();if(new TextEncoder().encode(body).length>1048576)throw new Error('The preview response exceeds its supported size.');return {status:response.status,body,contentType:response.headers.get('content-type')}}
// Fixed actions use only the viewer's session. Replies never enter the opaque
// app's MessageChannel, checkpoints, or worker requests.
async function mountCharacterActions() {
  const endpoint = location.pathname.replace(/\/view$/, '/actions');
  const controller = new AbortController();
  window.addEventListener('pagehide', () => controller.abort(), { once: true });
  const request = async (query = '', body) => {
    const response = await fetch(endpoint + query, {
      credentials: 'same-origin', cache: 'no-store', signal: controller.signal,
      headers: {
        Authorization: 'Bearer ' + capability,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
    });
    if (!response.ok) {
      const error = new Error('The Character action is unavailable.');
      error.status = response.status;
      throw error;
    }
    const result = await response.json();
    return result;
  };
  const panel = document.createElement('section');
  panel.className = 'connected-views character-actions';
  const heading = document.createElement('h2');
  heading.textContent = 'Character actions';
  panel.append(heading);
  window.addEventListener('pagehide', event => {
    panel.remove();
    if (!event.persisted) return;
    window.addEventListener('pageshow', () => { void mountCharacterActions(); }, { once: true });
  }, { once: true });
  try {
    const { actions } = await request();
    if (controller.signal.aborted || !Array.isArray(actions) || !actions.length) return;
    for (const action of actions) {
      const row = document.createElement('section');
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = action.label;
      const status = document.createElement('p');
      status.setAttribute('role', 'status');
      const pendingKey = storageKey + ':action:' + resource.digest + ':' + action.id;
      let operationId;
      let statusCode;
      try { operationId = sessionStorage.getItem(pendingKey); } catch { /* memory only */ }
      const run = async (start) => {
        if (button.disabled) return;
        button.disabled = true;
        status.textContent = start ? 'Starting action…' : 'Checking result…';
        try {
          if (!operationId) {
            operationId = crypto.randomUUID();
            try { sessionStorage.setItem(pendingKey, operationId); } catch { /* memory only */ }
          }
          const input = { actionId: action.id, operationId };
          const result = await (start ? request('', input) : request('?' + new URLSearchParams(input)));
          if (controller.signal.aborted) return;
          statusCode = result.status;
          if (statusCode === 'completed' || statusCode === 'needs-attention') {
            status.textContent = result.summary || (statusCode === 'completed' ? 'Action completed.' : 'The action needs attention.');
          } else {
            status.textContent = result.message || 'Check the result when the Character finishes.';
          }
        } catch (error) {
          if (!controller.signal.aborted) {
            if (!start && error.status === 404) {
              statusCode = 'no-receipt';
              status.textContent = 'No run receipt was found. Retry the same action.';
            } else {
              status.textContent = 'The action result could not be checked.';
            }
          }
        } finally {
          if (!controller.signal.aborted) {
            button.disabled = false;
            button.textContent = statusCode === 'no-receipt' ? 'Retry ' + action.label
              : ['completed', 'needs-attention'].includes(statusCode) ? 'Run ' + action.label + ' again'
                : operationId ? 'Check result for ' + action.label : action.label;
          }
        }
      };
      button.addEventListener('click', () => {
        if (button.disabled) return;
        if (['completed', 'needs-attention'].includes(statusCode)) operationId = undefined;
        void run(!operationId || statusCode === 'no-receipt');
      });
      row.append(button, status);
      panel.append(row);
      if (operationId) void run(false);
    }
    frame.before(panel);
  } catch {
    if (!controller.signal.aborted) {
      heading.textContent = 'Character actions are unavailable.';
      frame.before(panel);
    }
  }
}

// The trusted shell owns these values. They are neither checkpointed nor sent
// through the channel to the opaque application frame.
function mountConnectedViews() {
  const panel = document.createElement('section');
  panel.className = 'connected-views';
  const heading = document.createElement('h2');
  heading.textContent = 'Connected data';
  const status = document.createElement('p');
  status.setAttribute('role', 'status');
  const reload = document.createElement('button');
  reload.type = 'button';
  reload.textContent = 'Reload saved data';
  const content = document.createElement('div');
  panel.append(heading, reload, status, content);
  frame.before(panel);
  const savedDataEndpoint = endpoint.replace(/\/control$/, '/knowledge');
  let generation = 0;
  const refreshes = new Map();
  let refreshSession = new AbortController();
  let loadAgain = false;
  const load = async (afterCommit = false) => {
    if (reload.disabled) {
      loadAgain ||= afterCommit;
      return;
    }
    const current = ++generation;
    const signal = refreshSession.signal;
    reload.disabled = true;
    content.replaceChildren();
    for (const state of refreshes.values()) state.update.clear();
    status.textContent = 'Loading saved data…';
    try {
      const response = await fetch(savedDataEndpoint, {
        credentials: 'same-origin',
        cache: 'no-store',
        signal,
        headers: { Authorization: 'Bearer ' + capability },
      });
      if (!response.ok) throw new Error('Saved data is unavailable.');
      const { views, incomplete } = await response.json();
      if (current !== generation) return;
      if (!Array.isArray(views)) throw new Error('Saved data is unavailable.');
      for (const view of views) content.append(renderConnectedView(view, renderRefresh));
      status.textContent = incomplete ? 'Some connected data is unavailable.'
        : views.length ? '' : 'No connected data is available to your account.';
    } catch {
      if (current !== generation) return;
      content.replaceChildren();
      status.textContent = 'Saved data is unavailable.';
    } finally {
      if (current === generation) {
        reload.disabled = false;
        if (loadAgain) {
          loadAgain = false;
          void load();
        }
      }
    }
  };
  function renderRefresh(source) {
    const row = document.createElement('div');
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = 'Refresh ' + source.label;
    const receipt = document.createElement('span');
    receipt.setAttribute('role', 'status');
    const key = JSON.stringify([source.rootId, source.sourceId]);
    let state = refreshes.get(key);
    if (!state) {
      state = { running: false, commandId: null, text: '', update: new Set() };
      refreshes.set(key, state);
    }
    const update = () => {
      button.disabled = state.running;
      button.textContent = (state.commandId ? 'Check refresh for ' : 'Refresh ') + source.label;
      receipt.textContent = state.text;
    };
    state.update.add(update);
    update();
    button.addEventListener('click', async () => {
      if (state.running) return;
      const signal = refreshSession.signal;
      const updateAll = () => {
        for (const callback of state.update) callback();
      };
      state.running = true;
      state.text = ' Refreshing…';
      updateAll();
      try {
        const result = await refreshKnowledgeSource(source, state, signal);
        if (signal.aborted) return;
        state.text = result ? ' Data refreshed.' : ' Still refreshing.';
        if (result) await load(true);
      } catch {
        state.text = ' Refresh status is unavailable.';
      } finally {
        state.running = false;
        updateAll();
      }
    });
    row.append(button, receipt);
    return row;
  }
  reload.addEventListener('click', () => { void load(); });
  window.addEventListener('pagehide', () => {
    generation++;
    loadAgain = false;
    refreshSession.abort();
    refreshSession = new AbortController();
    reload.disabled = false;
    content.replaceChildren();
  });
  window.addEventListener('pageshow', event => { if (event.persisted) void load(); });
  void load();
}

const SOURCE_REFRESH = '/api/knowledge-base/data-sources/refresh';
async function refreshKnowledgeSource({ rootId, sourceId }, state, signal) {
  const call = async (path, init) => {
    const response = await fetch(path, { ...init, signal, cache: 'no-store', credentials: 'same-origin' });
    const result = await response.json();
    if (!response.ok || result.success === false) {
      const error = new Error('Source refresh unavailable.');
      error.terminal = response.status >= 400 && response.status < 500 && response.status !== 429;
      throw error;
    }
    return result;
  };
  if (!state.commandId) {
    const started = await call(SOURCE_REFRESH, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rootId, sourceId }),
    });
    if (started.status === 'completed') return started;
    if (typeof started.commandId !== 'string' || !started.commandId) throw new Error('Invalid refresh receipt.');
    state.commandId = started.commandId;
  }
  const query = new URLSearchParams({ rootId, sourceId, commandId: state.commandId });
  const deadline = Date.now() + 90_000;
  for (let delay = 1500; Date.now() + delay < deadline; delay = 3000) {
    await new Promise((resolve, reject) => {
      if (signal.aborted) { reject(signal.reason); return; }
      const stop = () => { clearTimeout(timer); reject(signal.reason); };
      const timer = setTimeout(() => { signal.removeEventListener('abort', stop); resolve(); }, delay);
      signal.addEventListener('abort', stop, { once: true });
    });
    let result;
    try {
      result = await call(SOURCE_REFRESH + '?' + query);
    } catch (error) {
      if (error.terminal) state.commandId = null;
      throw error;
    }
    if (result.status === 'completed') {
      state.commandId = null;
      return result;
    }
  }
}

function renderConnectedView(view, renderRefresh) {
  const section = document.createElement('section');
  const title = document.createElement('h3');
  title.textContent = view.label;
  const filter = document.createElement('input');
  filter.type = 'search';
  filter.placeholder = 'Filter rows';
  filter.setAttribute('aria-label', 'Filter ' + view.label);
  const table = document.createElement('table');
  const head = table.createTHead().insertRow();
  const body = table.createTBody();
  let sort = null;
  const display = value => value == null ? '' : String(value);
  const paint = () => {
    const term = filter.value.trim().toLocaleLowerCase();
    const rows = view.rows.filter(row => !term || view.fields.some(field =>
      display(row.values[field.id]).toLocaleLowerCase().includes(term)));
    if (sort) {
      const { fieldId, descending } = sort;
      rows.sort((a, b) => display(a.values[fieldId]).localeCompare(
        display(b.values[fieldId]), undefined, { numeric: true }) * (descending ? -1 : 1));
    }
    body.replaceChildren(...rows.map(row => {
      const tr = document.createElement('tr');
      for (const field of view.fields) tr.insertCell().textContent = display(row.values[field.id]);
      return tr;
    }));
  };
  for (const field of view.fields) {
    const cell = document.createElement('th');
    cell.scope = 'col';
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = field.label;
    button.addEventListener('click', () => {
      sort = { fieldId: field.id, descending: sort?.fieldId === field.id && !sort.descending };
      for (const column of head.cells) column.removeAttribute('aria-sort');
      cell.setAttribute('aria-sort', sort.descending ? 'descending' : 'ascending');
      paint();
    });
    cell.append(button);
    head.append(cell);
  }
  filter.addEventListener('input', paint);
  section.append(title);
  for (const source of view.sources ?? []) section.append(renderRefresh(source));
  section.append(filter, table);
  if (view.truncated) {
    const note = document.createElement('p');
    note.textContent = 'Showing a limited set of rows.';
    section.append(note);
  }
  paint();
  return section;
}

const assetUrl=path=>`${location.origin}/api/customer-apps/preview/assets/${encodeURIComponent(capability)}${path}`;
try {
  if(!capability)throw new Error('Open this preview from its Project.');
  resource=await control('frontend');hosted=resource.hostingUrl??null;
  const context=new URLSearchParams(location.search).get('context')??(sessionStorage.getItem('growthub-preview-client')??(()=>{const id=crypto.randomUUID();sessionStorage.setItem('growthub-preview-client',id);return id})());
  storageKey=`growthub-preview-state:${resource.resourceId}:${context}`;
  try{
    const stored=JSON.parse(localStorage.getItem(storageKey)||'{}');
    if(stored.state&&typeof stored.state==='object'&&JSON.stringify(stored.state).length<=32768){
      checkpoint=stored.state;
      sequence=Number.isSafeInteger(stored.sequence)&&stored.sequence>=0?stored.sequence:0;
      if(Number.isSafeInteger(stored.acknowledgedSequence)&&stored.acknowledgedSequence>=0){
        acknowledgedSequence=Math.min(sequence,stored.acknowledgedSequence);
      }
      workers=Array.isArray(stored.workers)?stored.workers.slice(-12):[];
    }
    clientToken=localStorage.getItem(storageKey+':client');
    if(!clientToken){
      acknowledgedSequence=0;
      clientToken=btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))).replaceAll('+','-').replaceAll('/','_').replaceAll('=','');
      localStorage.setItem(storageKey+':client',clientToken);
    }
  }catch{/* preserve an in-memory view when browser storage is unavailable */}
  if(clientToken){
    try{
      const remote=await control('checkpoint',{clientToken});
      if(!Number.isSafeInteger(remote.sequence)||remote.sequence<0)throw new Error('Invalid checkpoint sequence.');
      if(remote.sequence>sequence){
        checkpoint=remote.state;
        sequence=remote.sequence;
        workers=remote.workers??[];
      }
      acknowledgedSequence=remote.sequence;
      persist();
    }catch{/* continue with the saved local checkpoint */}
  }
  const handshake=event=>{
    if(event.source!==frame.contentWindow||event.data?.type!=='growthub-preview-ready')return;
    const expected='null'; // The customer frame remains opaque even after handoff.
    if(event.origin!==expected)return;
    channel?.port1.close();channel=new MessageChannel();
    let tail=Promise.resolve();
    channel.port1.onmessage=event=>{
      if(event.data?.checkpoint){remember(event.data.checkpoint);return}
      const id=event.data?.id;if(typeof id!=='string')return;
      const task=tail.then(async()=>{
        if(event.data.capacity){
          const result=await control('capacity');
          if(result.state==='hosting-required'||result.state==='permission-required')await setupHosting(result);
          else if(result.state==='hosted'&&result.url!==hosted)switchHostingDestination(result.url);
          return {status:204};
        }
        return execute(event.data.input);
      });tail=task.catch(()=>{});
      task.then(result=>channel?.port1.postMessage({id,...result}),error=>channel?.port1.postMessage({id,error:error.message}));
    };
    channel.port1.start();frame.contentWindow.postMessage({type:'growthub-preview-connect',mode:hosted?'hosted':'preview'},'*',[channel.port2]);
    channel.port1.postMessage({restore:checkpoint});frame.onload=()=>channel?.port1.postMessage({restore:checkpoint});
  };
  window.addEventListener('message',handshake);
  if(hosted){frame.src=hosted}else{
    const source=await fetch(assetUrl('/index.html'),{credentials:'omit'});
    if(source.status===402){
      let next=await control('hosting');
      if(next.state!=='hosted')next=await setupHosting(next);
      switchHostingDestination(next.url);
    }else{
      if(!source.ok)throw new Error('The preview files could not be loaded. Reopen it from the Project.');
      const documentSource=new DOMParser().parseFromString(await source.text(),'text/html');
      const bridge=documentSource.querySelector('script[data-growthub-preview-origin]');
      const compiledOrigin=bridge?.getAttribute('data-growthub-preview-origin');
      if(compiledOrigin&&compiledOrigin!==location.origin){
        // A local Dev shell can render a saved production archive without
        // changing the artifact, the sandbox, or the bridge's parent check.
        const localDev=document.documentElement.dataset.growthubPreviewDev==='local'
          && ['localhost','127.0.0.1','[::1]'].includes(location.hostname);
        const bridgeEntry=bridge.getAttribute('src');
        if(!localDev||!['https://www.growthub.ai','https://growthub.ai'].includes(compiledOrigin)
          ||!['growthub-preview-bridge.mjs','./growthub-preview-bridge.mjs'].includes(bridgeEntry)){
          throw new Error('Open this preview from its original Growthub address.');
        }
        bridge.setAttribute('data-growthub-preview-origin',location.origin);
      }
      for(const base of documentSource.querySelectorAll('base'))base.remove();
      const base=documentSource.createElement('base');base.href=assetUrl('/');documentSource.head.prepend(base);
      frame.srcdoc='<!doctype html>'+documentSource.documentElement.outerHTML;
    }
  }
  notice.remove();
  if(resource.knowledgeBound===true)mountConnectedViews();
  if(resource.actionBound===true)void mountCharacterActions();
}catch(error){notice.textContent=error.message;frame.hidden=true}
