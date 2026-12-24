# Wallet recovery health check

Open **Overview → System health → Wallet recovery health check**. Choose **Preview support report** to inspect the text, or **Copy safe diagnostic report** to copy it in one click. Paste the text into a private support conversation. If copying fails, select the text in the preview and copy it manually.

Keep the original installation and backups intact. Never send recovery words, passwords, wallet files, account keys or logs. A support agent does not need access to the machine. Compare one wallet at a time. If reporting on several wallets, label them A, B and C outside the report.

## Reading the report

The report is a snapshot of the open app. Copying uses local display state only. It does not query a helper, read wallet files, start a rescan, submit a transaction or send a message. The English report uses fixed labels, app version, operating system family, network and mode, block heights and status categories. It omits exact balances, names, counts, addresses, transactions, identifiers, keys, URLs, logs and free-form errors. Heights and activity indicators can still reveal usage information.

| Signal | What support can infer |
| --- | --- |
| Chain and wallet heights | The reported progress at the time of copying. Equal heights cannot establish coverage of earlier history. |
| Rescan target | Height to reach during replay. This is never the start of the scan. |
| Import range requested this session | Full requests block zero. Limited requests a later block. Unknown is expected for existing wallets and after restart. This describes the original request, even after a subsequent rescan. |
| Storage blocked | Resolve storage warnings before retrying recovery. |
| Balance snapshot and transaction cache | Indicates what the app has loaded. An empty cache cannot prove the wallet has no transactions. |
| Name lookup | No records means the wallet returned an empty list. Auction filter only means none passed the auction timing check. No owned coins means the wallet did not find matching ownership coins among eligible records. Owned found means at least one passed. Read failed and ownership check failed distinguish the two lookup stages. |

If older activity is missing, first check the selected wallet, network and exact app version. Wait for any active recovery to finish. For lookup errors use **Domain Manager → Retry**. For an incomplete history in the intended wallet with a verified backup, the normal **Settings → Wallet → Rescan Wallet** requests history from block zero. Avoid deep cleaning or deleting data. The health check never initiates recovery itself.

## Windows release check with disposable test data

1. Restore a disposable SPV wallet. Confirm the default is **Scan everything**. Verify the year option requires a choice and advanced height rejects invalid input.
2. Compare the preview and copied plain text during recovery and after completion. Verify zero remains zero when the chain is ahead, and the names list refreshes after replay.
3. Switch wallets during name loading. Verify old results cannot replace the new wallet's list. Restart and confirm the session import range becomes unknown.
4. Verify clipboard denial leaves the preview selectable and no raw error text appears. Check keyboard use, light and dark themes, and a small window.
