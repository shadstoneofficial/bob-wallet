// Real HSD regtest + real Market routes + disposable on-disk exchange queue.
// No sockets, external storage, real profiles or production transactions.
process.env.NODE_BACKEND = 'js';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {spawn} = require('node:child_process');
const readline = require('node:readline');
const bdb = require('bdb');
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
const secp = require('bcrypto/lib/secp256k1');
const {createBobPendingPublication} = require('../../app/background/shakedex/bobPendingPublication');
const {jobKey, HOST_INTERVAL} = require('../../app/background/shakedex/pendingPublication');
const {confirmPendingTransfer} = require('../../app/background/shakedex/pendingPublicationChain');

async function main() {
  assert(process.env.BOB_MARKET_SOURCE && process.env.BOB_MARKET_PYTHON, 'Set the isolated Market source and Python paths.');
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'bob-pending-regtest-'));
  const network = Network.get('regtest');
  const workers = new WorkerPool({enabled: false});
  const blocks = new BlockStore({memory: true, network});
  const chain = new Chain({memory: true, blocks, network, workers});
  const miner = new Miner({chain, workers});
  const wdb = new WalletDB({memory: true, network, workers});
  let db; let bridge; let publisher; let privateKey;
  try {
    await blocks.open(); await chain.open(); await miner.open(); await wdb.open();
    const wallet = await wdb.create(); const payment = (await wallet.createReceive()).getAddress(); miner.addresses.push(payment);
    async function mine(count = 1, mtx = null) {
      for (let i = 0; i < count; i++) {
        const job = await miner.cpu.createJob();
        if (i === 0 && mtx) {const [tx, view] = mtx.commit(); assert(job.addTX(tx, view));}
        job.refresh(); const block = await job.mineAsync(); const entry = await chain.add(block); assert(entry);
        await wdb.addBlock(entry, block.txs);
      }
    }
    async function submit(mtx) {await wallet.sign(mtx); assert(mtx.verify()); await wdb.addTX(mtx.toTX()); await mine(1, mtx);}
    await mine(20);
    const name = rules.grindName(10, chain.height + 1, network); const nameHash = rules.hashName(Buffer.from(name));
    await submit(await wallet.createOpen(name)); await mine(network.names.treeInterval + 1);
    await submit(await wallet.createBid(name, 1000000, 2000000)); await mine(network.names.biddingPeriod);
    await submit(await wallet.createReveal(name)); await mine(network.names.revealPeriod + 1);
    await submit(await wallet.createUpdate(name, Resource.fromJSON({records: []}))); await mine(network.names.treeInterval);
    privateKey = secp.privateKeyGenerate(); const publicKey = secp.publicKeyCreate(privateKey);
    const target = Address.fromScript(createLockScript(publicKey));
    const transfer = await wallet.createTransfer(name, target); await wallet.sign(transfer); assert(transfer.verify());
    await wdb.addTX(transfer.toTX()); // a single synthetic broadcast, still unconfirmed
    const index = transfer.outputs.findIndex(o => o.covenant.type === rules.types.TRANSFER); assert(index >= 0);
    let transferHeight = -1; let now = Date.now();
    const snapshot = async () => ({network: 'regtest', chain: {height: chain.height, tip: chain.tip.hash.toString('hex'), progress: 1, options: {spv: false}}});
    const coin = async () => {const c = await chain.db.getCoin(transfer.hash(), index); return c ? c.getJSON('regtest') : null;};
    const nameInfo = async () => {const ns = await chain.db.getNameState(nameHash); return {info: ns?.getJSON(chain.height, network)};};
    const transferInfo = async () => ({hash: transfer.txid(), height: transferHeight});
    bridge = spawn(process.env.BOB_MARKET_PYTHON, [path.join(__dirname, 'fixtures/market-renewal-bridge.py')], {
      cwd: process.env.BOB_MARKET_SOURCE, env: {PATH: process.env.PATH, NODE_BACKEND: 'js', PYTHON_DOTENV_DISABLED: '1',
        BOB_MARKET_SOURCE: process.env.BOB_MARKET_SOURCE}, stdio: ['pipe', 'pipe', 'inherit']});
    const waiting = [];
    readline.createInterface({input: bridge.stdout}).on('line', line => waiting.shift()?.resolve(JSON.parse(line)));
    bridge.on('exit', code => waiting.splice(0).forEach(p => p.reject(Error(`Bridge exited ${code}`))));
    async function rpc(data) {
      const state = {chain: await snapshot(), coin: await coin(), nameInfo: await nameInfo()};
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {bridge.kill(); reject(Error('Bridge timeout'));}, 20000);
        waiting.push({resolve: value => {clearTimeout(timer); assert(!value.failure, value.failure); resolve(value);},
          reject: error => {clearTimeout(timer); reject(error);}});
        bridge.stdin.write(JSON.stringify({...data, snapshot: state}) + '\n');
      });
    }
    const payload = {name, network: 'regtest', transferTxHash: transfer.txid(), transferOutputIdx: index};
    const rejected = await rpc({route: '/api/v2/pending-listings', body: payload});
    assert.equal(rejected.status, 409); assert.equal(rejected.pendingRows, 0);
    db = bdb.create(path.join(folder, 'exchange')); await db.open();
    const load = async key => {const raw = await db.get(Buffer.from(key)); return raw ? JSON.parse(raw) : null;};
    const saveBatch = async entries => {const batch = db.batch(); for (const [key, value] of entries) batch.put(Buffer.from(key), Buffer.from(JSON.stringify(value))); await batch.write();};
    const list = async prefix => {const gt = Buffer.from(prefix); const rows = []; await db.iterator({gt, lt: Buffer.concat([gt, Buffer.from([255])]), values: true}).each((_, value) => rows.push(JSON.parse(value))); return rows;};
    const posts = []; let lost = true; let serverRows = 0;
    const deps = {walletService: {name: 'isolated', client: {}, walletSelectionGeneration: 0, rescanBackendGeneration: 0, recoveryAdmission: {isBusy: () => false}},
      nodeService: {networkName: 'regtest', getSpvMode: async () => false, getInfo: snapshot, getNameInfo: nameInfo, getCoin: coin, getTx: transferInfo},
      getMarketApiHost: async () => 'stdio.invalid', getMarketGeneration: () => 0, get: load,
      put: (key, value) => saveBatch([[key, value]]), putBatch: saveBatch, list, listingPrefix: id => `exchange/listings/${id}`, now: () => now,
      fetchImpl: async (url, options) => {
        assert.equal(options.method, 'POST'); const body = JSON.parse(options.body); posts.push(options.body);
        const result = await rpc({route: new URL(url).pathname, body}); serverRows = result.pendingRows;
        assert([200, 201].includes(result.status));
        if (lost) {lost = false; throw Error('Injected lost accepted response');}
        assert.equal(result.body.replayed, true);
        return {ok: true, status: result.status, json: async () => result.body};
      }};
    const item = {nameLock: {name, transferTxHash: transfer.txid(), transferOutputIdx: index,
      publicKey: publicKey.toString('hex'), lockScriptAddr: target, encryptedPrivateKey: 'synthetic-preserved'},
      params: {mode: 'fixed', price: 2000000}, privateProofs: [{preserved: true}]};
    publisher = createBobPendingPublication(deps); const scope = {...await publisher.capture(), name, transferTxHash: transfer.txid()};
    const stored = JSON.stringify(await publisher.saveTransfer(scope, item));
    await publisher.sweep(); assert.equal(posts.length, 0);
    await mine(1, transfer); transferHeight = chain.height; now += HOST_INTERVAL;
    await publisher.sweep(); assert.equal(posts.length, 1); assert.equal(serverRows, 1);
    assert.equal((await load(jobKey(scope))).status, 'retry');
    // Undo the real confirmation while a durable retry is pending.
    await wdb.removeBlock(chain.tip); await chain.reset(chain.height - 1); transferHeight = -1;
    now += HOST_INTERVAL; await publisher.sweep(); assert.equal(posts.length, 1);
    await mine(1, transfer); transferHeight = chain.height;
    await publisher.stop(); await db.close(); db = bdb.create(path.join(folder, 'exchange')); await db.open();
    publisher = createBobPendingPublication(deps); now += HOST_INTERVAL; await publisher.sweep();
    assert.equal(posts.length, 2); assert.equal(posts[0], posts[1]); assert.equal(serverRows, 1);
    assert.equal((await load(jobKey(scope))).status, 'published');
    assert.equal(JSON.stringify(await load(`exchange/listings/isolated/${name}/${transfer.txid()}`)), stored);
    now += HOST_INTERVAL; await publisher.sweep(); assert.equal(posts.length, 2);
    await mine(network.names.transferLockup + 1); await submit(await wallet.createFinalize(name));
    assert.equal((await confirmPendingTransfer(scope, item, {snapshot, name: nameInfo, coin, transfer: transferInfo})).status, 'ended');
    const retired = await rpc({route: '/api/v2/pending-listings', body: payload}); assert.equal(retired.status, 409);
    console.log(JSON.stringify({passed: true, network: 'regtest', sockets: 0, realMarketRoutes: true,
      durableQueueReopened: true, syntheticTransferBroadcasts: 1, workerPosts: posts.length, pendingRows: serverRows,
      checks: ['server rejects unconfirmed ownership', 'worker waits for confirmation', 'real reorg pauses retry',
        'lost-response identical replay after DB reopen', 'one server row', 'no re-publication after success',
        'stored lock/parameters/private proofs unchanged', 'finalization stops eligibility']}, null, 2));
  } finally {
    await publisher?.stop(); bridge?.stdin.end(); bridge?.kill(); privateKey?.fill(0);
    if (db?.loaded) await db.close();
    await wdb.close(); await miner.close(); await chain.close(); await blocks.close(); await workers.close();
    await fs.rm(folder, {recursive: true, force: true});
  }
}
main().catch(error => {console.error(error); process.exitCode = 1;});
