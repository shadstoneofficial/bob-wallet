# Arthur: revised native-handoff retest — December 6, 2026

Product source: Bob PR #34 with the revised native observer, awaited handoff and persistent diagnostics. Use the exact source/target commits in the new build handoff and each artifact kit’s `build-provenance.json`; the first run’s artifact hashes are obsolete for this retest.
These are private acceptance fixtures, not public Bob releases. Source 2.3.22 → target 2.3.23; both identify as `com.learnhns.BobArthurUpdater20261206`, named **Bob LearnHNS Arthur Test.app**. Use Apple Silicon hardware. Record `uname -m` and macOS version. If this MacBook is Intel, stop and request x64 builds rather than claiming native arm64 acceptance.

## Boundaries

Use only this app, the supplied launcher and a newly generated disposable regtest profile. Do not open, import, copy or migrate real Bob wallets, seeds, balances or Shakedex lock keys. Do not change normal Bob's installation, profile or protocol associations. No live transaction or DNS testing. The app refuses ordinary unactivated launches; launch it with the kit, including after native update. An environment-less relaunch exiting is intentional.

## Prepare

1. Obtain both source/target artifacts from the specified GitHub Actions run (GitHub authentication required). Extract each into separate folders; keep manifests and ZIPs together. Run `shasum -a 256 -c SHA256SUMS.txt` in each folder.
2. Validate both DMGs with `hdiutil verify`, `codesign --verify --verbose=2`, `xcrun stapler validate`, and `spctl --assess --type open --context context:primary-signature --verbose`. Mount read-only and verify contained app signatures, stapling, Gatekeeper, bundle identity, version and arm64 launcher. Inspect `Contents/Resources/app.asar` provenance against the supplied commit records. Never bypass Gatekeeper.
3. Copy only the **source 2.3.22** fixture app to `/Applications/Bob LearnHNS Arthur Test.app`. For the retained fixture from the first test, first quit it and record its identity/version/commit with the new `scripts/arthur-installed-app.cjs` tool. Preserve a copy outside `/Applications` as evidence, then replace only this identified fixture with the revised source. Stop for an unknown bundle. Preserve the previous disposable profile and all native caches/logs; do not clear ShipIt state to manufacture a pass. Keep your normal Bob untouched. Unmount the DMG before testing.
4. Extract the source's `Arthur-test-kit.zip`. Node.js 22 is sufficient; the kit uses Node built-ins and needs no npm install. Keep the kit's folder structure intact.
5. For a fresh run, choose a NEW absolute directory for the disposable profile, for example `$HOME/Downloads/bob-arthur-updater-20261206-profile`. The launcher refuses a nonempty directory for initialization. Do not put logs in this profile root; the launcher validates its allowed entries.

For this retest, prefer reusing the retained disposable profile from Arthur’s failed run with `--reuse`. Do not initialize over it. Record both wallet addresses/balances/unlock behavior and Thai/dark preferences before attempting the revised installation.

## Diagnostics and proof of replacement

Keep terminal output outside the disposable profile root. The app writes privacy-bounded JSONL diagnostics inside `<profile>/user-data/update-diagnostics/` (use the manifest’s `userData` path locally if the directory differs; never send the manifest). Events distinguish:

- `wallet-shutdown-start` / `wallet-shutdown-complete`;
- `native-stage-start`, `native-checking-for-update`, `native-update-available`, `native-update-downloaded`, `native-stage-complete`, `native-error`;
- `native-install-invoked`, `native-before-quit-for-update`, `app-before-quit`, `app-will-quit`;
- `install-failed` with the failed phase, and `replacement-observed-on-launch` with the actual version/commit. `versionMatched` alone does not verify the candidate commit.

The 120-second staging deadline is unchanged. No stage completion is synthesized from a served ZIP, ShipItState.plist or launcher exit. A separate 30-second install-handoff deadline catches a native quit that never reaches the app’s quit lifecycle.

Before install, while a stage is stuck (after about 20 seconds, before recovery Close), and after the attempt, run the read-only collector from the kit:

```sh
node scripts/collect-arthur-native-diagnostics.cjs > /ABSOLUTE/EVIDENCE/native-diagnostics.json
```

Use separate filenames for before/during/after. It reads only the identified fixture’s installed provenance, permissions, ShipIt state/logs, helper status and a one-second native stack sample. It does not read wallet databases/manifests or change launchd, permissions, background-activity settings or caches. Record any macOS authorization prompt and its disposition without capturing credentials.

For the launch on which you will click Restart and install, add these flags to the existing `--reuse --allow-upgrade-exit` command, replacing the commit with the **new target kit’s** `build-provenance.json` commit:

```sh
--expect-installed-version 2.3.23 --expect-installed-commit TARGET_COMMIT_FROM_NEW_KIT
```

After exit the launcher checks the actual installed plist and ASAR provenance for up to 30 seconds. It fails if the target version and commit are not both observed. Independently run `node scripts/arthur-installed-app.cjs "/Applications/Bob LearnHNS Arthur Test.app"` and recheck signatures/Gatekeeper. This filesystem observation does not prove wallet preservation: relaunch with `--reuse`, open both wallets and compare pre/post identities, addresses, balances, unlock/relock and locale/theme.

The original pair succeeded twice on Janice’s machine with the same macOS version (fresh and cached download), including the same Objective-C warnings. The MacBook-specific cause is not established. Treat this as a diagnostic retest of confirmed observer/handoff fixes, not a claim that the MacBook failure is already resolved.

## Start the private update feed

In terminal A, from the extracted `arthur-kit` directory, run:

```sh
node scripts/updater-fixture-feed.cjs /ABSOLUTE/PATH/TO/TARGET-ARTIFACT 2.3.23
```

It binds only `127.0.0.1:18766`. The target folder must contain `Bob.LearnHNS-2.3.23-arm64.zip` and `latest-arm64-mac.yml`. Do not upload this feed to a server, change public release settings or use public production feeds to fake a result.

## Launch the source

In terminal B, from `arthur-kit`, run (replace the profile path with your chosen absolute path):

```sh
node scripts/launch-packaged-acceptance-macos.js "/Applications/Bob LearnHNS Arthur Test.app" --profile-root /ABSOLUTE/NEW/PROFILE --initialize --scenario multiwallet --accept-disposable-profile --allow-upgrade-exit
```

The manifest inside the disposable profile contains the generated fixture passphrase. Use it locally for `acceptance-primary` and `acceptance-secondary`; do not send it back or publish the manifest. It is not a real recovery phrase. Subsequent launches use the identical command with `--reuse` instead of `--initialize --scenario multiwallet`.

## Test and record

- Without clicking Check for updates, wait at least 30 seconds after backend startup. After logging in, expect a visible **Update available (2.3.23)** sidebar control within the additional local UI polling interval (about five seconds). Click it: it must open Bob's internal update panel, not a public webpage.
- Confirm installed 2.3.22/latest 2.3.23, automatic-check setting, release notes and Download action. Network traffic should stay on the private loopback feed. This checks discovery against a controlled feed, not public GitHub availability.
- Disable automatic checks, quit cleanly and relaunch with `--reuse`. Confirm the setting persists and no automatic request occurs after 40 seconds. Manual Check should still work. Re-enable the setting and confirm automatic discovery resumes. Record feed requests if inspecting with a local diagnostic; do not infer absence of a request merely from a hidden notice.
- Download the update. Quit normally without requesting installation. Independently read the installed app's version: it must remain **2.3.22**. Relaunch with the same disposable profile.
- Check/download again if needed. Select **Restart and install**. Independently verify installed app **2.3.23**, expected bundle ID, valid signature and Gatekeeper. Launcher exit code alone is never proof of successful installation.
- Relaunch the installed target with `--reuse`. Verify both generated wallets retain their identities, addresses, balances, unlock/relock behavior and chosen locale/theme. Compare pre/post evidence, and inspect structured backend-error/status reports. Do not claim preservation of transaction receipts or Shakedex proofs unless the fixture actually populated and verified those records.
- With the feed stopped, manual Check must show a retryable error. Restore the feed and retry. Exercise EN/Chinese/Russian/Thai in narrow/wide, light/dark layouts. Keep normal Bob closed or distinguish its window unambiguously.
- Native staging timeout caveat: after explicit installation and completed wallet shutdown, a timed-out native stage may still apply the authorized update at the next quit. Inspect installed version; do not claim timeout guarantees rollback.

## Return report

Return machine architecture/macOS version, artifact hashes and fixture source commits; a table of expected/actual outcomes with PASS/FAIL/NOT TESTED; installed versions before download, after ordinary quit and after explicit installation; sanitized screenshots and structured errors. Confirm no production wallet/profile access and no live transaction. Distinguish automatic discovery, download and successful native replacement. Flag missing fixtures instead of bypassing their safeguards.

Stop the feed and quit the fixture when finished. Preserve the disposable profile and logs for diagnosis. Do not remove or change normal Bob. These fixtures must not be distributed as user installers or used as a production upgrade path.
