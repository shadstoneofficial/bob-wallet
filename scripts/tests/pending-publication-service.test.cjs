const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {createRequire} = require('node:module');
const sinon = require('sinon');
process.env.NODE_BACKEND = 'js';
const Address = require('hsd/lib/primitives/address');
const rules = require('hsd/lib/covenants/rules');
const {createLockScript} = require('shakedex/src/script');
const {createBobPendingPublication} = require('../../app/background/shakedex/bobPendingPublication');
const {jobKey, HOST_INTERVAL} = require('../../app/background/shakedex/pendingPublication');
const publicKey = require('./fixtures/listing-renewal-v1.json').publicKey;
const clone = x => x == null ? x : JSON.parse(JSON.stringify(x));
const listingPrefix = id => `exchange/listings/${id}`;

function fixture(disabled = false) {
  const records = new Map(); let time = 1800000000000; let host = 'market.example'; let marketGeneration = 0;
  const walletService = {name: 'synthetic', client: {}, walletSelectionGeneration: 1, rescanBackendGeneration: 1,
    recoveryAdmission: {isBusy: () => false}, unlock: () => assert.fail('must not unlock')};
  const nodeService = {networkName: 'regtest', getSpvMode: async () => true, broadcast: () => assert.fail('must not broadcast')};
  const target = Address.fromScript(createLockScript(Buffer.from(publicKey, 'hex')));
  const item = {nameLock: {name: 'fixture', transferTxHash: 'a'.repeat(64), publicKey, lockScriptAddr: clone(target), encryptedPrivateKey: 'preserve'},
    params: {price: 2000000}, privateProofs: [{preserved: true}]};
  const chain = {network: 'regtest', chain: {height: 100, tip: 'f'.repeat(64), progress: 1}};
  const nameInfo = {info: {state: 'CLOSED', owner: {hash: item.nameLock.transferTxHash, index: 0}, transfer: 90, stats: {blocksUntilExpire: 200}}};
  const coin = {hash: item.nameLock.transferTxHash, index: 0, height: 90,
    covenant: {type: 9, items: [rules.hashName(Buffer.from('fixture')).toString('hex'), '00000000', '00', target.hash.toString('hex')]}};
  const posts = []; const routes = [];
  const deps = {disabled, walletService, nodeService, getMarketApiHost: async () => host, getMarketGeneration: () => marketGeneration,
    get: async key => clone(records.get(key)), put: async (key, value) => records.set(key, clone(value)),
    putBatch: async entries => {for (const [key, value] of entries) records.set(key, clone(value));},
    list: async prefix => [...records].filter(([k]) => k.startsWith(prefix)).map(([, v]) => clone(v)), listingPrefix, now: () => time,
    fetchImpl: async (url, options) => {
      routes.push(url);
      let data;
      if (url.endsWith('/hsd/status')) data = chain;
      else if (url.includes('/names/')) data = {nameInfo};
      else if (url.includes('/coin/')) data = {coin};
      else if (options.method === 'POST') {const body = JSON.parse(options.body); posts.push(body); data = {success: true, pending: {...body, status: 'pending-submitted'}};}
      else data = {tx: {hash: item.nameLock.transferTxHash, height: -1}};
      return {ok: true, status: 200, json: async () => clone(data)};
    },
  };
  const publisher = createBobPendingPublication(deps);
  const reference = () => ({walletId: walletService.name, network: nodeService.networkName, host, name: item.nameLock.name, transferTxHash: item.nameLock.transferTxHash});
  return {deps, publisher, records, item, chain, nameInfo, coin, routes, posts, walletService, nodeService, reference,
    advance() {time += HOST_INTERVAL;}, setHost(value) {host = value; marketGeneration++;},
    async seed() {return publisher.saveTransfer(await publisher.capture(), item);}};
}

test('adapter atomically saves listing and scoped intent, then confirms through SPV Market reads without signing', async () => {
  const f = fixture(); const original = clone(f.item); await f.seed();
  assert.equal(f.records.size, 2); assert.equal(f.posts.length, 0);
  await f.publisher.sweep(); assert.equal(f.posts.length, 1);
  assert.equal((await f.publisher.state(f.reference())).status, 'published');
  const saved = f.records.get(`exchange/listings/synthetic/fixture/${f.item.nameLock.transferTxHash}`);
  assert.deepEqual(saved.nameLock, original.nameLock); assert.deepEqual(saved.privateProofs, original.privateProofs);
  assert(f.routes.every(r => r.startsWith('https://market.example/')));
});

test('adapter supports full-node confirmation and rejects an unsynced or wrong-network snapshot', async () => {
  const f = fixture(); f.nodeService.getSpvMode = async () => false;
  f.nodeService.getInfo = async () => clone(f.chain); f.nodeService.getNameInfo = async () => clone(f.nameInfo);
  f.nodeService.getCoin = async () => clone(f.coin);
  await f.seed(); f.chain.chain.progress = 0.4; await f.publisher.sweep(); assert.equal(f.posts.length, 0);
  f.advance(); f.chain.chain.progress = 1; f.chain.network = 'main'; await f.publisher.sweep(); assert.equal(f.posts.length, 0);
  f.advance(); f.chain.network = 'regtest'; await f.publisher.sweep(); assert.equal(f.posts.length, 1);
  assert.equal(f.routes.length, 1, 'only publication uses Market transport in full-node mode');
});

test('original market is retained, legacy failures require explicit retry, and DB failure prevents intent creation', async () => {
  const f = fixture(); await f.seed(); f.setHost('other.example');
  await f.publisher.sweep(); assert.equal(f.posts.length, 0);
  assert.equal((await f.publisher.state(f.reference())).status, 'paused');
  await assert.rejects(f.publisher.retry(f.reference()), /original market/);
  const g = fixture(); const key = `exchange/listings/synthetic/fixture/${g.item.nameLock.transferTxHash}`;
  g.records.set(key, {...clone(g.item), pendingListingError: 'original one-shot failure'});
  await g.publisher.sweep(); assert.equal(g.posts.length, 0);
  await g.publisher.retry(g.reference()); await g.publisher.sweep(); assert.equal(g.posts.length, 1);
  const h = fixture(); h.deps.putBatch = async () => {throw Error('disk full');};
  // Construct after injection: saveTransfer must use the failing atomic writer.
  const p = createBobPendingPublication(h.deps);
  await assert.rejects(p.saveTransfer(await p.capture(), h.item), /disk full/); assert.equal(h.records.size, 0);
});

test('selection/backend/market generations and recovery admission invalidate captured scope', async () => {
  for (const change of [f => f.walletService.walletSelectionGeneration += 2,
    f => f.walletService.rescanBackendGeneration++, f => {f.setHost('other.example'); f.setHost('market.example');},
    f => {f.walletService.recoveryAdmission.isBusy = () => true;}]) {
    const f = fixture(); const scope = await f.publisher.capture(); change(f);
    await assert.rejects(f.publisher.assertCurrent(scope), {code: 'PUBLICATION_SCOPE_CHANGED'});
  }
  const f = fixture(); const scope = await f.publisher.capture();
  const publisher = createBobPendingPublication({...f.deps, getMarketApiHost: async () => {
    f.walletService.walletSelectionGeneration += 2;
    return 'market.example';
  }});
  await assert.rejects(publisher.assertCurrent(scope), {code: 'PUBLICATION_SCOPE_CHANGED'});
});

test('shutdown and acceptance policy prevent worker transport and manual enqueue', async () => {
  const clock = sinon.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']});
  try {
    const f = fixture(); await f.seed(); f.publisher.start(); await f.publisher.stop();
    await clock.tickAsync(120000); assert.equal(f.posts.length, 0); assert.equal(clock.countTimers(), 0);
    await assert.rejects(f.publisher.retry(f.reference()), {code: 'PUBLICATION_SCOPE_CHANGED'});
    const g = fixture(true); g.publisher.start(); await clock.tickAsync(120000);
    assert.equal(await g.publisher.capture(), null); assert.equal(g.routes.length, 0);
    await assert.rejects(g.publisher.retry(g.reference()), {code: 'PUBLICATION_SCOPE_CHANGED'}); await g.publisher.stop();
  } finally {clock.restore();}
});

test('background timer resumes a saved intent without opening the Marketplace or another transfer', async () => {
  const clock = sinon.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']});
  const f = fixture();
  try {
    await f.seed(); f.publisher.start(); await clock.tickAsync(1001);
    assert.equal(f.posts.length, 1);
    await clock.tickAsync(120000); assert.equal(f.posts.length, 1);
    await f.publisher.stop(); assert.equal(clock.countTimers(), 0);
  } finally {await f.publisher.stop(); clock.restore();}
});

test('scheduled publication waits through import, replay and failed recovery, then resumes once', async () => {
  require('@babel/register')({configFile: false, babelrc: false, only: [/recoveryAdmission\.js$/],
    presets: [['@babel/preset-env', {targets: {node: 'current'}}]]});
  const {createRecoveryAdmission} = require('../../app/background/wallet/recoveryAdmission');
  const recovery = {status: 'idle', ready: true};
  const f = fixture();
  const admission = createRecoveryAdmission(() => recovery);
  f.walletService.recoveryAdmission = admission;
  const clock = sinon.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']});
  try {
    await f.seed();
    const token = admission.beginImport();
    f.publisher.start();
    await clock.tickAsync(1001);
    const finish = admission.beginRescan(token);
    recovery.status = 'scanning';
    await clock.tickAsync(60000);
    finish();
    recovery.status = 'failed';
    await clock.tickAsync(60000);
    assert.deepEqual(f.routes, [], 'no Market access while recovery is incomplete');
    recovery.status = 'complete';
    await clock.tickAsync(120000);
    assert.equal(f.posts.length, 1);
    assert.equal((await f.publisher.state(f.reference())).status, 'published');
  } finally {await f.publisher.stop(); clock.restore();}
});

test('actual Shakedex transfer entry point broadcasts once and persists intent before any publication', async () => {
  const f = fixture(); const writes = []; let transfers = 0; let decryptions = 0;
  const db = {open: async () => {}, close: async () => {},
    get: async key => {const v = f.records.get(key.toString()); return v == null ? null : Buffer.from(JSON.stringify(v));},
    put: async (key, value) => f.records.set(key.toString(), JSON.parse(value)),
    batch: () => {const entries = []; return {put: (k, v) => entries.push([k.toString(), JSON.parse(v)]),
      write: async () => {writes.push(entries); entries.forEach(([k, v]) => f.records.set(k, v));}};},
    iterator: () => ({each: async () => {}})};
  const file = path.resolve(__dirname, '../../app/background/shakedex/service.js');
  const localRequire = createRequire(file);
  const source = require('@babel/core').transformSync(fs.readFileSync(file, 'utf8'), {filename: file, configFile: false, babelrc: false,
    presets: [['@babel/preset-env', {targets: {node: 'current'}}]]}).code;
  f.nodeService.client = {host: '127.0.0.1'}; f.nodeService.getRpcPort = () => 1; f.nodeService.getWalletPort = () => 2;
  const mockedRequire = name => {
    if (name === 'electron') return {app: {getPath: () => '/synthetic-unused'}};
    if (name === 'bdb') return {create: () => db};
    if (name === '../node/service') return {service: f.nodeService};
    if (name === '../wallet/service') return {service: f.walletService};
    if (name === '../../utils/encrypt') return {encrypt: () => 'encrypted', decrypt: () => {decryptions++; return 'synthetic';}};
    if (name === 'shakedex/src/swapService.js') return {
      transferNameLock: async () => {transfers++;
        return {toJSON: () => ({...f.item.nameLock, privateKey: 'synthetic-not-a-real-key'})};},
      finalizeNameLock: async () => {
        f.walletService.name = 'other'; f.walletService.walletSelectionGeneration++;
        return {toJSON: () => ({privateKey: 'synthetic', finalizeTxHash: 'c'.repeat(64), finalizeOutputIdx: 0})};
      },
    };
    if (name === '../../utils/shakedex') return {};
    if (name === '../../constants/shakedexChannels.js') return {DEFAULT_SHAKEDEX_CHANNEL_HOST: 'market.example', ACTIVE_SHAKEDEX_CHANNEL: {host: 'market.example'}};
    if (name === '../../utils/marketplaceRequest.js') return {};
    return localRequire(name);
  };
  const module = {exports: {}};
  vm.runInThisContext(`(function(require,module,exports){${source}\n})`, {filename: file})(mockedRequire, module, module.exports);
  await module.exports.openDB();
  try {
    const result = await module.exports.transferLock('fixture', f.item.params, 'synthetic');
    assert.equal(transfers, 1); assert.equal(writes.length, 1); assert.equal(writes[0].length, 2);
    assert.equal(result.nameLock.encryptedPrivateKey, 'encrypted'); assert(!('privateKey' in result.nameLock));
    assert.equal((await module.exports.getPendingPublication(f.reference())).status, 'waiting');
    assert.equal(f.records.get(jobKey(f.reference())).attempts, 0);
    assert.equal(decryptions, 0);
    await module.exports.finalizeLock(result.nameLock, 'synthetic');
    assert.equal(decryptions, 1, 'only the explicit finalization decrypted the key');
    assert.equal(transfers, 1);
    assert(f.records.get(`exchange/listings/synthetic/fixture/${f.item.nameLock.transferTxHash}`).finalizeLock);
    assert(!f.records.has(`exchange/listings/other/fixture/${f.item.nameLock.transferTxHash}`));
  } finally {await module.exports.closeDB();}
});
