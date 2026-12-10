// Backend adapter. All wallet/profile I/O is injected so admission and key use
// can be tested without importing Electron or opening a production profile.
const secp256k1 = require('bcrypto/lib/secp256k1');
const {createMarketRenewal, createMarketTransport, failure: marketFailure} = require('./marketRenewal');
const {validateRenewalChain} = require('./renewalChain');
function createBobMarketRenewal({walletService, nodeService, getMarketApiHost,
  getMarketGeneration, get, put, listingPrefix, decrypt, fetchImpl = require('node-fetch')}) {
  const marketRequest = createMarketTransport(fetchImpl, 20000, assertMarketScope);

  async function assertMarketScope(scope) {
    const host = await getMarketApiHost();
    if (walletService.name !== scope.walletId || nodeService.networkName !== scope.network
        || walletService.walletSelectionGeneration !== scope.walletGeneration
        || walletService.rescanBackendGeneration !== scope.backendGeneration
        || getMarketGeneration() !== scope.marketGeneration
        || host !== scope.host) {
      throw marketFailure('MARKET_SCOPE_CHANGED', 'The wallet, network or market changed. Review the listing again.');
    }
  }

  async function resolveMarketScope(ref) {
    if (!ref || !/^[a-z0-9_-]{1,63}$/.test(ref.name) || !/^[a-f0-9]{64}$/.test(ref.transferTxHash)) {
      throw marketFailure('MARKET_INVALID', 'Invalid listing reference.');
    }
    const scope = {...ref, walletGeneration: walletService.walletSelectionGeneration,
      backendGeneration: walletService.rescanBackendGeneration, marketGeneration: getMarketGeneration()};
    await assertMarketScope(scope);
    const listing = await get(`${listingPrefix(scope.walletId)}/${scope.name}/${scope.transferTxHash}`);
    const proof = listing?.auction;
    if (!proof || listing.nameLockCancel || listing.cancelFinalize
        || listing.nameLock.publicKey !== proof.publicKey
        || proof.name !== scope.name || proof.lockingTxHash !== scope.lockingTxHash
        || proof.lockingOutputIdx !== scope.lockingOutputIdx || proof.publicKey !== scope.publicKey) {
      throw marketFailure('MARKET_LOCK_CHANGED', 'This local listing has changed or is being cancelled. Refresh it first.');
    }
    await assertMarketScope(scope);
    return scope;
  }

  const marketRenewal = createMarketRenewal({
    resolve: resolveMarketScope, assertCurrent: assertMarketScope,
    load: key => get(key), save: (key, value) => put(key, value), request: marketRequest,
    validateChain: async (scope, proof) => {
      const spv = await nodeService.getSpvMode();
      const source = spv ? {
        snapshot: () => marketRequest(scope, '/api/v2/hsd/status'),
        coin: async () => (await marketRequest(scope, `/api/v2/coin/${scope.lockingTxHash}/${scope.lockingOutputIdx}`)).coin,
        name: async () => (await marketRequest(scope, `/api/v2/names/${scope.name}/status`)).nameInfo,
      } : {
        snapshot: () => nodeService.getInfo(),
        coin: () => nodeService.getCoin(scope.lockingTxHash, scope.lockingOutputIdx),
        name: () => nodeService.getNameInfo(scope.name),
      };
      await validateRenewalChain(scope, proof, source);
      await assertMarketScope(scope);
    },
    sign: (scope, digest, passphrase) => walletService.walletMutationCoordinator.run(async () => {
      if (walletService.recoveryAdmission.isBusy()) throw marketFailure('MARKET_SIGNER', 'Wait for wallet recovery to finish before renewing.');
      const info = await walletService.getWalletInfo();
      await assertMarketScope(scope);
      if (!info || info.watchOnly || typeof passphrase !== 'string') {
        throw marketFailure('MARKET_SIGNER', 'Renewal requires the password for a software wallet holding this lock key.');
      }
      const client = walletService.client;
      await client.unlock(scope.walletId, passphrase);
      let privateKey;
      try {
        await assertMarketScope(scope);
        const listing = await get(`${listingPrefix(scope.walletId)}/${scope.name}/${scope.transferTxHash}`);
        if (listing?.nameLockCancel) throw marketFailure('MARKET_LOCK_CHANGED', 'This listing is being cancelled.');
        privateKey = Buffer.from(decrypt(listing.nameLock.encryptedPrivateKey, passphrase), 'hex');
        if (!secp256k1.privateKeyVerify(privateKey)
            || secp256k1.publicKeyCreate(privateKey).toString('hex') !== scope.publicKey) {
          throw marketFailure('MARKET_SIGNER', 'The stored key does not match this listing lock.');
        }
        await assertMarketScope(scope);
        return secp256k1.sign(digest, privateKey).toString('hex');
      } finally {
        if (privateKey) privateKey.fill(0);
        await client.lock(scope.walletId);
      }
    }),
  });

  return {service: marketRenewal, resolveMarketScope, assertMarketScope};
}
module.exports = {createBobMarketRenewal};
