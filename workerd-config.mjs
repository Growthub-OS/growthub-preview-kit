// SPDX-License-Identifier: Apache-2.0
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/** A private, per-preview workerd process. No disk, environment, TCP, OAuth,
 * unsafeEval, loader or arbitrary outbound binding is granted to customer code. */
export async function writeWorkerdConfig(artifact, directory, socket) {
  const fields = { 'application/javascript+module':'esModule', 'application/wasm':'wasm', 'text/plain':'text', 'application/octet-stream':'data' };
  const modules = [];
  for (const [index, item] of artifact.modules.entries()) {
    const path = `module-${index}.bin`; await writeFile(join(directory, path), item.bytes, { mode: 0o600 });
    modules.push(`(name=${JSON.stringify(item.name)}, ${fields[item.type]}=embed ${JSON.stringify(path)})`);
  }
  const assetSource = `const assets=${JSON.stringify(Object.fromEntries(artifact.assets.map(item => [item.url,{type:item.contentType,data:item.bytes.toString('base64')}]))) };export default{fetch(request){const p=new URL(request.url).pathname;const a=assets[p]||(p.endsWith('/')?assets[p+'index.html']:null);if(!a)return new Response('Not found',{status:404});const b=Uint8Array.from(atob(a.data),c=>c.charCodeAt(0));return new Response(request.method==='HEAD'?null:b,{headers:{'Content-Type':a.type,'X-Content-Type-Options':'nosniff'}})}};`;
  await writeFile(join(directory, 'assets.mjs'), assetSource, { mode: 0o600 });
  const config = `using W=import "/workerd/workerd.capnp";
const config :W.Config=(services=[
 (name="tenant",worker=(modules=[${modules.join(',')}],compatibilityDate=${JSON.stringify(artifact.manifest.compatibilityDate)},globalOutbound="deny",bindings=[(name=${JSON.stringify(artifact.manifest.assetsBinding ?? 'ASSETS')},service="assets")])),
 (name="assets",worker=(modules=[(name="assets.mjs",esModule=embed "assets.mjs")],compatibilityDate=${JSON.stringify(artifact.manifest.compatibilityDate)},globalOutbound="deny")),
 (name="deny",network=(allow=[]))
],sockets=[(name="http",address=${JSON.stringify(socket)},http=(),service="tenant")]);`;
  await writeFile(join(directory, 'config.capnp'), config, { mode: 0o600 });
  return join(directory, 'config.capnp');
}
