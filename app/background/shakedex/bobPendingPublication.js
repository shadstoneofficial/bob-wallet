const {createPendingPublisher, createPublicationTransport, newJob, jobKey, ended} = require('./pendingPublication');
const {confirmPendingTransfer} = require('./pendingPublicationChain');

function createBobPendingPublication({walletService, nodeService, getMarketApiHost, getMarketGeneration,
  get, put, putBatch, list, listingPrefix, fetchImpl = require('node-fetch'), disabled = false, now = Date.now}) {
  let closing = false;
  const scopeError = () => Object.assign(new Error('The wallet, network or market changed. Refresh the listing.'),
    {code: 'PUBLICATION_SCOPE_CHANGED'});
  async function capture() {
    if (disabled || closing || !walletService.name || !walletService.client || walletService.recoveryAdmission.isBusy()) return null;
    const scope = {walletId: walletService.name, network: nodeService.networkName,
      walletGeneration: walletService.walletSelectionGeneration, backendGeneration: walletService.rescanBackendGeneration,
      marketGeneration: getMarketGeneration(), host: await getMarketApiHost()};
    await assertCurrent(scope);
    return scope;
  }
  async function assertCurrent(scope) {
    const host = disabled || closing ? null : await getMarketApiHost();
    if (disabled || closing || walletService.recoveryAdmission.isBusy()
        || walletService.name !== scope.walletId || nodeService.networkName !== scope.network
        || walletService.walletSelectionGeneration !== scope.walletGeneration
        || walletService.rescanBackendGeneration !== scope.backendGeneration
        || getMarketGeneration() !== scope.marketGeneration || host !== scope.host) throw scopeError();
  }
  async function resolve(ref) {
    if (!ref || !/^[a-z0-9_-]{1,63}$/.test(ref.name || '') || !/^[a-f0-9]{64}$/.test(ref.transferTxHash || '')) {
      throw new Error('Invalid pending listing reference.');
    }
    const scope = await capture();
    if (!scope || ['walletId', 'network', 'host'].some(k => scope[k] !== ref[k])) throw scopeError();
    return {...scope, name: ref.name, transferTxHash: ref.transferTxHash};
  }
  const request = createPublicationTransport(fetchImpl, assertCurrent, now);
  const listingKey = s => `${listingPrefix(s.walletId)}/${s.name}/${s.transferTxHash}`;
  const listing = s => get(listingKey(s));
  const worker = createPendingPublisher({now, capture, assertCurrent, listing, list, load: get, save: put, saveBatch: putBatch,
    confirm: async (scope, item) => {
      const spv = await nodeService.getSpvMode();
      await assertCurrent(scope);
      const source = spv ? {
        snapshot: () => request(scope, '/api/v2/hsd/status'),
        name: async () => (await request(scope, `/api/v2/names/${scope.name}/status`)).nameInfo,
        coin: async index => (await request(scope, `/api/v2/coin/${scope.transferTxHash}/${index}`)).coin,
        transfer: async () => (await request(scope, `/api/v2/tx/${scope.transferTxHash}/status`)).tx,
      } : {
        snapshot: () => nodeService.getInfo(), name: () => nodeService.getNameInfo(scope.name),
        coin: index => nodeService.getCoin(scope.transferTxHash, index), transfer: () => nodeService.getTx(scope.transferTxHash),
      };
      return confirmPendingTransfer(scope, item, source);
    },
    publish: (scope, payload) => request(scope, '/api/v2/pending-listings', payload),
    abort: request.abort,
    onError: () => console.warn('Pending listing publication paused; it will be checked again.'),
  });
  return {
    capture, assertCurrent, exclusive: worker.exclusive,
    start() {closing = false; if (!disabled) worker.start();},
    async stop() {closing = true; await worker.stop();},
    sweep: worker.sweep,
    // Called after the one wallet TRANSFER. Preserve recovery material and its
    // publication intent atomically before any network publication is possible.
    async saveTransfer(scope, item) {
      const reference = {...scope, name: item.nameLock.name, transferTxHash: item.nameLock.transferTxHash};
      const job = newJob(reference, item, now());
      const stored = {...item, pendingPublicationOrigin: {network: scope.network, host: scope.host}};
      await putBatch([[listingKey(reference), stored], [jobKey(reference), job]]);
      return stored;
    },
    async state(ref) {
      const scope = await resolve(ref);
      const item = await listing(scope);
      const job = await get(jobKey(scope));
      await assertCurrent(scope);
      if (ended(item)) return {status: 'stopped', host: scope.host};
      if (job) return {status: job.status, host: scope.host, attempts: job.attempts,
        nextAttemptAt: Math.max(job.nextAttemptAt, job.nextCheckAt), error: job.error};
      const origin = item.pendingPublicationOrigin;
      if (origin && (origin.network !== scope.network || origin.host !== scope.host)) {
        return {status: 'paused', host: origin.host, error: ''};
      }
      // Old versions did not persist channel/network identity. Never silently
      // migrate their failed announcements to the currently selected market.
      return {status: item.pendingListing?.success ? 'legacy-published' : 'none', host: scope.host};
    },
    async retry(ref) {
      const scope = await resolve(ref);
      const item = await listing(scope);
      const origin = item?.pendingPublicationOrigin;
      if (origin && (origin.network !== scope.network || origin.host !== scope.host)) {
        throw new Error('Select the original market and network to resume this pending notice.');
      }
      await worker.retry(scope);
      return this.state(ref);
    },
  };
}
module.exports = {createBobPendingPublication};
