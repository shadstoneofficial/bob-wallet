# Bob follow-up beta work — December 13, 2026

Starting point: master `2c089a34d79d2fb106b1a6ac5c004327b50c0f26`, whose tree
matches published Apple Silicon beta 2.3.26. The separate feature thread owns
Shakedex renewal, pending-publication work and remaining expiry notices. PRs #34,
#37, #39 and #40 are merged; do not repeat their implementation here.

This branch prepares **2.3.27**, not yet tagged or published. Recheck version
availability and the other thread before release. No stable feed is changed.

## Navigation

The Check for updates menu still waits for renderer readiness and checks the
feed. If the wallet is locked, General settings redirects to
`/login?next=updates`. After successful authentication the login route is replaced
by General settings, whose first section is App updates. Failed authentication
retains the intent for retry. Only the explicit `updates` value is accepted;
arbitrary destinations are not followed. Existing pending purchase deeplinks
retain precedence. Normal login continues to Overview.

Regression tests cover locked/unlocked routing, setup without a wallet, failed
unlock and verification, retry, consumption of the intent, unsupported intents,
and both existing purchase-deeplink paths.

## Platform preparation

The existing packaging matrix builds arm64 Mac, Intel Mac, Windows x64 MSI and
Linux x64 AppImage. Macs must pass signing, notarization, stapling, package/module
validation and isolated regtest smoke. Windows/Linux additionally run the same
structured startup/reopen/shutdown smoke against the unpacked candidate; Linux
uses Xvfb. The smoke-only window-close exception allows that test to reopen a
window on Windows/Linux without changing ordinary application close behavior.

Unpacked startup is not MSI installation, AppImage integration, native Mac
replacement, or wallet-preservation acceptance. Record these outcomes separately.
Windows/Linux continue to offer manual updates only.

## Live-upgrade acceptance boundary

The published 2.3.24–2.3.26 betas query the stable-only GitHub feed, whose latest
stable is 2.3.21 at intake. They will not offer another beta. Ordinary packaged
acceptance mode deliberately does not start the updater. Neither a newer beta
artifact nor a successful ordinary acceptance launch establishes a public-feed
installation. Do not promote a beta, rewrite a published artifact, override
production trust policy, or touch real Bob data to manufacture this result.

Before the next stable delivery, independently reviewed private fixture builds
may test current native updater code using a distinct bundle ID, authenticated
disposable regtest profile and loopback-only feed. Preserve source/target hashes,
wallet identities/addresses, preferences and synthetic proof/receipt data. Verify
wallet shutdown, native staging, install invocation and actual installed target
version/commit separately, then reopen the same profile. An exit code is not
replacement evidence. Label this private-fixture evidence explicitly. Actual
public-feed upgrade acceptance remains pending an approved eligible stable target
and an isolated machine/user environment with disposable wallets.

## Device handoff requirements

After artifacts verify, provide exact commit/version/checksums and isolated
launch commands. Arthur should test closed-window menu navigation while locked
and previously unlocked, failed-password retry, both original disposable wallets,
Thai/dark preferences and clean shutdown/relaunch. Do not replace or initialize
his retained profile, normal Bob installation, or real wallet data.

Intel native replacement requires Intel hardware; Rosetta evidence is separate.
Windows MSI install/uninstall and Linux AppImage launch/manual-update behavior
need disposable machine/user environments. Record untested cases rather than
equating source tests or the packaging job with device acceptance.
