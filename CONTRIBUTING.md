# Contributing

Contributions are accepted under the repository licence, Apache-2.0
(inbound = outbound).

- Sign off every commit (`git commit -s`). The sign-off certifies the
  [Developer Certificate of Origin 1.1](https://developercertificate.org/):
  you wrote the change or have the right to submit it under this licence.
- New source files start with `SPDX-License-Identifier: Apache-2.0`.
- Do not add code under a licence that is incompatible with Apache-2.0, and
  record third-party code in NOTICE.
- Do not commit credentials, customer data or private diagnostics.
- Keep the kit's limits: loopback only, guest outbound network denied, no
  credentials, bounded lifetime.

Security reports go through SECURITY.md, not issues or pull requests.

## Release checks

- Start from the latest reviewed source and keep the version in
  `package.json` consistent with the published artifact.
- Install the packaged archive in a clean directory with Node 22. Run the
  documented examples and open a compiled static page and a local worker
  response on loopback.
- Verify the public release download independently. Preserve the Apache-2.0
  licence, NOTICE, attribution and DCO sign-off.
- Keep preview compute on the local device. The optional browser helper runs
  with explicitly provided inputs in its own browser worker. Preserve both
  paths independently of hosted accounts and paid services.
