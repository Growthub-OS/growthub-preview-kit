// SPDX-License-Identifier: Apache-2.0
/** Foreground, explicitly consented portable computation. This is not a host
 * for native agents/Routines, a background scheduler, or a credential bridge.
 * Browser heap limits are browser-owned; this does not claim a 64 MB hard cap. */
export async function createBrowserIsolate({ source, consent = false, timeoutMs = 500, idleMs = 30_000, onLifecycle }) {
  if (!consent || document.visibilityState !== 'visible') throw new Error('Active-page consent is required.');
  if (typeof source !== 'string' || new TextEncoder().encode(source).length > 1024 * 1024) throw new Error('Compile a browser helper smaller than 1 MB.');
  if (!Number.isInteger(timeoutMs) || timeoutMs < 50 || timeoutMs > 5000 || !Number.isInteger(idleMs) || idleMs < 100 || idleMs > 60_000) throw new Error('Invalid foreground helper budget.');
  const nonce = crypto.randomUUID(), frame = document.createElement('iframe');
  frame.hidden = true; frame.style.display = 'none'; frame.sandbox = 'allow-scripts'; frame.referrerPolicy = 'no-referrer';
  const bootstrap = `addEventListener('message', function connect(e) {
    if(e.source!==parent||!e.ports[0])return;
    removeEventListener('message',connect);
    const port=e.ports[0]; let worker,urls=[];
    port.onmessage=event=>{
      const data=event.data;
      if(data.type==='init'){
        const workerUrl=URL.createObjectURL(new Blob([data.source],{type:'application/javascript'}));urls.push(workerUrl);
        worker=new Worker(workerUrl);
        worker.onmessage=e=>port.postMessage(e.data);
        worker.onerror=()=>port.postMessage({error:'The foreground helper could not start.'});
        return;
      }
      if(data.type==='stop'){worker?.terminate();for(const url of urls)URL.revokeObjectURL(url);port.close();return;}
      worker?.postMessage(data);
    };port.start();
  });parent.postMessage({growthubReady:${JSON.stringify(nonce)}},'*');`;
  // Opaque-origin frame + inherited CSP is the network/storage boundary.
  // Overwriting fetch() would not be a security boundary and is not used.
  frame.srcdoc = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}' blob:; worker-src blob:; connect-src 'none'; base-uri 'none'; form-action 'none'"><script nonce="${nonce}">${bootstrap}</script>`;
  const channel = new MessageChannel(); let stopped = false, active = null, idleTimer, started = false;
  function report(state) { try { onLifecycle?.({id:nonce,state,at:new Date().toISOString()}); } catch { /* diagnostics cannot break execution */ } }
  function dispose(reason) {
    if (stopped) return; stopped = true; if(started)report('released'); clearTimeout(idleTimer);
    document.removeEventListener('visibilitychange', visible); window.removeEventListener('pagehide', dispose);
    active?.reject(new Error(typeof reason==='string'?reason:'The foreground helper ended.')); active = null;
    channel.port1.postMessage({ type:'stop' }); channel.port1.close(); frame.remove();
  }
  function visible() { if (document.visibilityState !== 'visible') dispose('This preview paused while its tab was inactive. Its inputs are saved.'); }
  function touch() { clearTimeout(idleTimer); idleTimer = setTimeout(dispose, idleMs); }
  document.addEventListener('visibilitychange', visible); window.addEventListener('pagehide', dispose, { once:true });
  try {
    await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{window.removeEventListener('message',ready);reject(new Error('The foreground helper could not start.'));},3000);
      function ready(event) {
        if(event.source!==frame.contentWindow||event.data?.growthubReady!==nonce)return;
        window.removeEventListener('message',ready);
        channel.port1.onmessage=e=>{if(e.data?.ready){clearTimeout(timer);resolve();}else if(e.data?.error){clearTimeout(timer);reject(new Error(e.data.error));}};
        frame.contentWindow.postMessage({},'*',[channel.port2]); channel.port1.postMessage({type:'init',source});
      }
      window.addEventListener('message',ready);document.body.append(frame);
    });
  } catch(error) { dispose(); throw error; }
  channel.port1.onmessage=event=>{
    if(event.data?.error && !event.data?.id){dispose();return;}
    if(!active||event.data?.id!==active.id)return;
    const pending=active;active=null;
    if(typeof event.data.body==='string'&&new TextEncoder().encode(event.data.body).length<=1024*1024
      &&Number.isInteger(event.data.status)&&event.data.status>=200&&event.data.status<=599) pending.resolve(event.data);
    else pending.reject(new Error('The foreground helper did not return a valid result.'));
    touch();
  };
  started=true;report('started');
  touch();
  return { dispose, get active(){return !stopped}, async fetch(request) {
    if(stopped||document.visibilityState!=='visible')throw new Error('The foreground helper is not active.');
    if(active)throw new Error('This helper already has an active request.');
    // Copy only caller-supplied data. No Cookie, Authorization or ambient
    // session token is read from this page or forwarded into the Worker.
    const body=['GET','HEAD'].includes(request.method)?undefined:await request.text();
    if(body&&new TextEncoder().encode(body).length>64*1024)throw new Error('The foreground helper input exceeds 64 KB.');
    if(stopped||active)throw new Error('The foreground helper is no longer available for this request.');
    const id=crypto.randomUUID();clearTimeout(idleTimer);
    const result=await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{dispose('The foreground helper exceeded its deadline.');reject(new Error('The foreground helper exceeded its deadline.'));},timeoutMs);
      active={id,resolve:value=>{clearTimeout(timer);resolve(value);},reject:error=>{clearTimeout(timer);reject(error);}};
      channel.port1.postMessage({id,input:{url:request.url,method:request.method,headers:request.headers.has('content-type')?{'content-type':request.headers.get('content-type')}:{},body}});
    });
    return new Response([204,205,304].includes(result.status)?null:result.body,{status:result.status,headers:result.contentType?{'content-type':result.contentType}:{}});
  }};
}
