# Pending listing publication after TRANSFER confirmation

Creating a listing broadcasts its TRANSFER once. Bob saves the encrypted lock,
listing parameters and a publication job in one exchange-database batch. A
background worker then publishes the existing public transfer reference after
confirmation. It never creates or broadcasts another transaction, unlocks a
wallet, signs a request, or uploads a sale proof.

## User behavior

- The listing row distinguishes waiting for confirmation, retry scheduled,
  accepted, rejected and automatic attempts exhausted. Accepted means the
  **pending notice** was accepted, not that a buyable sale proof exists.
- Processing resumes after restart while the original wallet, network and
  market are selected. Closing Bob or selecting another scope pauses the job.
- Older failed announcements lack durable market/network identity. They are
  never automatically assigned to the current market. **Retry pending notice**
  explicitly queues that existing transfer on the selected market, with no new
  wallet transaction. Rejected/exhausted jobs can also be explicitly retried.
- After finalization, cancellation, proof creation/publication or verified loss
  of eligibility, the pending announcement stops. Final sale-proof upload remains
  the existing separate user action.

## Retry and recovery rules

Jobs are scoped to wallet ID, network, market host, name and TRANSFER hash, under
`exchange/pending-publication/v1/`. Listing objects are not overwritten with
network responses. Generation checks reject wallet A → B → A, backend restart,
market changes and recovery conflicts. Finalization and cancellation share
admission with publication; the worker yields admission between listings.

Each job has a seven-day automatic lifetime and at most six POST attempts.
Confirmation waiting does not consume an attempt. Retry delays are 1 minute,
5 minutes, 15 minutes, 1 hour and 4 hours; a shared persisted host budget spaces
POSTs at least 185 seconds apart, including across wallets/networks and restart.
HTTP `Retry-After` seconds and dates can extend these delays. Confirmation-read
rate limits also pause work. Ordinary 4xx rejection stops automatic POSTs;
408/409/425/429, network errors, malformed acknowledgements and 5xx use the bounded
retry path. A 409 is rechecked against chain state before another attempt.

The attempt, exact public payload and host budget are committed before sending.
A crash may consume an attempt; it cannot reset the retry count. Lost successful
responses replay the same transfer reference using the Market's existing
same-transfer idempotency. A response must match name, network, hash and output
index before Bob reports success. Replayed terminal server records stay terminal.
Manual retry never clears the shared host cooldown or bypasses an active retry.

Confirmation requires a stable synced chain snapshot on the chosen network,
current name ownership, a confirmed unspent TRANSFER covenant for that name,
the stored lock's script target, and a valid registration. Full-node mode uses
the local node; SPV mode uses the selected Market's chain endpoints. This retains
the existing market-assisted trust boundary. The server independently validates
ownership; no server check or contract was weakened.

Before confirmation or after a reorganization, an old owner alone does not prove
the listing ended. Bob waits unless it can verify that the original TRANSFER is
still confirmed and has been superseded. Unknown chain state waits within the
seven-day lifetime. Successful finalization makes the original transfer ineligible.

The worker polls at one-minute intervals and checks at most five jobs per pass.
Complete confirmation checks are bounded to 15 seconds; HTTP requests have a
20-second timeout, a 1-MiB response limit and no redirects. Shutdown stops the
timer, aborts active HTTP requests and drains work before closing the database.
Ordinary packaged acceptance/smoke modes disable this autonomous worker.

## Validation

`npm run test:pending-publication` covers the worker, full-node/SPV adapter,
actual Shakedex transfer entry point with isolated dependencies, and mounted UI.
It runs as part of `npm test` and the existing Windows/Ubuntu PR workflow.

The optional real-chain test creates a disposable regtest chain and exchange DB,
uses actual Market Flask routes over standard I/O, and opens no sockets. It
checks unconfirmed rejection, confirmation, a real reorganization, lost-response
replay after closing/reopening the DB, one Market row, preserved listing data,
and finalization. No real profile, funds, external pinning or deployment is used.

Prepare isolated Bob dependencies with Node 22 (`npm ci --ignore-scripts
--no-audit --no-fund`, then `npm rebuild bdb --ignore-scripts=false`). Prepare a
separate Market checkout with its own `npm ci --ignore-scripts --no-audit
--no-fund`, plus its Python requirements in a Python 3.12 virtualenv. Then run:

```sh
NODE_BACKEND=js BOB_MARKET_SOURCE=/path/to/isolated/market-source \
  BOB_MARKET_PYTHON=/path/to/market-venv/bin/python \
  npm run test:pending-publication-regtest
```

The reviewed Market contract is `shadstone/learnhns-market` at
`3fa581476dc7a9c17517ad7e0d52c7d310c0533c`, `/api/v2/pending-listings`.
This feature does not change app versions, release workflows or server code.
