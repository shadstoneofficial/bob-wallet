# Shakedex market renewal

Bob can refresh the selected market's expiry for one local listing, review an
extension, sign it with the encrypted local lock key, and download the market's
updated proof. This extends market visibility only. It does not renew a Handshake
registration or revoke previously distributed purchase signatures.

## Seller flow

The listing row shows **Market visibility expiry**, its last check time, and the
separate local proof metadata. Opening the page reconciles existing listings;
recent observations are cached for one minute. Refresh is always available.
Unknown, failed and stale lookups retain a clearly labeled last-known date.
Expired visibility is distinct from a spent lock or expired registration.
An open row ages its observation after five minutes and updates expiry/retry
deadlines locally; these clock updates never issue requests or renew a listing.

**Renew on market** fetches the current proof, validates its name, network,
outpoint and public key against the local listing, checks the confirmed unspent
owner coin and registration, and verifies the purchase signature. The review
shows the market price and both expiry dates. A new authorization requires the
wallet password. Bob validates the scope again after unlocking and signs only
inside the backend. Watch-only wallets cannot authorize renewal.

The target is 365 days from the local clock minus one hour, within the server's
365-day limit. A listing with no expiry or no room for extension is not eligible.
Warnings appear within 30 days; renewal remains an explicit single-listing action.

**Download market proof** fetches a fresh market copy into a separate
`<name>-market-proof.json` file. The original Download action and private proofs
remain local exports. Renewal never rewrites `listing.auction` or private proofs.
Uploads report ignored expiry extensions instead of implying renewal success.
Submission markers are scoped to the market host and network; legacy markers do
not establish current market visibility.

## Authorization and recovery

- The v1 message binds network, name, lock outpoint, previous expiry and requested
  expiry. It is SHA-256 hashed and signed with compact, low-S secp256k1 ECDSA.
  The shared public-key-1 interoperability fixture is test-only.
- Records are keyed by wallet, network, market host, name, outpoint and public
  key. Transient wallet/backend/market generations invalidate stale reviews,
  including a switch away and back. A review expires after five minutes.
- Signing uses Bob's wallet mutation coordinator and refuses recovery in
  progress. It decrypts the backend's stored key, verifies its public key,
  clears the temporary key buffer and relocks the captured wallet. The IPC
  method suppresses argument/response logging. Existing updater admission gates
  cover the operation.
- The exact signed request is saved before POST. A timeout or ambiguous failure
  preserves it across restart. Refresh can confirm an already-applied request;
  otherwise an explicit retry resends the same authorization without unlocking
  or signing again. There are no automatic renewal writes.
- Conflicting expiry/price requires another review. Terminal/rejected requests
  are discarded; ambiguous service/storage failures retain recovery state.
  HTTP 429 preserves the request and enforces Retry-After (one hour fallback).
  HTTP errors retain their status and retry metadata even for HTML/empty bodies
  from a rate limiter or proxy.
- The transport uses the captured HTTPS origin, rejects redirects, caps response
  size, times out after 20 seconds and limits concurrent requests to four.
- A success acknowledgment is saved under the original scope even if the user
  switches wallets during transport. Success in the UI additionally requires
  reading the updated downloadable proof.

Full-node mode checks Bob's selected node. SPV mode checks the selected market's
node and independently verifies the purchase signature against its returned
coin. That retains the existing market-assisted SPV trust boundary. Unknown
sync/network/ownership data fails closed. The server repeats current-chain
validation when applying renewal.

Market proof lookup currently serves active-status rows, including rows whose
board deadline has elapsed. A row hidden by a terminal market status or missing
proof is reported as unavailable/not listed; Bob does not guess an expiry or
bypass server reconciliation to revive it.

## Verification

Run the ordinary product, service and harness suites with `npm test`. Focused
backend and mounted freshness/retry UI tests are also available through
`npm run test:market-renewal`. Other UI tests are included in `unit.js`.
Maintained English, Chinese, Russian and Thai strings
include matching placeholders and protocol wording.

The opt-in integration runs real in-memory HSD regtest transactions against the
Market's actual Flask routes through a stdio test client. It uses disposable
SQLite and fake local pin storage; it never starts a public server or accesses
real wallets, listings, keys or Pinata credentials. To reproduce, prepare a clean
Market checkout and a Python 3.12 virtualenv containing its requirements:

```sh
BOB_MARKET_SOURCE=/absolute/path/to/clean/learnhns-market \
BOB_MARKET_PYTHON=/absolute/path/to/test-venv/bin/python \
npm run test:market-regtest
```

December 10, 2026 source checked:
`shadstone/learnhns-market@3fa581476dc7a9c17517ad7e0d52c7d310c0533c`.
The integration verifies a real Shakedex purchase proof, board-expired renewal,
lost-response recovery, idempotent replay with one pin, unchanged sale terms,
downloaded expiry, ignored unsigned extension, sold/cancelled/archived rejection,
a real purchase spending the lock, reorg restoration, and actual registration
expiry rejection. External Pinata durability and installed desktop end-to-end
acceptance are not claimed by this fixture.

Inert UI previews are available through `npm run preview-locale`, screen
`market-renewal`, phases `confirmed`, `review`, `pending` and `unavailable`.
They block wallet/file/network operations. Scoped visual inspection covered the
English review at 1280px, Russian dark and Thai light reviews at 800px, and the
Chinese dark unavailable state at 800px. This is component layout verification,
not a signed desktop installation test.

## Isolated packaged desktop test

`npm run test:market-desktop -- /absolute/path/to/Bob\ LearnHNS.app` runs three
fixed macOS acceptance scenarios. Set `BOB_MARKET_SOURCE` and `BOB_MARKET_PYTHON`
as for regtest. Use a local app built from a clean commit; this test does not
publish, sign, notarize or install a release.

The runner creates fresh disposable encrypted wallets and a generated in-memory
HSD name/lock. A token-protected HTTPS listener binds only to `127.0.0.1` with a
per-fixture certificate; its data comes from the real Market Flask routes over
stdio and disposable SQLite/fake pin storage. The app uses its production
`MarketListing`, password modal, IPC, backend adapter, encrypted lock signing,
exchange DB and JSON download helper. The only signing exception to acceptance
policy is for that fixed regtest lock and market; general signing, transaction
broadcasts, public market writes and renderer network requests remain blocked.

The normal case reviews/cancels without signing, explicitly unlocks and renews,
and downloads the proof. Two recovery cases quit and launch another app process
using the same profile: an unapplied request must replay identical bytes without
another key decryption; an applied request with a lost response must reconcile
without another POST. All cases require one pin, unchanged local/private proofs,
unchanged downloaded sale terms, the confirmed downloaded expiry, and clean
backend shutdown. Evidence, screenshots, logs, source hashes and the app ASAR
hash are saved under the printed disposable evidence directory. Do not share its
manifest/seed files: they contain generated test credentials.

This verifies a local packaged desktop flow using the existing market-assisted
SPV path. It does not certify external Pinata storage, mainnet interactions,
full-node desktop mode, distribution signing/notarization or every wallet-switch
and locale scenario. Those claims require their own acceptance evidence.

## Review base

This feature is stacked on updater PR #34 at
`ca2658e59c32ca80b5e4845d932484e9db142d65`. Its draft PR should initially target
`codex/wallet-safe-updates`, then be retargeted after that work merges. The test
workflow includes that base so the stacked PR receives Windows and Ubuntu CI.
No release version bump, release asset change or server deployment is included.
