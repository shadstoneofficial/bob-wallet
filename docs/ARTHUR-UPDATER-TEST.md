# Arthur: isolated MacBook updater test — December 6, 2026

Product source: Bob PR #34, `6d4294575fc84d9820bc1d46fac05a7d5e56cc4e`.
These are private acceptance fixtures, not public Bob releases. Source 2.3.22 → target 2.3.23; both identify as `com.learnhns.BobArthurUpdater20261206`, named **Bob LearnHNS Arthur Test.app**. Use Apple Silicon hardware. Record `uname -m` and macOS version. If this MacBook is Intel, stop and request x64 builds rather than claiming native arm64 acceptance.

## Boundaries

Use only this app, the supplied launcher and a newly generated disposable regtest profile. Do not open, import, copy or migrate real Bob wallets, seeds, balances or Shakedex lock keys. Do not change normal Bob's installation, profile or protocol associations. No live transaction or DNS testing. The app refuses ordinary unactivated launches; launch it with the kit, including after native update. An environment-less relaunch exiting is intentional.

## Prepare

1. Obtain both source/target artifacts from the specified GitHub Actions run (GitHub authentication required). Extract each into separate folders; keep manifests and ZIPs together. Run `shasum -a 256 -c SHA256SUMS.txt` in each folder.
2. Validate both DMGs with `hdiutil verify`, `codesign --verify --verbose=2`, `xcrun stapler validate`, and `spctl --assess --type open --context context:primary-signature --verbose`. Mount read-only and verify contained app signatures, stapling, Gatekeeper, bundle identity, version and arm64 launcher. Inspect `Contents/Resources/app.asar` provenance against the supplied commit records. Never bypass Gatekeeper.
3. Copy only the **source 2.3.22** fixture app to `/Applications/Bob LearnHNS Arthur Test.app`. If that exact path already exists, stop and identify it first; do not overwrite an unknown app. Keep your normal Bob untouched. Unmount the DMG before testing.
4. Extract the source's `Arthur-test-kit.zip`. Node.js 22 is sufficient; the kit uses Node built-ins and needs no npm install. Keep the kit's folder structure intact.
5. Choose a NEW absolute directory for the disposable profile, for example `$HOME/Downloads/bob-arthur-updater-20261206-profile`. The launcher refuses a nonempty directory for initialization. Do not put logs in this profile root; the launcher validates its allowed entries.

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
