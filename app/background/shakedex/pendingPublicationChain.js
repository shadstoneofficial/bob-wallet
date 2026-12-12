const rules = require('hsd/lib/covenants/rules');
const Address = require('hsd/lib/primitives/address');
const {createLockScript} = require('shakedex/src/script');

async function confirmPendingTransfer(scope, listing, source) {
  const before = await source.snapshot();
  const chain = before?.chain;
  if (before?.network !== scope.network || !chain || !Number.isFinite(chain.progress) || chain.progress < 0.99
      || !Number.isSafeInteger(chain.height) || chain.height < 0 || !/^[a-f0-9]{64}$/.test(chain.tip || '')) {
    throw new Error('A synced node on the selected network is required.');
  }
  const name = await source.name();
  const info = name?.info;
  let result = {status: 'waiting'};
  if (info?.expired === true || (Number.isFinite(info?.stats?.blocksUntilExpire) && info.stats.blocksUntilExpire <= 0)) {
    result = {status: 'ended'};
  } else if (info?.owner?.hash === scope.transferTxHash && Number.isSafeInteger(info.owner.index)
      && info.owner.index >= 0 && info.transfer > 0 && info.state === 'CLOSED') {
    const coin = await source.coin(info.owner.index);
    const items = coin?.covenant?.items;
    if (coin && coin.height >= 0 && coin.height <= chain.height && Number.isSafeInteger(coin.height)
        && coin.hash === scope.transferTxHash && coin.index === info.owner.index && coin.covenant.type === 9
        && items?.[0] === rules.hashName(Buffer.from(scope.name, 'ascii')).toString('hex')) {
      if (!Number.isFinite(info?.stats?.blocksUntilExpire)) throw new Error('Name expiry could not be verified.');
      const index = listing.nameLock.transferOutputIdx;
      if ((Number.isInteger(index) && index !== coin.index) || !/^[0-9a-f]{2}$/.test(items[2] || '')
          || !/^[0-9a-f]+$/.test(items[3] || '')) {
        result = {status: 'ended'};
      } else {
        const target = Address.fromHash(Buffer.from(items[3], 'hex'), parseInt(items[2], 16)).toString(scope.network);
        const expected = Address.fromScript(createLockScript(Buffer.from(listing.nameLock.publicKey, 'hex'))).toString(scope.network);
        const stored = listing.nameLock.lockScriptAddr;
        const storedAddress = typeof stored === 'string' ? stored
          : Address.fromHash(Buffer.from(stored.hash.data || stored.hash), stored.version).toString(scope.network);
        result = target === expected && target === storedAddress
          ? {status: 'confirmed', outputIndex: coin.index} : {status: 'ended'};
      }
    }
  } else if (info?.owner?.hash && info.owner.hash !== scope.transferTxHash) {
    // Before mining (or after a reorg) the previous owner is expected. Only a
    // still-confirmed original transaction proves that this transfer was spent.
    const tx = await source.transfer();
    if (tx?.hash === scope.transferTxHash && Number.isSafeInteger(tx.height)
        && tx.height >= 0 && tx.height <= chain.height) result = {status: 'ended'};
  }
  const after = await source.snapshot();
  if (after?.network !== before.network || after?.chain?.height !== chain.height || after?.chain?.tip !== chain.tip
      || !Number.isFinite(after?.chain?.progress) || after.chain.progress < 0.99) {
    throw new Error('The chain changed while checking the transfer.');
  }
  return result;
}
module.exports = {confirmPendingTransfer};
