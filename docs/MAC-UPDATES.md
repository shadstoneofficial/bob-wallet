# In-app updates

This feature requires one manual installation of the first updater-enabled Bob
release. It cannot add an updater to already installed apps without the updater (including v2.3.21).

## User flow

Settings → General → App updates, or the app menu's Check for updates command,
checks the latest stable release of `shadstoneofficial/bob-wallet`. Checks contact
GitHub without wallet identifiers, keys or credentials. Automatic stable-release discovery is enabled by default, can be disabled in the
update panel, and sends no wallet data. A backend timer checks after 30 seconds
and then every six hours while Bob runs. Checks never download or install.
Development and test profiles never schedule checks. There is no automatic
download, automatic install on ordinary quit after download, or downgrade.
The sidebar notice opens the update panel; a downloaded update shows Restart
and install. Release notes render as bounded plain text.

Supported Macs installed in Applications can download an architecture-specific
ZIP. Downloading only caches the payload; it does not invoke native staging.
Restart and install first acquires a backend admission fence and refuses active
RPCs, wallet mutations, imports/rescans, registration work and in-memory uncertain
basket attempts. It then closes Shakedex, the node/wallet and application database.
Only successful shutdown permits macOS native verification/staging and restart.
Windows/Linux and releases without update metadata offer official manual downloads.

macOS may request authorization while preparing the installation. Check for its
system prompt and approve it yourself if you intend to install this update. Bob
does not collect the administrator password. In the December 6 MacBook retest,
native preparation took about 95 seconds including this authorization wait.

Errors are visible. Check failures can retry. Download failures require reopening
Bob before another attempt, avoiding overlapping native updater instances. A
partially failed shutdown keeps wallet RPCs blocked; Finish closing Bob retries
orderly shutdown, without retrying a transaction or starting another download.
Pending receipts, profiles, keys and Shakedex backups are never cleared by updater code.

Once the user explicitly requests installation and native staging begins, Squirrel
does not expose a reliable cancellation API. If native staging times out, it may
still finish preparing that authorized update. Bob does not issue a late restart,
but a subsequent quit can apply a natively staged update. The wallet has already
closed before this boundary; do not describe a staging timeout as proof that the
old app will remain installed. Reopen Bob and check its displayed version.

GitHub release/version/asset URLs, file name, architecture, size and SHA-512 metadata
are checked before download. After SHA-512 verification, Bob reads the ZIP’s
embedded application version, bundle identity and executable architecture. A
mismatch fails the download before wallet shutdown or native staging. SHA-512
verifies transport integrity, not authorship.
macOS's native Squirrel verifier must accept the signed application before install.
Signed upgrade tests below are still required; source mocks cannot prove publisher
continuity, Gatekeeper acceptance, native staging or post-install profile recovery.

## Builder contract (no automatic publication)

The existing notarization script now creates each update ZIP from the same stapled
app used for the DMG, after signing/notarization. It does not invoke a second app
build or notarization. Expected additional assets:

- `Bob.LearnHNS-VERSION-arm64.zip` and `latest-arm64-mac.yml`
- `Bob.LearnHNS-VERSION-x64.zip` and `latest-x64-mac.yml`

Both manifests describe one exact ZIP with byte size and SHA-512. The workflow
collects these with checksums. ZIP contents must include the expected `.app`,
embedded commit/version, signature and stapled ticket. Do not publish manifests
for an unverified payload. Prepare all assets on a draft release, validate the
complete asset set, then publish the stable release. Never overwrite a published
version's update payload. Beta releases are not offered by this stable-only flow.

## Required independent review and packaged acceptance

No installer build, signing, merge or release is authorized by this source change.
Before enabling delivery to users, test an actual signed old → new update on
isolated disposable Mac profiles on native arm64 and Intel (also test x64 under
Rosetta). The test harness intentionally disables the live updater. A separately
reviewed isolated upgrade fixture is needed; do not repurpose a production profile.

Verify these cases with exact old/new SHAs and checksums:

1. Delayed automatic discovery, persisted opt-out, manual check, visible sidebar
   notice, release notes, download progress, Later,
   normal quit after download without installation, then explicit install.
2. Valid signed/stapled upgrade preserves balances, wallet selection, receipts,
   ambiguous retry locks and Shakedex proof backups; new version reopens cleanly.
3. Foreign publisher, wrong architecture/version, changed ZIP hash, missing
   metadata, partial/offline download, low disk space and read-only/DMG launch fail
   without changing the installed app or wallet data.
4. Install is rejected during signing, broadcast, queued mutations, restore,
   rescan and registration work. New RPCs cannot enter after shutdown admission.
5. Shutdown failures never start native staging. Native staging failures/timeouts
   retain blocked wallet operations and clearly report the uncertain staging
   outcome. Late events cannot trigger an app-initiated restart; exercise the
   native subsequent-quit behavior described above.
6. EN/Chinese/Russian/Thai, narrow/wide light/dark; Windows/Linux manual fallback.

Native verification and installer replacement are NOT TESTED by Node tests or
static UI fixtures. A source-test pass is not public-release approval.

## Native handoff diagnostics (December 6, 2026)

The native observer is registered before download/staging and remains active through `quitAndInstall()`. The controller waits for the app's `will-quit` event, catches asynchronous native install errors, and abandons timed-out attempts without retriggering native checks. `before-quit-for-update` proves invocation only. Native staging remains bounded at 120 seconds; a separately bounded 30-second handoff reports failure if the app does not quit. Neither event proves replacement.

`<userData>/update-diagnostics/events.jsonl` records wallet shutdown start/completion, native check/available/completion/error, install invocation, quit events, failure phase, and next-launch comparison of actual running version against the requested target. Native state snapshots contain version/identity-match booleans, app/parent writability and the helper's launchd status. They do not alter permissions or launchd, log wallet data, or infer completion from ShipItState.plist. Raw native error messages/URLs/headers are excluded from these diagnostic records.

Arthur's original signed pair stalled before native completion on his MacBook; both fresh and cached-download attempts with that unchanged pair succeeded on Janice's Mac running the same macOS 27.2.1 build. Objective-C attribute warnings occurred on successful attempts too. These observations do not establish the MacBook-specific cause. The revised pair fixes confirmed error-observation/handoff gaps and supplies the missing diagnostic evidence; acceptance still requires installed target version **and target commit**, followed by reopening both disposable wallets. Do not clear ShipIt caches or bypass native signature checks to make a retest pass.

The revised pair subsequently passed Arthur's core acceptance on macOS 27.2.1
(26B131), with user approval of a macOS authorization popup. Independent inspection
confirmed installed 2.3.23 at `c1b24e7cfb31749ab15a7869a9e2f4e6db4e574e`, an ASAR
hash matching the signed target, and valid signature/stapling/Gatekeeper. Both
original disposable wallets retained addresses, zero balances and unlock/relock;
Thai/dark preferences survived. The observed 94.741-second native stage was within
the unchanged deadline. This does not prove unattended installation, populated
transaction/proof preservation, or the full four-language target layout matrix.

For beta preparation and the evidence boundaries, see
[MAC-UPDATES-BETA-CHECKLIST.md](./MAC-UPDATES-BETA-CHECKLIST.md).
