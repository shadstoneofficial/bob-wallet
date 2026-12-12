# Private native upgrade test — December 13, 2026

This branch is a test fixture. Never merge it into production or publish its binaries as normal Bob.

The source is based on public v2.3.26 (`80a1b3375f4593ce1a993a3c942b9bbc360e5de4`). The target is based on PR #41 (`b61bba3b96d1baa96297646a64eb7cdd82a8bbbc`), version 2.3.27. The fixture commits recorded in each embedded build provenance differ from those base commits. Use the exact built fixture commits when checking installed replacement.

## Isolation

Both apps are named **Bob LearnHNS Upgrade Test**, bundle ID `com.learnhns.BobUpgradeTest20261213`, cache `bob-upgrade-test-20261213`. They reject startup without an activated disposable multiwallet acceptance manifest. They register no production URL schemes and use only the generated regtest wallet profile. The fixed update feed binds to `127.0.0.1:18767`; it serves only the target ZIP and its architecture manifest. Normal Bob and the earlier Arthur Test app have different identities and must remain untouched.

Use only the supplied launcher. Never launch this app from Finder or import real wallet data. Do not initialize, delete or regenerate an existing acceptance profile. Arthur must use `--reuse` with his same December 6 disposable profile and verify both original addresses before and after testing. A new local test can use `--initialize --scenario multiwallet` only at a new empty disposable path.

## Prerequisites

Verify artifact SHA256SUMS, both app signatures, notarization/stapling, Gatekeeper, exact versions, arm64 architecture and clean embedded provenance. Verify the target ZIP contains the same signed app as its DMG. Stage only the new fixture app at `/Applications/Bob LearnHNS Upgrade Test.app`; refuse any unrecognized existing app at that path. Do not replace `/Applications/Bob LearnHNS.app` or the older Arthur Test app.

Record installed source with `node scripts/arthur-installed-app.cjs '/Applications/Bob LearnHNS Upgrade Test.app'`. Independently capture both wallet IDs, addresses, zero balances, unlock/relock and Thai/dark preferences. Keep manifests, activation tokens, passphrases and wallet databases private.

## Run

Run `node scripts/updater-fixture-feed.cjs /absolute/path/to/target-artifacts 2.3.27` in a separate terminal. Use the extracted portable kit as the working directory for all commands below.

First test download followed by ordinary quit using the launcher with no upgrade flags:

```sh
node scripts/launch-packaged-acceptance-macos.js '/Applications/Bob LearnHNS Upgrade Test.app' --profile-root /absolute/path/to/disposable-profile --reuse --accept-disposable-profile
```

Download the update, quit normally, and independently confirm the installed app remains 2.3.26 with the original source fixture commit.

Then relaunch with the same profile and the exact target fixture commit from verified provenance:

```sh
node scripts/launch-packaged-acceptance-macos.js '/Applications/Bob LearnHNS Upgrade Test.app' --profile-root /absolute/path/to/disposable-profile --reuse --accept-disposable-profile --allow-upgrade-exit --expect-installed-version 2.3.27 --expect-installed-commit EXACT_TARGET_FIXTURE_COMMIT
```

Click Restart and install. The launcher requires ordered current-process diagnostics for wallet shutdown, native staging completion, native install invocation and app quit, then independently reads the installed ASAR and Info.plist to verify the exact target version/commit. Exit code zero alone is insufficient. Timeouts are unchanged. If macOS requests approval, the user must approve through the OS dialog; do not bypass signature or permissions protections.

After replacement, run the installed checker separately. Relaunch the same profile with ordinary `--reuse` and no upgrade flags. Confirm both wallet identities/addresses, zero balances, unlock/relock and Thai/dark preferences, then quit and require a clean shutdown report. Record navigation menu behavior after unlock. Stop the fixture and loopback feed afterward.

## Evidence and limits

Preserve diagnostic JSONL, launcher results, installed checker output, sanitized wallet comparisons and screenshots. The diagnostic collector is restricted to this fixture bundle identity. Inspect and sanitize its output before sharing. An install pass requires actual replacement plus wallet preservation after relaunch, not merely download, staging, launch exit or updater logs.

This validates the current native updater against an isolated loopback feed. It does **not** claim a public-feed upgrade: the production updater currently selects stable releases only, and 2.3.26 is a prerelease. No beta policy change or public publication is included.
