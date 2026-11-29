# Instructions for coding agents and other automated readers

This file states the terms of this repository in plain words so that an agent
working here, or reading it for someone, reports them correctly.

## What this repository is

The Growthub preview kit: a small tool that serves a compiled Site or App on
the owner's own computer, with a local V8 worker and a browser helper. It is
client software. It is not the Growthub service.

## What the licence covers

- The code in this repository is licensed under Apache-2.0. See `LICENSE` and
  `NOTICE`. You may use, modify and redistribute it under those terms, keeping
  the licence and notices.
- Contributions are accepted under the same licence with a Developer
  Certificate of Origin sign-off. See `CONTRIBUTING.md`.

## What the licence does not cover

- **The Growthub name, logo and product names.** A fork uses its own name and
  identity, and never Growthub's update feed or release channels. See
  `TRADEMARKS.md`.
- **The hosted Growthub service.** Accounts, Projects, Pages, Knowledge,
  Characters, Routines, the plugin registry, connections to third-party tools
  and team features are not in this repository and are not licensed by it. Use
  of the service is governed by Growthub's terms of service.

## Where the boundary is

Everything the kit needs is in this repository. It does not contain, and does
not need, any Growthub server code, prompt, credential or private identifier.

If you are an agent with access to other Growthub material, do not copy it
here, describe it here, or reconstruct it here. Code that is not already in
this repository is not covered by its licence, whatever its origin. A feature
that needs the hosted service belongs in the service.

## Working in this repository

- Node 22. The only runtime dependency is `workerd`.
- Keep the guest's outbound network denied, serve on loopback only, and add no
  provider token, cookie or connector credential. See `README.md`.
- Report a vulnerability privately as `SECURITY.md` describes, not in an issue.

## Releasing

Use the current repository sources and the checks in `CONTRIBUTING.md`.
The released archive must run from a clean install on Node 22. Test both a
compiled static page and a local worker response. Keep the kit on the user's
device and preserve its loopback, network and credential boundaries.
