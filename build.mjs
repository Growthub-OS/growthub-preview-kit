// SPDX-License-Identifier: Apache-2.0
/** Run with Bun in the existing native provider/project environment. This is
 * an opt-in artifact compiler, never a server-side build or package installer. */
import { mkdir, readdir, realpath, writeFile, stat, lstat, rename, unlink } from 'node:fs/promises'
import { relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'

const args = process.argv.slice(2)
function option(name) { const at = args.indexOf(name); return at < 0 ? undefined : args[at + 1] }
const root = await realpath(option('--directory') ?? process.cwd())
const staticDirectory = await realpath(resolve(root, option('--static') ?? 'dist/client'))
if (staticDirectory === root || relative(root, staticDirectory).split(sep).some(part => ['..','node_modules','.git'].includes(part))) throw new Error('Choose compiled static output inside this project.')
async function ownedDirectory(directory) {
  const path = relative(root,directory)
  if (path.split(sep).includes('..')) throw new Error('Output must stay in this project.')
  let current = root
  for (const part of path.split(sep).filter(Boolean)) {
    current=resolve(current,part)
    const existing=await lstat(current).catch(error=>{if(error.code==='ENOENT')return null;throw error})
    if(existing && (!existing.isDirectory() || existing.isSymbolicLink())) throw new Error('Output directories cannot be symlinks.')
    if(!existing)await mkdir(current)
  }
}
async function atomicWrite(destination, bytes) {
  await ownedDirectory(resolve(destination,'..'))
  const temporary=destination+'.'+randomUUID()+'.tmp'
  try {await writeFile(temporary,bytes,{flag:'wx'});await rename(temporary,destination)}
  finally {await unlink(temporary).catch(error=>{if(error.code!=='ENOENT')throw error})}
}
const previewOrigin = new URL(option('--preview-origin') ?? 'https://www.growthub.ai').origin
const parsedOrigin=new URL(previewOrigin)
if(parsedOrigin.protocol!=='https:' && !(parsedOrigin.protocol==='http:'&&['localhost','127.0.0.1'].includes(parsedOrigin.hostname)))throw new Error('Choose the exact Growthub preview origin.')
const output = resolve(root, '.growthub/output')
await ownedDirectory(output)
const entry = option('--entry')
let moduleSource
if (entry) {
  const path = await realpath(resolve(root, entry))
  if (relative(root, path).split(sep).includes('..')) throw new Error('Choose a worker entry inside this project.')
  const result = await Bun.build({ entrypoints: [path], target: 'browser', format: 'esm', splitting: false, minify: true, sourcemap: 'none' })
  if (!result.success || result.outputs.length !== 1) throw new AggregateError(result.logs, 'Build the portable Web API entry.')
  // The ordinary server target keeps its original behavior and bindings.
  // Only the separate, explicitly public preview target below adds the bridge.
  moduleSource=await result.outputs[0].text()
} else {
  moduleSource = 'export default{fetch(request,env){return env.ASSETS.fetch(request)}}'
}
await atomicWrite(resolve(output, 'worker.mjs'), moduleSource)
const types = { html:'text/html; charset=utf-8', js:'application/javascript; charset=utf-8', mjs:'application/javascript; charset=utf-8', css:'text/css; charset=utf-8', json:'application/json', svg:'image/svg+xml', png:'image/png', jpg:'image/jpeg', jpeg:'image/jpeg', webp:'image/webp', ico:'image/x-icon', txt:'text/plain', woff:'font/woff', woff2:'font/woff2' }
const assets = []
let assetBytes = 0
async function visit(directory) {
  for (const file of (await readdir(directory, { withFileTypes: true })).sort((a,b)=>a.name.localeCompare(b.name))) {
    if (file.name.startsWith('.') || file.name.endsWith('.map') || file.isSymbolicLink()) continue
    const source = resolve(directory, file.name)
    if (file.isDirectory()) { await visit(source); continue }
    if (!file.isFile() || /\.(?:key|pem)$/i.test(file.name)) continue
    assetBytes += (await stat(source)).size
    if (assets.length >= 999 || assetBytes > 31 * 1024 * 1024) throw new Error('Static output exceeds this publication budget.')
    const path = relative(staticDirectory, source).split(sep).join('/')
    const destination = resolve(output, 'public', path)
    if(path.endsWith('.html')){
      const relativeBridge=relative(resolve(path,'..'),resolve('growthub-preview-bridge.mjs')).split(sep).join('/')
      const html=await new HTMLRewriter().on('script[data-growthub-preview-origin]',{element(el){el.remove()}}).on('head',{element(el){el.prepend(`<script src="${relativeBridge}" data-growthub-preview-origin="${previewOrigin}"></script>`,{html:true})}}).transform(new Response(Bun.file(source))).text()
      await atomicWrite(destination,html)
    }else await atomicWrite(destination, await Bun.file(source).bytes())
    assets.push({ url: `/${path}`, path: `.growthub/output/public/${path}`, contentType: types[file.name.split('.').at(-1) ?? ''] ?? 'application/octet-stream' })
  }
}
await visit(staticDirectory)
const bridgeRuntime=fileURLToPath(new URL('./preview-bridge.mjs',import.meta.url))
await atomicWrite(resolve(output,'public/growthub-preview-bridge.mjs'),await Bun.file(bridgeRuntime).bytes())
assets.push({url:'/growthub-preview-bridge.mjs',path:'.growthub/output/public/growthub-preview-bridge.mjs',contentType:'application/javascript; charset=utf-8'})
const browserRuntime = fileURLToPath(new URL('./browser.mjs', import.meta.url))
await atomicWrite(resolve(output, 'public/growthub-browser-runtime.mjs'), await Bun.file(browserRuntime).bytes())
assets.push({url:'/growthub-browser-runtime.mjs',path:'.growthub/output/public/growthub-browser-runtime.mjs',contentType:'application/javascript; charset=utf-8'})
// Server code is never implicitly disclosed to a browser. Only a separate,
// explicitly selected public helper is exported for client-side execution.
const browserEntry = option('--browser-entry')
if (browserEntry) {
  const path = await realpath(resolve(root, browserEntry))
  if (relative(root, path).split(sep).includes('..')) throw new Error('Choose a public browser helper inside this project.')
  const wrapper = resolve(output, 'browser-entry.ts')
  await atomicWrite(wrapper, `import handler from ${JSON.stringify(path)};
self.onmessage=async event=>{const {id,input}=event.data;try{
const request=new Request(new URL(input.url,'https://portable.invalid'),{method:input.method,headers:input.headers,body:input.body});
const result=await handler.fetch(request,Object.freeze({}));const body=await result.text();
if(new TextEncoder().encode(body).length>1048576)throw Error();
self.postMessage({id,status:result.status,contentType:result.headers.get('content-type'),body});
}catch{self.postMessage({id,error:'The foreground helper did not complete.'});}};
self.postMessage({ready:true});`)
  const result = await Bun.build({entrypoints:[wrapper],target:'browser',format:'iife',splitting:false,minify:true,sourcemap:'none'})
  if (!result.success || result.outputs.length !== 1 || result.outputs[0].size > 1024 * 1024) throw new Error('Build a public Web API helper smaller than 1 MB.')
  await atomicWrite(resolve(output,'public/growthub-client-helper.mjs'),await result.outputs[0].text())
  assets.push({url:'/growthub-client-helper.mjs',path:'.growthub/output/public/growthub-client-helper.mjs',contentType:'application/javascript; charset=utf-8'})
}
// The resource preview has its own public, stateless server target. Never
// automatically promote the private application server entry into this tier.
const publicPath=resolve(output,'portable-api.mjs')
if(browserEntry){
  const path=await realpath(resolve(root,browserEntry))
  const result=await Bun.build({entrypoints:[path],target:'browser',format:'esm',splitting:false,minify:true,sourcemap:'none'})
  if(!result.success||result.outputs.length!==1)throw new Error('Build the explicitly public preview API.')
  await atomicWrite(publicPath,await result.outputs[0].text())
}else await atomicWrite(publicPath,'export default{fetch(){return new Response("This app has no public preview API",{status:404})}}')
const portableEntry=resolve(output,'portable-entry.ts')
await atomicWrite(portableEntry,`import handler from './portable-api.mjs';export default{async fetch(request,env,ctx){const url=new URL(request.url);if(request.method==='OPTIONS')return new Response(null,{status:204,headers:{'Access-Control-Allow-Origin':'*','Access-Control-Allow-Methods':'GET,HEAD,POST,OPTIONS','Access-Control-Allow-Headers':'content-type'}});let result;if(url.pathname==='/api/__growthub_preview_health')result=Response.json({ready:true});else if(!url.pathname.startsWith('/api/'))result=await env.ASSETS.fetch(request);else result=await handler.fetch(request,Object.freeze({}),ctx);const response=new Response(result.body,result);response.headers.set('X-Growthub-Preview-Executed','1');response.headers.set('Access-Control-Allow-Origin','*');response.headers.set('Access-Control-Expose-Headers','X-Growthub-Preview-Executed');return response}}`)
const portable=await Bun.build({entrypoints:[portableEntry],target:'browser',format:'esm',splitting:false,minify:true,sourcemap:'none'})
if(!portable.success||portable.outputs.length!==1)throw new Error('Build the portable preview target.')
await atomicWrite(resolve(output,'portable-worker.mjs'),await portable.outputs[0].text())
const manifest = { version: 1, mainModule: 'worker.mjs', compatibilityDate: '2026-11-12', compatibilityFlags: [], assetsBinding: 'ASSETS',
  modules: [{ name: 'worker.mjs', path: '.growthub/output/worker.mjs', type: 'application/javascript+module' }], assets }
await atomicWrite(resolve(root, '.growthub/preview.json'), JSON.stringify(manifest, null, 2)+'\n')
await atomicWrite(resolve(root,'.growthub/portable-preview.json'),JSON.stringify({...manifest,mainModule:'portable-worker.mjs',compatibilityFlags:[],modules:[{name:'portable-worker.mjs',path:'.growthub/output/portable-worker.mjs',type:'application/javascript+module'}]},null,2)+'\n')
// These compiler-owned intermediates may contain an absolute native checkout
// path. The two bundled targets are self-contained; only they and public assets
// belong in the committed artifact. Never retain the local import wrappers.
for(const name of ['browser-entry.ts','portable-entry.ts','portable-api.mjs'])await unlink(resolve(output,name)).catch(error=>{if(error.code!=='ENOENT')throw error})
console.log(JSON.stringify({ portableManifest:'.growthub/portable-preview.json', manifest: '.growthub/preview.json', staticFiles: assets.length, dynamic: Boolean(entry), published: false }))
