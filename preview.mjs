// SPDX-License-Identifier: Apache-2.0
import { createServer, request as httpRequest } from 'node:http';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { readLocalPublication, staticAssetFor } from './artifact.mjs';
import { writeWorkerdConfig } from './workerd-config.mjs';

const DEFAULT_BINARY = createRequire(import.meta.url).resolve('workerd/bin/workerd');
const bounded = (value, fallback, min, max) => Number.isInteger(value) && value >= min && value <= max ? value : fallback;

/** Optional preview/helper process, not an agent runtime. Only owner-selected
 * compiled code executes; the provider's native tool call remains the permission
 * and execution receipt. No provider daemon, account, stream or DB is modified. */
export async function startPortablePreview(options) {
  if (process.platform === 'win32') throw new Error('The local Unix-socket launcher is not qualified on Windows. Existing hosting remains available.');
  const artifact = await readLocalPublication(options.directory, options.manifestPath);
  const privateDir = await mkdtemp(join(tmpdir(), 'growthub-v8-'));
  const socket = join(privateDir, 'runtime.sock');
  const configPath = await writeWorkerdConfig(artifact, privateDir, `unix:${socket}`);
  const limits = {
    idleMs: bounded(options.idleMs, 60_000, 100, 300_000),
    lifetimeMs: bounded(options.lifetimeMs, 900_000, 200, 3_600_000),
    requestMs: bounded(options.requestMs, 500, 50, 5_000),
    requests: bounded(options.maxRequests, 10_000, 1, 100_000),
    responseBytes: bounded(options.maxResponseBytes, 1024 * 1024, 1024, 5 * 1024 * 1024),
  };
  const stopToken = randomBytes(32).toString('base64url');
  const createdAt = Date.now();
  let child = null, starting = null, stopped = false, dynamicActive = false, served = 0, idleTimer;
  let diagnostic = ''; let runtimePid = null;
  let resolveClosed;
  const closed = new Promise(resolve => { resolveClosed = resolve; });
  const touch = () => { clearTimeout(idleTimer); idleTimer = setTimeout(() => { void stop('idle'); }, limits.idleMs); idleTimer.unref(); };
  async function stop(reason = 'stopped') {
    if (stopped) return closed;
    stopped = true; clearTimeout(idleTimer); clearTimeout(lifetime);
    // Only this launch's own child is signalled. Never enumerate or kill other
    // providers, browsers, workerd instances or user processes.
    child?.kill('SIGTERM');
    server.closeAllConnections(); server.close();
    await rm(privateDir, { recursive: true, force: true });
    resolveClosed(reason); return closed;
  }
  async function ensureWorker() {
    if (stopped) throw new Error('Preview expired.');
    if (child && !starting) return;
    if (starting) return starting;
    starting = (async () => {
      // A fixed POSIX supervisor owns this one child. Closing the launcher's
      // stdin (including an abrupt launcher crash) kills/reaps only that V8
      // process. No customer text is interpolated into shell source.
      const supervisor = `private=$1; shift; trap 'kill -KILL "$worker" 2>/dev/null; wait "$worker" 2>/dev/null; /bin/rm -rf -- "$private"' EXIT; trap 'exit 0' TERM INT HUP; "$@" & worker=$!; printf "%s\\n" "$worker" >&3; read -r control || true`;
      child = spawn('/bin/sh', ['-c', supervisor, 'growthub-preview', privateDir, options.binary ?? DEFAULT_BINARY, 'serve', configPath], {
        cwd: privateDir, stdio: ['pipe', 'ignore', 'pipe', 'pipe'],
        // Deliberately no HOME, credential, database, cloud or provider env.
        env: { LANG: 'en_US.UTF-8', TZ: 'UTC' },
      });
      child.stdio[3].once('data', bytes => { const pid = Number(bytes.toString().trim()); if (Number.isSafeInteger(pid) && pid > 1) runtimePid = pid; });
      let failed = false;
      child.on('error', () => { failed = true; });
      child.stderr.on('data', data => { diagnostic = (diagnostic + data.toString()).slice(-8192); });
      child.on('exit', () => { if (!stopped) void stop('runtime-exited'); });
      const end = Date.now() + 5000;
      while (Date.now() < end && !failed && !stopped) {
        // Readiness must not invoke customer code or produce an extra effect.
        const connected = await stat(socket).then(value => value.isSocket(), () => false);
        if (connected) return;
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      throw new Error('The portable runtime could not start.');
    })();
    try { await starting; } finally { starting = null; }
  }
  const server = createServer(async (request, response) => {
    const expectedHost = `127.0.0.1:${server.address().port}`;
    if (request.headers.host !== expectedHost) { response.writeHead(421); response.end(); return; }
    const url = new URL(request.url, `http://${expectedHost}`);
    if (request.headers['sec-fetch-site'] === 'cross-site') { response.writeHead(403); response.end(); return; }
    if (request.headers.origin && request.headers.origin !== url.origin) { response.writeHead(403); response.end(); return; }
    if (url.pathname === '/__growthub/stop') {
      if (request.method !== 'POST' || request.headers.authorization !== `Bearer ${stopToken}`) { response.writeHead(403); response.end(); return; }
      response.writeHead(204); response.end(); setImmediate(() => { void stop(); }); return;
    }
    if (stopped || ++served > limits.requests) { response.writeHead(503); response.end('This local preview has ended.'); return; }
    touch();
    const asset = ['GET','HEAD'].includes(request.method) && staticAssetFor(artifact, url.pathname);
    if (asset) {
      response.writeHead(200, { 'Content-Type': asset.contentType, 'Content-Length': asset.bytes.length,
        'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, max-age=60' });
      response.end(request.method === 'HEAD' ? undefined : asset.bytes); return;
    }
    // The helper serializes only its own short dynamic calls. This has no
    // relationship to parallel chats, model execution or published Routines.
    if (dynamicActive) { response.writeHead(503, { 'Retry-After': '1' }); response.end('Preview is busy.'); return; }
    dynamicActive = true;
    try {
      await ensureWorker();
      if (stopped) return;
      const chunks = []; let inputSize = 0;
      for await (const chunk of request) {
        inputSize += chunk.length;
        if (inputSize > 1024 * 1024) throw new Error('Preview input exceeds 1 MB.');
        chunks.push(chunk);
      }
      const result = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => { outgoing.destroy(); reject(new Error('Preview execution exceeded its wall deadline.')); }, limits.requestMs);
        // No browser cookies, Authorization or control headers enter guest code.
        const outgoing = httpRequest({ socketPath: socket, path: `${url.pathname}${url.search}`, method: request.method,
          headers: { host: expectedHost, ...(request.headers['content-type'] ? { 'content-type': request.headers['content-type'] } : {}) } }, incoming => {
          const parts = []; let size = 0;
          incoming.on('data', data => { size += data.length; if (size > limits.responseBytes) { outgoing.destroy(); reject(new Error('Preview output exceeds its budget.')); } else parts.push(data); });
          incoming.on('error', reject);
          incoming.on('end', () => { clearTimeout(timer); resolve({ status: incoming.statusCode, headers: incoming.headers, bytes: Buffer.concat(parts) }); });
        });
        outgoing.on('error', error => { clearTimeout(timer); reject(error); });
        outgoing.end(Buffer.concat(chunks));
      });
      const headers = { 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' };
      for (const key of ['content-type','content-language']) if (typeof result.headers[key] === 'string') headers[key] = result.headers[key];
      response.writeHead(result.status ?? 502, headers); response.end(request.method === 'HEAD' ? undefined : result.bytes);
    } catch {
      // Abort alone does not stop a spinning V8 isolate: terminate this private
      // process too. Never retry an uncertain POST against another target.
      child?.kill('SIGTERM');
      if (!response.headersSent) response.writeHead(503, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ error: 'This short local preview execution ended. Start the same artifact again to continue.' }));
    } finally { dynamicActive = false; }
  });
  const lifetime = setTimeout(() => { void stop('lifetime'); }, limits.lifetimeMs); lifetime.unref();
  server.headersTimeout = 5000; server.requestTimeout = 5000;
  try { await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); }); }
  catch (error) { await stop('listen-failed'); throw error; }
  touch();
  return {
    url: `http://127.0.0.1:${server.address().port}`, digest: artifact.digest,
    expiresAt: new Date(createdAt + limits.lifetimeMs).toISOString(),
    scope: 'local-device', publication: false, limits,
    stopToken, stop, closed,
    diagnostics: () => diagnostic,
    state: () => ({ stopped, served, isolateStarted: Boolean(child), runtimePid, dynamicActive }),
  };
}
