// Opt-in integration: real HSD chain + Market Flask endpoint, no listening sockets.
// BOB_MARKET_SOURCE points to a clean Market source snapshot; BOB_MARKET_PYTHON
// points to a venv with that snapshot's requirements. No real profiles are opened.
process.env.NODE_BACKEND = 'js';
const assert = require('node:assert/strict');
const {spawn} = require('node:child_process');
const readline = require('node:readline');
const path = require('node:path');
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
const {createMarketRenewal, renewalDigest} = require('../../app/background/shakedex/marketRenewal');
const {validateRenewalChain} = require('../../app/background/shakedex/renewalChain');

async function main() {
  assert(process.env.BOB_MARKET_SOURCE && process.env.BOB_MARKET_PYTHON, 'Set the two isolated test paths first.');
  const network = Network.get('regtest');
  const workers = new WorkerPool({enabled: false});
  const blocks = new BlockStore({memory: true, network});
  const chain = new Chain({memory: true, blocks, network, workers});
  const miner = new Miner({chain, workers});
  const wdb = new WalletDB({memory: true, network, workers});
  let bridge;
  try {
    await blocks.open(); await chain.open(); await miner.open(); await wdb.open();
    const wallet = await wdb.create();
    const payment = (await wallet.createReceive()).getAddress();
    miner.addresses.push(payment);
    async function mine(count = 1, mtx = null) {
      for (let i = 0; i < count; i++) {
        const job = await miner.cpu.createJob();
        if (i === 0 && mtx) {const [tx, view] = mtx.commit(); assert(job.addTX(tx, view));}
        job.refresh(); const block = await job.mineAsync();
        const entry = await chain.add(block); assert(entry); await wdb.addBlock(entry, block.txs);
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
    await submit(await wallet.createTransfer(name, Address.fromScript(createLockScript(lock.publicKey)))); await mine(network.names.transferLockup + 1);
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
    const localProof = JSON.stringify(proof);
    bridge = spawn(process.env.BOB_MARKET_PYTHON, [path.join(__dirname, 'fixtures/market-renewal-bridge.py')], {
      cwd: process.env.BOB_MARKET_SOURCE,
      env: {PATH: process.env.PATH, NODE_BACKEND: 'js', PYTHON_DOTENV_DISABLED: '1',
        BOB_MARKET_SOURCE: process.env.BOB_MARKET_SOURCE}, stdio: ['pipe', 'pipe', 'inherit'],
    });
    const lines = readline.createInterface({input: bridge.stdout});
    const pending = [];
    lines.on('line', line => {const next = pending.shift(); if (next) next.resolve(JSON.parse(line));});
    bridge.on('exit', code => {for (const p of pending.splice(0)) p.reject(Error(`Market bridge exited: ${code}`));});
    async function rpc(data) {
      const snapshotData = {chain: await snapshot(), coin: await coin(), nameInfo: await nameInfo()};
      const result = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => {bridge.kill(); reject(Error('Market bridge timeout'));}, 20000);
        pending.push({resolve: value => {clearTimeout(timer); resolve(value);}, reject: err => {clearTimeout(timer); reject(err);}});
        bridge.stdin.write(JSON.stringify({...data, snapshot: snapshotData}) + '\n');
      });
      assert(!result.failure, result.failure); return result;
    }
    await rpc({seed: proof});
    const scope = {walletId: 'isolated-regtest', network: 'regtest', host: 'stdio.invalid', name,
      lockingTxHash: proof.lockingTxHash, lockingOutputIdx: proof.lockingOutputIdx, publicKey: proof.publicKey};
    const records = new Map(); const requests = []; let pins = 0; let loseResponse = true;
    const service = createMarketRenewal({resolve: async () => scope, assertCurrent: async () => {},
      load: async key => records.get(key), save: async (key, record) => records.set(key, JSON.parse(JSON.stringify(record))),
      validateChain: (s, p) => validateRenewalChain(s, p, {snapshot, coin, name: nameInfo}),
      sign: async (_, digest) => secp.sign(digest, privateKey).toString('hex'),
      request: async (_, route, body) => {
        const result = await rpc({route, ...(body ? {body} : {})}); pins = result.pins;
        if (body) requests.push(body);
        if (result.status !== 200) throw Object.assign(Error(result.body.error), {status: result.status});
        if (body && loseResponse) {loseResponse = false; throw Error('Injected lost HTTP response');}
        return result.body;
      },
    });
    const q = await service.prepare(scope);
    assert(q.quote.previousExpiresAt < Date.now() / 1000);
    await assert.rejects(service.renew(scope, q.quote.id, 'test'), /Injected lost/);
    assert.equal(pins, 1);
    const reconciled = await service.state(scope);
    assert.equal(reconciled.pending, false); assert.equal(reconciled.expiresAt, q.quote.expiresAt);
    const downloaded = await service.download(scope);
    assert.deepEqual({...downloaded, expiresAt: proof.expiresAt}, proof);
    assert.equal(JSON.stringify(proof), localProof);
    const replay = await rpc({route: `/api/v2/listings/${name}/renew`, body: requests[0]});
    assert.equal(replay.status, 200); assert.equal(replay.body.replayed, true); assert.equal(replay.pins, 1);
    const unsigned = await rpc({upload: {...downloaded, expiresAt: downloaded.expiresAt + 60}});
    assert.equal(unsigned.status, 200); assert.equal(unsigned.body.expiryChangeIgnored, true);
    assert.equal(unsigned.body.expiresAt, downloaded.expiresAt);
    for (const status of ['sold', 'cancelled', 'archived']) {
      await rpc({status});
      const result = await rpc({route: `/api/v2/listings/${name}/renew`, body: requests[0]});
      assert.equal(result.status, 409);
    }
    await rpc({status: 'active'});
    const beforeSpend = chain.height;
    const buyerContext = {...context, network,
      getPassphrase: async () => '',
      execNode: async method => method === 'getnameinfo' ? nameInfo()
        : method === 'getblockchaininfo' ? {blocks: chain.height} : {fee: 5000},
      wallet: {
        getCoins: async () => (await wallet.getCoins()).map(c => c.getJSON('regtest')),
        createChange: async () => ({address: (await wallet.createChange()).getAddress().toString('regtest')}),
        getWIF: async address => ({privateKey: (await wallet.getPrivateKey(Address.fromString(address, 'regtest'), '')).toSecret('regtest')}),
      },
    };
    const purchase = await swap.fill(buyerContext, payment);
    await submit(purchase);
    assert.equal(await coin(), null);
    await assert.rejects(validateRenewalChain(scope, downloaded, {snapshot, coin, name: nameInfo}));
    const spent = await rpc({route: `/api/v2/listings/${name}/renew`, body: requests[0]});
    assert.notEqual(spent.status, 200);
    await wdb.removeBlock(chain.tip);
    await chain.reset(beforeSpend);
    await validateRenewalChain(scope, downloaded, {snapshot, coin, name: nameInfo});
    // Actual on-chain expiry, not a mocked eligibility flag.
    const expiryBlocks = (await nameInfo()).info.stats.blocksUntilExpire;
    assert(expiryBlocks > 0 && expiryBlocks < 10000);
    await mine(expiryBlocks + 1);
    await assert.rejects(validateRenewalChain(scope, downloaded, {snapshot, coin, name: nameInfo}));
    const expired = await rpc({route: `/api/v2/listings/${name}/renew`, body: requests[0]});
    assert.notEqual(expired.status, 200);
    privateKey.fill(0);
    console.log(JSON.stringify({passed: true, network: 'regtest', storage: 'memory', sockets: 0,
      realMarketRoutes: true, fakeExternalPinning: true, pins: 1,
      checks: ['shared purchase proof verification', 'board-expired revival', 'lost-response reconciliation',
        'idempotent replay', 'downloaded proof equality', 'unsigned extension ignored',
        'sold/cancelled/archived rejection', 'real purchase spends lock', 'reorg restores lock',
        'actual registration expiry rejection']}, null, 2));
  } finally {
    bridge?.stdin.end(); bridge?.kill();
    await wdb.close(); await miner.close(); await chain.close(); await blocks.close(); await workers.close();
  }
}
main().catch(err => {console.error(err); process.exitCode = 1;});
