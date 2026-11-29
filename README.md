# Portable previews · developer preview

This optional kit runs a compiled Growthub Sites/Apps v1 publication on the
owner's computer, with no Cloudflare account or cloud model execution. It does
not publish a website. An offline computer cannot serve public visitors.
Existing hosting, deployments, custom domains, providers, Routines and plugin
permissions are unchanged.

Use Node 22. In the extracted kit directory, install the exact official runtime
with `npm install`. From the existing provider's normal approved shell, run:

```sh
node /absolute/path/to/kit/cli.mjs --directory /absolute/path/to/project
```

Use the actual loopback URL returned by that command in the existing Browser
surface. The URL is valid on that device only. Keep the process in its normal
foreground shell session; Stop/Ctrl-C, inactivity or expiry tears it down. Do not
save this URL as a published preview or attach a public domain to it.

The input is the existing `.growthub/preview.json` format with standard Web APIs
and no provider-specific compatibility flags. If the project already has compiled
HTML/CSS/JS output, the optional Bun compiler builds that manifest:

```sh
bun /absolute/path/to/kit/build.mjs --directory /absolute/path/to/project --static dist/client
# Add --entry worker.ts for an explicitly selected dynamic Web API entry.
# Add --browser-entry public-helper.ts only for a separate, public helper.
```

This consumes the project's existing compiled frontend output. It does not turn
an arbitrary SSR application into static HTML or provision database/secret bindings.
Compiled files are read only from the selected project. Static requests are served
before workerd starts. Dynamic requests lazily start a private workerd process,
with outbound network disabled and an ASSETS binding only. Request input, output,
wall deadline, idle time and total lifetime are bounded. The wall deadline is not
a claim of a hard CPU or 64 MB heap limit. workerd's own sandbox is not sufficient
for hostile multi-tenant hosting; only owner-selected development code is qualified
by this kit. Do not expose its loopback port or use it as a public tenant server.

For a browser-only application, ship the generated `growthub-browser-runtime.mjs`
and explicitly public `growthub-client-helper.mjs` with static assets. After a real
user action, fetch that public helper source and pass it to
`createBrowserIsolate({source, consent:true})`, then use its `fetch(Request)` method.
The helper runs in a network-denied worker behind an opaque-origin iframe. It
receives caller-supplied data, not page cookies, provider OAuth or native APIs.
It stops on page hiding, deadline, inactivity or disposal. Browser memory limits
are browser-owned. Closed tabs do not run background work.

Native agents, connector writes, scheduled Routines and approvals continue using
Growthub's existing native tools and Runtime v2. Do not copy browser login tokens,
use a helper as an OAuth bridge, or retry an uncertain write on another target.
Public hosting is a separate explicit publication through the existing hosting
path. The optional self-hosted public burst tier is not activated by this kit.

## Licence

Apache-2.0; see `LICENSE` and `NOTICE`. The licence covers this code. It does not
grant use of the Growthub name or logo, and it does not cover Growthub's hosted
service, which is used under Growthub's terms with a Growthub account.
