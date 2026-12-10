const {SwapProof} = require('shakedex/src/swapProof');
const {failure} = require('./marketRenewal');

async function validateRenewalChain(scope, proof, source) {
  const before = await source.snapshot();
  const chain = before?.chain;
  if (before?.network !== scope.network || !chain || !Number.isFinite(chain.progress) || chain.progress < 0.99
      || !Number.isSafeInteger(chain.height) || chain.height < 0 || !/^[a-f0-9]{64}$/.test(chain.tip || '')) {
    throw failure('MARKET_CHAIN_UNAVAILABLE', 'A synced node on the selected network is required to verify this lock.');
  }
  const [coin, name] = await Promise.all([source.coin(), source.name()]);
  const info = name?.info;
  if (!coin || !Number.isSafeInteger(coin.height) || coin.height < 0 || coin.height > chain.height
      || info?.owner?.hash !== scope.lockingTxHash || info?.owner?.index !== scope.lockingOutputIdx
      || info?.state !== 'CLOSED' || info?.expired === true || info?.transfer > 0
      || !Number.isFinite(info?.stats?.blocksUntilExpire) || info.stats.blocksUntilExpire <= 0) {
    throw failure('MARKET_LOCK_INVALID', 'The name must still belong to this confirmed, unspent lock and its registration must be valid.');
  }
  const swap = new SwapProof({...proof, ...proof.data[0]});
  if (!await swap.verify({networkName: scope.network, nodeClient: {getCoin: async () => coin}})) {
    throw failure('MARKET_PROOF_INVALID', 'The market purchase proof does not verify against the current lock.');
  }
  const after = await source.snapshot();
  if (after?.network !== before.network || after?.chain?.tip !== chain.tip
      || after?.chain?.height !== chain.height || !Number.isFinite(after?.chain?.progress) || after.chain.progress < 0.99) {
    throw failure('MARKET_CHAIN_CHANGED', 'The chain changed while checking this lock. Refresh and try again.');
  }
}
module.exports = {validateRenewalChain};
