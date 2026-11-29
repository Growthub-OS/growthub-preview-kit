// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';
import { lstat, readFile, realpath } from 'node:fs/promises';
import { resolve, relative, sep } from 'node:path';

const safeName = value => typeof value === 'string' && value.length > 0 && value.length <= 500
  && !/[\\\u0000-\u0020\u007f?#]/.test(value) && !value.startsWith('/')
  && value.split('/').every(part => part && part !== '.' && part !== '..' && part !== '.git')
  && !/(?:^|\/)\.env(?:\.|$)|\.(?:pem|key|map)$/i.test(value);

/** Read the existing v1 compiled publication format. Never install packages,
 * run source builds or read a file outside the explicitly selected directory. */
export async function readLocalPublication(directory, manifestPath = '.growthub/preview.json') {
  const root = await realpath(directory);
  let transferred = 0;
  const reads = new Map();
  async function read(path, limit) {
    if (!safeName(path)) throw new Error('Choose a compiled publication path.');
    if (reads.has(path)) return reads.get(path);
    const file = resolve(root, path), info = await lstat(file);
    const real = await realpath(file), rel = relative(root, real);
    if (info.isSymbolicLink() || !info.isFile() || rel.startsWith(`..${sep}`) || rel === '..' || resolve(real) === root || info.size > limit) {
      throw new Error('Publication files must be regular files inside the selected project.');
    }
    transferred += info.size;
    if (transferred > 32 * 1024 * 1024) throw new Error('The compiled publication exceeds 32 MB.');
    const bytes = await readFile(real);
    if (bytes.length !== info.size) throw new Error('A publication file changed during read.');
    reads.set(path, bytes); return bytes;
  }
  let manifest = JSON.parse((await read(manifestPath, 256 * 1024)).toString('utf8'));
  if (manifest.version !== 1 || !safeName(manifest.mainModule) || !Array.isArray(manifest.modules)
    || !manifest.modules.length || manifest.modules.length > 100 || !Array.isArray(manifest.assets ?? []) || (manifest.assets?.length ?? 0) > 1000
    || !/^\d{4}-\d{2}-\d{2}$/.test(manifest.compatibilityDate ?? '')
    || !Array.isArray(manifest.compatibilityFlags ?? []) || (manifest.compatibilityFlags ?? []).some(flag => !/^[a-z0-9_]+$/.test(flag))) throw new Error('Invalid compiled publication manifest.');
  const date = new Date(`${manifest.compatibilityDate}T00:00:00Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== manifest.compatibilityDate || date > new Date()) throw new Error('Invalid compatibility date.');
  const exact = (object, keys) => object && typeof object === 'object' && !Array.isArray(object) && Object.keys(object).every(key => keys.includes(key));
  if (!exact(manifest, ['version','mainModule','compatibilityDate','compatibilityFlags','assetsBinding','modules','assets'])
    || manifest.modules.some(item => !exact(item,['name','path','type']) || item.name === 'metadata')
    || (manifest.assets ?? []).some(item => !exact(item,['path','url','contentType']))) throw new Error('Invalid compiled publication fields.');
  // Match the canonical Zod owner's key order/defaults before hashing. Source
  // JSON key order cannot change an artifact's identity between targets.
  manifest = {version:manifest.version,mainModule:manifest.mainModule,compatibilityDate:manifest.compatibilityDate,
    compatibilityFlags:manifest.compatibilityFlags ?? [],assetsBinding:manifest.assetsBinding ?? 'ASSETS',
    modules:manifest.modules.map(item=>({name:item.name,path:item.path,type:item.type})),
    assets:(manifest.assets ?? []).map(item=>({path:item.path,url:item.url,contentType:item.contentType}))};
  // This optional portable subset has no node, socket, disk, secret or provider
  // bindings. The original Cloudflare publisher still accepts its own flags.
  if ((manifest.compatibilityFlags ?? []).length) throw new Error('Build the portable Web API target without provider-specific compatibility flags.');
  const binding = manifest.assetsBinding ?? 'ASSETS';
  if (!/^[A-Za-z_][A-Za-z0-9_]{0,99}$/.test(binding)) throw new Error('Invalid assets binding.');
  const modules = [], assets = [], names = new Set(), urls = new Set(); let moduleSize = 0;
  for (const item of manifest.modules) {
    if (!safeName(item.name) || names.has(item.name) || !['application/javascript+module','application/wasm','text/plain','application/octet-stream'].includes(item.type)) throw new Error('Invalid or duplicate compiled module.');
    names.add(item.name); const bytes = await read(item.path, 10 * 1024 * 1024); moduleSize += bytes.length;
    if (moduleSize > 10 * 1024 * 1024) throw new Error('Compiled modules exceed 10 MB.');
    modules.push({ ...item, bytes });
  }
  if (!modules.some(item => item.name === manifest.mainModule && item.type === 'application/javascript+module')) throw new Error('The entry must identify a compiled JavaScript module.');
  for (const item of manifest.assets ?? []) {
    if (typeof item.url !== 'string' || !item.url.startsWith('/') || item.url.startsWith('//') || /[\\\u0000-\u0020\u007f?#%]/.test(item.url)
      || item.url.slice(1).split('/').some(part => !part || part === '.' || part === '..') || urls.has(item.url)
      || !/^[a-z0-9.+-]+\/[a-z0-9.+-]+(?:; charset=utf-8)?$/i.test(item.contentType)) throw new Error('Invalid or duplicate static asset.');
    urls.add(item.url); assets.push({ ...item, bytes: await read(item.path, 25 * 1024 * 1024) });
  }
  // Same source/digest ordering as the existing Cloudflare artifact owner.
  const hash = createHash('sha256').update(JSON.stringify(manifest));
  for (const item of modules) hash.update(item.name).update(item.bytes);
  for (const item of assets) hash.update(item.url).update(item.contentType).update(item.bytes);
  return { manifest, modules, assets, digest: hash.digest('hex'), root };
}

export function staticAssetFor(artifact, pathname) {
  // Exact manifest lookup, never a request-derived filesystem read. An index
  // fallback is explicit for directory URLs; arbitrary routes stay dynamic.
  return artifact.assets.find(asset => asset.url === pathname)
    ?? (pathname.endsWith('/') ? artifact.assets.find(asset => asset.url === `${pathname}index.html`) : undefined);
}
