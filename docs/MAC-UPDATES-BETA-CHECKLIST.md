# Updater beta preparation — December 6, 2026

The Apple Silicon core upgrade has passed on the isolated signed fixture. This is
enough to continue preparing an opt-in beta; it is not proof that a public Bob
installer or every release gate below has passed. PR #34 remains separate from a
release tag and publication. Never distribute an Arthur fixture as normal Bob.

## Candidate policy

- Proposed version: **2.3.24**, leaving the private 2.3.22/2.3.23 fixture numbers
  distinct. Confirm the tag is still unused before tagging.
- Use a numeric package version and mark the eventual GitHub release
  **prerelease**, with "Public Beta" in its title. The current manifest writer
  accepts numeric versions; do not silently introduce a prerelease-suffix scheme.
- Install this first updater-enabled beta manually. The updater follows only
  stable releases and deliberately rejects GitHub prereleases. Do not change the
  stable feed to force beta delivery. Stable users must not receive this beta
  through automatic discovery.
- Prepare signed/notarized production-identity assets from an exact clean
  candidate commit. Verify downloaded artifacts before publication. The final
  package needs its own isolated startup/wallet smoke; the private fixture's
  bundle ID, feed and activation differ.
- Initial recommended cohort: Apple Silicon Macs, opt-in and with explicit known
  limitations. Native Intel and Rosetta updater claims require their own tests.
  Windows/Linux provide manual downloads, not a native install implementation.

## Evidence and outstanding checks

| Check | Evidence / remaining work |
| --- | --- |
| Source regression and shutdown safety | Product/service/harness suites and Windows/Ubuntu CI pass at the accepted source; rerun after dependency changes. Native observer and wallet code are unchanged by this preparation. |
| Core arm64 installed upgrade | PASS on Arthur's MacBook: exact target commit, installed ASAR matching the signed artifact, Apple trust, same two disposable wallets and Thai/dark preferences. User approved native authorization. |
| Automatic notice, opt-out, offline retry, ordinary quit | PASS in Arthur's retest. Ordinary quit retained the revised source. |
| Handoff never quits / native errors | Source tests cover bounded failed handoff, recovery, late events and injected permission/storage errors. These are not physical OS failure tests. |
| Localized target UI | Thai smoke passed. EN/Chinese/Russian light/dark at two windowed widths remain for Arthur; complete missing cases without requiring unreliable full-screen automation. |
| Closed-window menu | Source readiness ordering passes; actual close-window, reopen-menu and locked-login behavior still needs a conclusive observation. |
| Bad payload / active wallet work | Historical 15-case packaged run covered corrupt, interrupted, wrong identity/version/architecture, active/queued work and late native completion. Current source tests pass; do not relabel old binary evidence as a new native run. |
| Foreign publisher, physical low disk, read-only/DMG launch | Native packaged coverage remains open. Never fill the host disk, change normal Bob permissions, or weaken Gatekeeper to test these. |
| Receipts and Shakedex proof backups | Synthetic backup source regression exists; preservation of populated receipts/proofs across the current native update remains open. Do not use real keys or live transactions to fill this gap. |
| Intel / x64-under-Rosetta | Remain open for installed-upgrade acceptance. An x64 build/startup smoke does not establish successful native replacement. |
| Independent review | Current-head review of shutdown, admission and native signature boundaries remains open. A self-review or green CI is not independent review. |
| Production beta artifacts | Build/verify the chosen clean candidate and record its actual result separately; private fixtures do not satisfy this gate. |

The complete stable-delivery acceptance contract remains in `MAC-UPDATES.md`.
Do not turn this table into an "all passed" declaration merely by labeling the
release beta. State unresolved cases explicitly when deciding the beta audience.

## Dependency refresh

A fresh production audit found newly reported `cross-spawn` and `tar` advisories
beyond the previously documented inherited `bsock` advisory. The narrow overrides
are updated to password-prompt's `cross-spawn` 6.0.10 and Shakedex's `tar` 8.1.3
(Node >=22, compatible with the Node 22 build and Electron 43 runtime).
The production audit then returns to five critical entries inherited from
`bsock`, with zero high/moderate/low entries. This is not a zero-advisory build.
Retain the documented WebSocket version guard and its regression checks in
`dependency-audit-2026-10-04.md`.

References: [Windows command-spawn advisory](https://github.com/advisories/GHSA-ghv9-86vm-4v8m),
[tar containment advisory](https://github.com/advisories/GHSA-mhqm-9wj8-w7r4).
Shakedex backup creation/listing must pass using synthetic data after the update;
no production wallet or proof archive is opened by that test.

## Packaged smoke teardown correction

The first 2.3.24 packaging attempt passed signing/notarization but caught a test
teardown race: after recreating the window, the test closed the database while
the renderer was still starting its backend. HTML load is now followed by an
explicit successful Node.start/Wallet.isReady barrier for each renderer. The
test closes the window, fences/drains admitted IPC, then closes databases.
These hooks run only in packaged smoke mode. Production updater, wallet and
shutdown behavior are unchanged. Failed startup, missing readiness, drain
timeouts and structured backend errors still fail the test; no timeout was
extended and no backend error was suppressed.
