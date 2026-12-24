// Generated regtest chain and lock, held only in memory. No network sockets.
const assert = require('node:assert/strict');
const BlockStore = require('hsd/lib/blockstore/level');
const Chain = require('hsd/lib/blockchain/chain');
const Miner = require('hsd/lib/mining/miner');
const WalletDB = require('hsd/lib/wallet/walletdb');
const WorkerPool = require('hsd/lib/workers/workerpool');
const Network = require('hsd/lib/protocol/network');
const rules = require('hsd/lib/covenants/rules');
const {Resource} = require('hsd/lib/dns/resource');
const Address = require('hsd/lib/primitives/address');
const {createLockScript} = require('shakedex/src/script');
const {NameLockFinalize} = require('shakedex/src/nameLock');
const {SwapProof} = require('shakedex/src/swapProof');
const {Auction} = require('shakedex/src/auction');
const secp = require('bcrypto/lib/secp256k1');

async function createRegtestListing({pending = false} = {}) {
  const network = Network.get('regtest');
  const workers = new WorkerPool({enabled: false});
  const blocks = new BlockStore({memory: true, network});
  const chain = new Chain({memory: true, blocks, network, workers});
  const miner = new Miner({chain, workers});
  const wdb = new WalletDB({memory: true, network, workers});
  await blocks.open(); await chain.open(); await miner.open(); await wdb.open();
  const wallet = await wdb.create();
  const payment = (await wallet.createReceive()).getAddress();
  miner.addresses.push(payment);
  let minedTransfers = 0;
  async function mine(count = 1, mtx = null) {
    for (let i = 0; i < count; i++) {
      const job = await miner.cpu.createJob();
      if (i === 0 && mtx) {const [tx, view] = mtx.commit(); assert(job.addTX(tx, view));}
      job.refresh(); const block = await job.mineAsync();
      const entry = await chain.add(block); assert(entry); await wdb.addBlock(entry, block.txs);
      if (pending) {
        for (const tx of block.txs) {
          minedTransfers += tx.outputs.filter(o => o.covenant.type === rules.types.TRANSFER).length;
        }
      }
    }
  }
  async function submit(mtx) {
    await wallet.sign(mtx); assert(mtx.verify());
    await wdb.addTX(mtx.toTX()); await mine(1, mtx); return mtx;
  }
  await mine(20);
  const name = rules.grindName(10, chain.height + 1, network);
  const nameHash = rules.hashName(Buffer.from(name));
  await submit(await wallet.createOpen(name)); await mine(network.names.treeInterval + 1);
  await submit(await wallet.createBid(name, 1000000, 2000000)); await mine(network.names.biddingPeriod);
  await submit(await wallet.createReveal(name)); await mine(network.names.revealPeriod + 1);
  await submit(await wallet.createUpdate(name, Resource.fromJSON({records: []})));
  await mine(network.names.treeInterval);
  const privateKey = secp.privateKeyGenerate();
  const lock = new NameLockFinalize({name, finalizeTxHash: 'aa'.repeat(32), finalizeOutputIdx: 0, privateKey});
  const target = Address.fromScript(createLockScript(lock.publicKey));
  if (pending) {
    const transfer = await wallet.createTransfer(name, target);
    await wallet.sign(transfer); assert(transfer.verify()); await wdb.addTX(transfer.toTX());
    const index = transfer.outputs.findIndex(o => o.covenant.type === rules.types.TRANSFER);
    assert(index >= 0);
    let height = -1;
    return {privateKey, transferTxHash: transfer.txid(),
      get minedTransfers() {return minedTransfers;},
      nameLock: {name, transferTxHash: transfer.txid(), transferOutputIdx: index,
        publicKey: lock.publicKey.toString('hex'), lockScriptAddr: target.toString('regtest')},
      async confirm() {assert(height === -1); await mine(1, transfer); height = chain.height;},
      transfer: async () => ({hash: transfer.txid(), height}),
      coin: async () => {const c = await chain.db.getCoin(transfer.hash(), index); return c ? c.getJSON('regtest') : null;},
      nameInfo: async () => ({info: (await chain.db.getNameState(nameHash)).getJSON(chain.height, network)}),
      snapshot: async () => ({network: 'regtest', chain: {height: chain.height,
        tip: chain.tip.hash.toString('hex'), progress: 1, options: {spv: false}}}),
      async close() {privateKey.fill(0); await wdb.close(); await miner.close(); await chain.close(); await blocks.close(); await workers.close();},
    };
  }
  const transfer = await submit(await wallet.createTransfer(name, target));
  await mine(network.names.transferLockup + 1);
  const final = await submit(await wallet.createFinalize(name));
  lock.finalizeTxHash = final.txid();
  lock.finalizeOutputIdx = final.outputs.findIndex(o => o.covenant.type === rules.types.FINALIZE);
  assert(lock.finalizeOutputIdx >= 0); await mine(network.names.treeInterval);
  const coin = async () => {
    const c = await chain.db.getCoin(final.hash(), lock.finalizeOutputIdx);
    return c ? c.getJSON('regtest') : null;
  };
  const nameInfo = async () => {
    const ns = await chain.db.getNameState(nameHash);
    return {info: ns && !ns.isExpired(chain.height, network) ? ns.getJSON(chain.height, network) : null};
  };
  const snapshot = async () => ({network: 'regtest', chain: {height: chain.height,
    tip: chain.tip.hash.toString('hex'), progress: 1, options: {spv: false}}});
  const context = {networkName: 'regtest', nodeClient: {getCoin: coin}};
  const swap = new SwapProof({name, lockingTxHash: lock.finalizeTxHash, lockingOutputIdx: lock.finalizeOutputIdx,
    publicKey: lock.publicKey, paymentAddr: payment, price: 2000000, lockTime: 0});
  await swap.sign(context, privateKey);
  const auction = new Auction({version: 2, name, lockingTxHash: lock.finalizeTxHash,
    lockingOutputIdx: lock.finalizeOutputIdx, publicKey: lock.publicKey, paymentAddr: payment,
    data: [{price: swap.price, lockTime: 0, signature: swap.signature, fee: 0}]});
  const proof = auction.toJSON(context);
  proof.expiresAt = Math.floor(Date.now() / 1000) - 86400; // expired only on board
  return {proof, privateKey, transferTxHash: transfer.txid(), coin, nameInfo, snapshot,
    async close() {
      privateKey.fill(0);
      await wdb.close(); await miner.close(); await chain.close(); await blocks.close(); await workers.close();
    }};
}
module.exports = {createRegtestListing};
