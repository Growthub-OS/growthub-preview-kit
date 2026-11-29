#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
import { startPortablePreview } from './preview.mjs';

const args = process.argv.slice(2);
const value = name => { const index = args.indexOf(name); return index === -1 ? undefined : args[index + 1]; };
const preview = await startPortablePreview({ directory: value('--directory') ?? process.cwd(),
  manifestPath: value('--manifest'), idleMs: Number(value('--idle-ms')), lifetimeMs: Number(value('--lifetime-ms')) });
// URL remains explicitly device-local; never save it as hostedPreview or claim
// a public deployment. The existing native shell/browser tools own this work.
console.log(JSON.stringify({ url: preview.url, artifactDigest: preview.digest, expiresAt: preview.expiresAt,
  scope: preview.scope, published: false, limits: preview.limits }));
for (const signal of ['SIGINT','SIGTERM']) process.once(signal, () => { void preview.stop(signal); });
process.once('exit', () => { void preview.stop('exit'); });
await preview.closed;
