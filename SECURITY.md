# Security Policy

## Supported versions

Only the latest stable release is supported. Once the latest stable version is published, all older builds are no longer supported immediately.
Pre-release, beta, local and unofficial development builds are unsupported.

## Reporting a vulnerability

Please **DO NOT** open a public issue for security problems.

**Submit reports to Blue-Frontier/ds-core** through GitHub private vulnerability reporting firstly:
<https://github.com/Blue-Frontier/ds-core/security/advisories/new> (Security -> Advisories -> Report a vulnerability), **NO MATTER** if the report is related to ds-core or only dev-sidecar. That is because the private vulnerability reporting of dev-sidecar can only be enabled by the repo owner who keeping inactive for months.

If GitHub private vulnerability reporting is unavailable or you have got no reply from that in 7 days, PGP-encrypted email to **<cuteomega@foxmail.com>** is accepted as a fallback. Plain-text email reports are not accepted; encrypt the report with the public key below and send the encrypted message as a **plain-text attachment** (for example a `.asc` or `.txt` file), not inline in the email body. (It is convenient for me to decrypt that :)

This mailbox is hosted by Tencent QQ Mail in the PRC so notifications can be received promptly, but considering the laws of the PRC, we cannot trust them. That is why we need to keep the encrypting discipline.

The public key fingerprint is:

```
6C04 3D82 B6A3 5CC8 9C79  7773 47E3 F360 491D F7F9
```

Please include:

- dev-sidecar version and operating system;
- steps to reproduce, or a minimal PoC;
- affected component (proxy engine, TLS/CA, update, Electron IPC, plugins);
- logs if relevant, with tokens and personal data removed;
- impact assessment if you have one.
- your public key as an attachment `.asc`, if you want me to reply encrypted

## Scope

In scope:

- the proxy engine and core (`vendor/ds-core`, `packages/core`, `packages/mitmproxy`);
- TLS interception, certificate generation and CA handling;
- DNS/SNI handling, interception rules and configuration merging;
- plugin shell commands and privilege escalation helpers;
- the auto-update download and extraction path;
- the Electron IPC bridge and locally loaded renderer code;
- vulnerabilities in bundled binaries under `packages/gui/extra/`
  (`EnableLoopback.exe`, `sysproxy.exe`) — report them like any other finding.

Out of scope:

- vulnerabilities in third-party dependencies (report them upstream, but tell us
  if dev-sidecar needs a version bump);
- issues that require the user to disable TLS verification (`proxy.verifySsl=false`). The user's security can never be the cost of the network access;
- local privilege escalation unrelated to the proxy logic.

## Response

There is no fixed SLA and no guaranteed fix deadline. We will acknowledge a report as soon as we can, share our assessment, and schedule a fix based on severity and the release plan. There is no bug bounty, but we are happy to credit reporters in the release notes unless you prefer to stay anonymous. If the issue is critical and we have not fix it for 90 days, you can publish that to warn our users.

## PGP public key

The key may be changed, so you need to always refer to the latest key. If we lose the private key or the password, we may generate a new key, commit here and request you to report again.

**ATTENTION:** only the maintainer's changes for the key can be trusted! Other changes should be considered as attack!

```
-----BEGIN PGP PUBLIC KEY BLOCK-----

  mDMEatv48xYJKwYBBAHaRw8BAQdAc1VD4WyhnlKwgvzVsghPZfvs/NVOZfJtLiSy
  So9CN1a0ImN1dGUtb21lZ2EgPGN1dGVvbWVnYUBmb3htYWlsLmNvbT6IrwQTFgoA
  VxYhBGwEPYK2o1zInHl3c0fj82BJHff5BQJq2/jzGxSAAAAAAAQADm1hbnUyLDIu
  NSsxLjEyLDIsMQIbAwULCQgHAgIiAgYVCgkICwIEFgIDAQIeBwIXgAAKCRBH4/Ng
  SR33+e4DAQCU4sdbhcbbHpkIqze9PhvJvaIxiUB+T/3+SuyRcYEFsQEApH3YKJim
  1QFoTv34JrLEMHSMKnFZz0epnxUy3TGxMAS4OARq2/jzEgorBgEEAZdVAQUBAQdA
  J46Jku2z1LSeI73O7PG/7gPe5TLHKDTovjL7+AJXyEkDAQgHiJQEGBYKADwWIQRs
  BD2CtqNcyJx5d3NH4/NgSR33+QUCatv48xsUgAAAAAAEAA5tYW51MiwyLjUrMS4x
  MiwyLDECGwwACgkQR+PzYEkd9/lktwEAj/i1e0MAMiQ/3Xjq1cy2RhBdZ7Dzugr7
  GTzMPxwmh3sBAKjgCrQC3tel8wP1hmiheioGoX/Lv55hD2+khk1ET/YP
  =utib
  -----END PGP PUBLIC KEY BLOCK-----
```
