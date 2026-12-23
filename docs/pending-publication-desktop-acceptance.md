# Pending-publication desktop acceptance

Run `NODE_BACKEND=js BOB_MARKET_SOURCE=<pinned-market-source> BOB_MARKET_PYTHON=<python3.12-venv>/bin/python npm run test:pending-desktop -- <signed-app-path>` on macOS. Node 22 and openssl are required. Install Bob source dependencies with `npm ci --ignore-scripts` and `npm rebuild bdb --ignore-scripts=false`; separately run `npm ci --ignore-scripts` in the Market source and install its Python requirements. Use Market commit `3fa581476dc7a9c17517ad7e0d52c7d310c0533c`.

The runner creates a new disposable profile and a real in-memory HSD chain. A single synthetic TRANSFER is constructed/signed in that external chain fixture. The first app launch saves its generated listing and job through the production publisher's atomic persistence method; transaction construction itself is not a production Sell UI test.

The real Shakedex service owns the installed publisher, its unchanged timer and shutdown. Actual Shakedex IPC and the production PendingPublication status component are used. The wrapper does not call sweep, manual retry, change Date.now or shorten delays. It makes three app launches: unconfirmed waiting; confirmed TRANSFER with a lost successful Market response; automatic identical replay after restart and the persisted 185-second host cooldown. One additional minute verifies no repeated POST after acceptance. Allow about 6–8 minutes.

The fixture uses loopback HTTPS with a generated trusted CA, bearer token and exact route/name/transaction allowlist. Public requests are refused. Only the pending-publication scenario may install the runtime; ordinary acceptance and smoke modes still disable the autonomous worker. Renderer IPC cannot invoke runtime installation or reset the protected counters. The normal profile, general transaction IPC and updater stay unavailable. No production host, wallet or funds are required.

Evidence includes exact signed app provenance/hash, three state screenshots, durable listing preservation, zero prohibited wallet authorizations, one generated transfer, two identical POSTs, one Market row, no proof pinning, actual cooldown timestamps and clean shutdown reports. The app ASAR must remain unchanged. Private generated profiles/keys/logs stay local; share only reviewed reports/screenshots.

This closes isolated Electron scheduler/database/IPC/status-component coverage. It does not certify mainnet/live Market, external storage, full Sell transaction construction, the complete Exchange table layout, or live updater installation. No release or deployment is part of running this test.
