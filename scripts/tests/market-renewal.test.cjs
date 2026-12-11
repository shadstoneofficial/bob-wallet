const assert = require('node:assert/strict');
const test = require('node:test');
process.env.NODE_BACKEND = 'js';
const secp = require('bcrypto/lib/secp256k1');
const Address = require('hsd/lib/primitives/address');
const {createMarketRenewal, createMarketTransport, renewalMessage, renewalDigest, scopeKey,
  failure} = require('../../app/background/shakedex/marketRenewal');
const vector = require('./fixtures/listing-renewal-v1.json');
const clone = value => JSON.parse(JSON.stringify(value));
const publicTestKey = Buffer.alloc(32); publicTestKey[31] = 1;
const defer = () => { let resolve; const promise = new Promise(r => {resolve = r;}); return {promise, resolve}; };

function fixture() {
  const state = {now: 1800000000000, posts: [], signs: 0, checks: 0, saves: 0, generation: 0};
  const scope = {walletId: 'synthetic', network: 'regtest', host: 'market.example', name: 'security-fixture',
    lockingTxHash: 'a'.repeat(64), lockingOutputIdx: 0, publicKey: vector.publicKey};
  const original = {version: 2, name: scope.name, lockingTxHash: scope.lockingTxHash,
    lockingOutputIdx: 0, publicKey: scope.publicKey,
    paymentAddr: Address.fromHash(Buffer.alloc(20, 1)).toString('regtest'),
    data: [{price: 2000000, lockTime: 0, signature: 'public-unit-fixture'}], expiresAt: 1800001000};
  state.proof = clone(original);
  const records = new Map();
  const deps = {
    now: () => state.now,
    resolve: async ref => ({...scope, ...ref, generation: state.generation}),
    assertCurrent: async s => { if (s.generation !== state.generation) throw failure('MARKET_SCOPE_CHANGED', 'Wallet changed'); },
    load: async key => records.has(key) ? clone(records.get(key)) : null,
    save: async (key, record) => {state.saves++; records.set(key, clone(record));},
    validateChain: async () => {state.checks++;},
    sign: async (s, digest) => {state.signs++; return secp.sign(digest, publicTestKey).toString('hex');},
    request: async (s, route, body) => {
      if (!body) return clone(state.proof);
      state.posts.push(clone(body));
      assert(secp.verify(renewalDigest(body), Buffer.from(body.signature, 'hex'), Buffer.from(scope.publicKey, 'hex')));
      const replayed = state.proof.expiresAt === body.expiresAt;
      assert(state.proof.expiresAt === body.previousExpiresAt || replayed);
      state.proof.expiresAt = body.expiresAt;
      return {success: true, name: scope.name, expiresAt: body.expiresAt, renewed: !replayed, replayed, cid: 'synthetic-cid'};
    },
  };
  let service = createMarketRenewal(deps);
  return {state, scope, original, records, deps, get service() {return service;},
    restart() {service = createMarketRenewal(deps);},
    async renew() {const r = await service.prepare(scope); return service.renew(scope, r.quote.id, 'synthetic-password');}};
}

test('shared server/NameHold vector matches message, SHA256 and compact low-S signature', () => {
  assert.equal(renewalMessage(vector.request), vector.message);
  assert.equal(renewalDigest(vector.request).toString('hex'), vector.sha256);
  assert.equal(secp.sign(renewalDigest(vector.request), publicTestKey).toString('hex'), vector.request.signature);
  assert.equal(secp.isLowS(Buffer.from(vector.request.signature, 'hex')), true);
});
test('renews one listing and separately downloads confirmed proof without changing sale terms', async () => {
  const f = fixture(); const local = clone(f.original);
  const result = await f.renew();
  assert.equal(result.status, 'confirmed'); assert.equal(result.renewed, true);
  assert.equal(f.state.signs, 1); assert.equal(f.state.posts.length, 1);
  const proof = await f.service.download(f.scope);
  assert.deepEqual({...proof, expiresAt: local.expiresAt}, local);
  assert.deepEqual(local, f.original);
  assert.equal(proof.expiresAt, result.expiresAt);
  assert.equal(result.pending, false);
});
test('board expiry can be extended but chain failure prevents any signing', async () => {
  const f = fixture(); f.state.proof.expiresAt = f.state.now / 1000 - 10;
  assert.equal((await f.renew()).renewed, true);
  const bad = fixture(); bad.deps.validateChain = async () => {throw failure('MARKET_LOCK_INVALID', 'Spent or expired');};
  await assert.rejects(bad.renew(), /Spent or expired/);
  assert.equal(bad.state.signs, 0); assert.equal(bad.state.posts.length, 0);
});
test('lost response reconciles after restart without signing or posting twice', async () => {
  const f = fixture(); const request = f.deps.request;
  f.deps.request = async (...args) => {const result = await request(...args); if (args[2]) throw Error('Lost response'); return result;};
  await assert.rejects(f.renew(), /Lost response/);
  assert.equal((await f.service.state(f.scope, false)).pending, true);
  f.restart(); f.deps.request = request;
  const result = await f.service.state(f.scope);
  assert.equal(result.status, 'confirmed'); assert.equal(result.pending, false);
  assert.equal(result.expiresAt, f.state.posts[0].expiresAt);
  assert.equal(f.state.posts.length, 1); assert.equal(f.state.signs, 1);
});
test('unapplied timeout retries identical signed bytes after restart', async () => {
  const f = fixture(); const request = f.deps.request; let lost;
  f.deps.request = async (...args) => {if (args[2]) {lost = clone(args[2]); throw Error('Timeout before transport');} return request(...args);};
  await assert.rejects(f.renew(), /Timeout before transport/);
  f.restart(); f.state.now += 30000; f.deps.request = request;
  const reviewed = await f.service.prepare(f.scope); assert.equal(reviewed.quote.retry, true);
  await f.service.renew(f.scope, reviewed.quote.id, 'synthetic-password');
  assert.deepEqual(f.state.posts[0], lost); assert.equal(f.state.signs, 1);
});
test('unsigned upload persists effective server expiry and never treats local date as authority', async () => {
  const f = fixture(); const expiry = f.state.proof.expiresAt;
  const state = await f.service.recordUpload(f.scope, {expiresAt: expiry, expiryChangeIgnored: true, renewalRequired: true});
  assert.equal(state.expiresAt, expiry); assert.equal(f.state.posts.length, 0);
});
test('unavailable refresh preserves last observation and labels it unavailable', async () => {
  const f = fixture(); const good = await f.service.state(f.scope);
  f.deps.request = async () => {throw Error('Offline');};
  const failed = await f.service.state(f.scope);
  assert.equal(failed.status, 'unavailable'); assert.equal(failed.expiresAt, good.expiresAt);
  assert.equal(failed.checkedAt, good.checkedAt);
  await assert.rejects(f.service.prepare(f.scope), /Offline/);
});
test('changed lock, key, network, malformed expiry and absent proof cannot be renewed', async () => {
  for (const change of [{lockingTxHash: 'b'.repeat(64)}, {publicKey: '03' + 'aa'.repeat(32)},
    {paymentAddr: Address.fromHash(Buffer.alloc(20, 1)).toString('main')}, {expiresAt: 'tomorrow'}]) {
    const f = fixture(); Object.assign(f.state.proof, change);
    await assert.rejects(f.service.prepare(f.scope)); assert.equal(f.state.signs, 0);
  }
  const f = fixture(); f.deps.request = async () => {throw Object.assign(Error('Not listed'), {status: 404});};
  assert.equal((await f.service.state(f.scope)).status, 'not-listed');
});
test('missing expiry and clock skew fail without signing', async () => {
  for (const expiry of [null, 1800000000 + 366 * 86400]) {
    const f = fixture(); f.state.proof.expiresAt = expiry;
    await assert.rejects(f.service.prepare(f.scope)); assert.equal(f.state.signs, 0);
  }
});
test('scope keys isolate wallet, network, market and lock', () => {
  const f = fixture(); const key = scopeKey(f.scope);
  for (const change of [{walletId: 'other'}, {network: 'main'}, {host: 'other.example'},
    {lockingTxHash: 'b'.repeat(64)}, {lockingOutputIdx: 1}, {publicKey: 'other'}]) {
    assert.notEqual(scopeKey({...f.scope, ...change}), key);
  }
});
test('wallet A-B-A during unlock/renewal invalidates quote before signing', async () => {
  const f = fixture(); const q = await f.service.prepare(f.scope);
  f.state.generation += 2;
  await assert.rejects(f.service.renew(f.scope, q.quote.id, 'password'), {code: 'MARKET_SCOPE_CHANGED'});
  assert.equal(f.state.signs, 0); assert.equal(f.state.posts.length, 0);
});
test('wallet switch during signing prevents transport; delayed acknowledgment stays in original scope', async () => {
  const f = fixture(); const sign = f.deps.sign;
  f.deps.sign = async (...args) => {const result = await sign(...args); f.state.generation++; return result;};
  await assert.rejects(f.renew(), {code: 'MARKET_SCOPE_CHANGED'}); assert.equal(f.state.posts.length, 0);
  const g = fixture(); const request = g.deps.request;
  g.deps.request = async (...args) => {const result = await request(...args); if (args[2]) g.state.generation++; return result;};
  await assert.rejects(g.renew(), {code: 'MARKET_SCOPE_CHANGED'});
  assert.equal(g.records.get(scopeKey(g.scope)).expiresAt, g.state.posts[0].expiresAt);
  assert.equal(g.records.size, 1);
});
test('changed expiry or price after review requires another explicit review', async () => {
  for (const field of ['expiry', 'price']) {
    const f = fixture(); const q = await f.service.prepare(f.scope);
    if (field === 'expiry') f.state.proof.expiresAt++;
    else f.state.proof.data[0].price++;
    await assert.rejects(f.service.renew(f.scope, q.quote.id, 'password'), {code: 'MARKET_STALE'});
    assert.equal(f.state.signs, 0);
  }
});
test('durable request save failure prevents transport', async () => {
  const f = fixture(); const save = f.deps.save;
  f.deps.save = async (key, record) => {if (record.pending) throw Error('Disk full'); return save(key, record);};
  await assert.rejects(f.renew(), /Disk full/); assert.equal(f.state.posts.length, 0);
});
test('server storage failure preserves pending request; rejected conflict discards it', async () => {
  for (const status of [503, 409, 400, 404]) {
    const f = fixture(); const request = f.deps.request;
    f.deps.request = async (...args) => {if (args[2]) throw Object.assign(Error('Refused'), {status}); return request(...args);};
    await assert.rejects(f.renew(), /Refused/);
    assert.equal((await f.service.state(f.scope, false)).pending, status === 503);
  }
});
test('rate limits preserve exact request and prevent early retries', async () => {
  const f = fixture(); const request = f.deps.request;
  f.deps.request = async (...args) => {if (args[2]) throw Object.assign(Error('Too many requests'), {status: 429, retryAfter: 60}); return request(...args);};
  await assert.rejects(f.renew(), /Too many/);
  await assert.rejects(f.service.prepare(f.scope), {code: 'MARKET_RATE_LIMIT'});
  f.state.now += 61000; f.deps.request = request;
  assert.equal((await f.renew()).renewed, true); assert.equal(f.state.signs, 1);
});
test('duplicate concurrent operations and expired quotes are rejected', async () => {
  const f = fixture(); const wait = defer(); f.deps.validateChain = () => wait.promise;
  const first = f.service.prepare(f.scope);
  await new Promise(r => setImmediate(r));
  await assert.rejects(f.service.prepare(f.scope), {code: 'MARKET_BUSY'});
  wait.resolve(); const q = await first; f.state.now += 301000;
  await assert.rejects(f.service.renew(f.scope, q.quote.id, 'password'), {code: 'MARKET_REVIEW_EXPIRED'});
});
test('HTTP transport pins origin, disallows redirects and parses rate limit', async () => {
  let seen;
  const transport = createMarketTransport(async (url, opts) => {seen = {url, opts}; return {
    ok: false, status: 429, headers: new Map([['retry-after', '80']]), json: async () => ({error: 'Slow down'})};});
  await assert.rejects(transport({host: 'market.example'}, '/renew', {fixture: true}), err => err.status === 429 && err.retryAfter === 80);
  assert.equal(seen.url, 'https://market.example/renew'); assert.equal(seen.opts.redirect, 'error');
});
test('HTML rate-limit responses preserve the retry deadline across restart', async () => {
  const {Response} = require('node-fetch');
  const f = fixture(); const request = f.deps.request;
  const transport = createMarketTransport(async () => new Response('<title>Too Many Requests</title>', {
    status: 429, headers: {'retry-after': '90', 'content-type': 'text/html'},
  }));
  f.deps.request = (...args) => args[2] ? transport(...args) : request(...args);
  await assert.rejects(f.renew(), err => err.status === 429 && err.retryAfter === 90);
  f.restart();
  const pending = await f.service.state(f.scope, false);
  assert.equal(pending.pending, true);
  assert.equal(pending.retryAfter, f.state.now + 90000);
  await assert.rejects(f.service.prepare(f.scope), {code: 'MARKET_RATE_LIMIT'});
  f.state.now += 90001; f.deps.request = request;
  await f.renew();
  assert.equal(f.state.signs, 1);
});
test('HTTP errors retain status for empty, HTML and null JSON bodies', async () => {
  const {Response} = require('node-fetch');
  for (const body of ['', '<title>Not Found</title>', 'null']) {
    const transport = createMarketTransport(async () => new Response(body, {status: 404}));
    await assert.rejects(transport({host: 'market.example'}, '/proof'), err => err.status === 404);
  }
});

test('chain verification fails closed on missing sync metadata and a spent coin', async () => {
  const {validateRenewalChain} = require('../../app/background/shakedex/renewalChain');
  const f = fixture();
  for (const chain of [{height: 10, tip: 'a'.repeat(64)}, {height: 10, tip: 'a'.repeat(64), progress: 0.5},
    {height: 10, tip: '', progress: 1}]) {
    await assert.rejects(validateRenewalChain(f.scope, f.original, {
      snapshot: async () => ({network: 'regtest', chain}),
      coin: () => assert.fail('Do not read coins from an unverified node'),
    }), {code: 'MARKET_CHAIN_UNAVAILABLE'});
  }
  await assert.rejects(validateRenewalChain(f.scope, f.original, {
    snapshot: async () => ({network: 'regtest', chain: {height: 10, tip: 'a'.repeat(64), progress: 1}}),
    coin: async () => null, name: async () => ({info: null}),
  }), {code: 'MARKET_LOCK_INVALID'});
});

test('HTTP timeout remains ambiguous and queued requests recheck their scope', async () => {
  const transport = createMarketTransport((url, options) => new Promise((resolve, reject) => {
    options.signal.addEventListener('abort', () => reject(Object.assign(Error('Aborted'), {name: 'AbortError'})));
  }), 5);
  await assert.rejects(transport({host: 'market.example'}, '/renew', {fixture: true}), {code: 'MARKET_TIMEOUT'});
  let calls = 0;
  const stopped = createMarketTransport(async () => {calls++;}, 100, async () => {throw failure('MARKET_SCOPE_CHANGED', 'Changed');});
  await assert.rejects(stopped({host: 'market.example'}, '/renew', {}), {code: 'MARKET_SCOPE_CHANGED'});
  assert.equal(calls, 0);
});

async function bobFixture() {
  const {createBobMarketRenewal} = require('../../app/background/shakedex/bobMarketRenewal');
  const {createLockScript} = require('shakedex/src/script');
  const {SwapProof} = require('shakedex/src/swapProof');
  const Coin = require('hsd/lib/primitives/coin');
  const rules = require('hsd/lib/covenants/rules');
  const f = fixture();
  // Public key 1 synthetic coin, never broadcast or persisted in a wallet.
  const coin = new Coin({version: 1, height: 5, value: 1000000,
    address: Address.fromScript(createLockScript(Buffer.from(vector.publicKey, 'hex'))),
    hash: Buffer.from(f.scope.lockingTxHash, 'hex'), index: 0});
  coin.covenant.type = rules.types.FINALIZE;
  coin.covenant.pushHash(rules.hashName(Buffer.from(f.scope.name)));
  coin.covenant.pushU32(1); coin.covenant.push(Buffer.from(f.scope.name));
  const coinJSON = coin.getJSON('regtest');
  const swap = new SwapProof({...f.original, ...f.original.data[0], signature: null});
  await swap.sign({nodeClient: {getCoin: async () => coinJSON}}, publicTestKey);
  f.state.proof.data[0].signature = swap.signature.toString('hex');
  f.state.proof.expiresAt = Math.floor(Date.now() / 1000) + 86400;
  f.scope.transferTxHash = 'd'.repeat(64);
  const listingKey = `local/${f.scope.walletId}/${f.scope.name}/${f.scope.transferTxHash}`;
  const listing = {auction: clone(f.state.proof), nameLock: {publicKey: vector.publicKey, encryptedPrivateKey: 'encrypted-test-key'}};
  const values = new Map([[listingKey, listing]]);
  const counts = {unlock: 0, lock: 0, decrypt: 0, coordinator: 0};
  const wallet = {name: f.scope.walletId, walletSelectionGeneration: 1, rescanBackendGeneration: 1,
    getWalletInfo: async () => ({watchOnly: false}),
    recoveryAdmission: {isBusy: () => false},
    walletMutationCoordinator: {run: async work => {counts.coordinator++; return work();}},
    client: {unlock: async () => {counts.unlock++;}, lock: async () => {counts.lock++;}}};
  const node = {networkName: 'regtest', getSpvMode: async () => false,
    getInfo: async () => ({network: 'regtest', chain: {height: 10, tip: 'b'.repeat(64), progress: 1}}),
    getCoin: async () => coinJSON,
    getNameInfo: async () => ({info: {state: 'CLOSED', owner: {hash: f.scope.lockingTxHash, index: 0},
      transfer: 0, stats: {blocksUntilExpire: 100}}})};
  const options = {walletService: wallet, nodeService: node, getMarketApiHost: async () => f.scope.host,
    getMarketGeneration: () => 1, get: async key => values.get(key), put: async (key, value) => values.set(key, value),
    listingPrefix: id => `local/${id}`,
    decrypt: (cipher, password) => {assert.equal(cipher, 'encrypted-test-key'); assert.equal(password, 'password'); counts.decrypt++; return publicTestKey.toString('hex');},
    fetchImpl: async (url, opts) => {
      const result = await f.deps.request(f.scope, new URL(url).pathname, opts.body ? JSON.parse(opts.body) : null);
      return {ok: true, json: async () => result};
    }};
  const adapter = createBobMarketRenewal(options);
  return {...f, adapter, counts, wallet, node, options, listing, values};
}

test('actual Bob adapter signs only the encrypted stored key under wallet coordinator and relocks', async () => {
  const f = await bobFixture();
  const q = await f.adapter.service.prepare(f.scope);
  await f.adapter.service.renew(f.scope, q.quote.id, 'password');
  assert.deepEqual(f.counts, {unlock: 1, lock: 1, decrypt: 1, coordinator: 1});
  assert.equal(f.state.posts.length, 1);
  assert.equal(f.listing.nameLock.encryptedPrivateKey, 'encrypted-test-key');
  assert.notEqual(f.listing.auction.expiresAt, f.state.proof.expiresAt);
});
test('actual Bob adapter rejects changed local lock and a watch-only signer', async () => {
  const f = await bobFixture(); f.listing.nameLockCancel = {};
  await assert.rejects(f.adapter.service.prepare(f.scope), {code: 'MARKET_LOCK_CHANGED'});
  delete f.listing.nameLockCancel;
  const q = await f.adapter.service.prepare(f.scope);
  f.wallet.getWalletInfo = async () => ({watchOnly: true});
  await assert.rejects(f.adapter.service.renew(f.scope, q.quote.id, 'password'), {code: 'MARKET_SIGNER'});
  assert.equal(f.counts.decrypt, 0); assert.equal(f.state.posts.length, 0);
});
test('actual Bob adapter rejects wallet change during unlock before decrypting and relocks captured wallet', async () => {
  const f = await bobFixture(); const q = await f.adapter.service.prepare(f.scope);
  f.wallet.client.unlock = async () => {f.wallet.name = 'other-wallet';};
  let relocked;
  f.wallet.client.lock = async id => {relocked = id;};
  await assert.rejects(f.adapter.service.renew(f.scope, q.quote.id, 'password'), {code: 'MARKET_SCOPE_CHANGED'});
  assert.equal(relocked, f.scope.walletId); assert.equal(f.counts.decrypt, 0); assert.equal(f.state.posts.length, 0);
});
test('actual Bob adapter rejects prior wallet generations and network changes', async () => {
  const f = await bobFixture(); const scope = await f.adapter.resolveMarketScope(f.scope);
  f.wallet.walletSelectionGeneration += 2;
  await assert.rejects(f.adapter.assertMarketScope(scope), {code: 'MARKET_SCOPE_CHANGED'});
  f.node.networkName = 'main';
  await assert.rejects(f.adapter.resolveMarketScope(f.scope), {code: 'MARKET_SCOPE_CHANGED'});
});

test('desktop fixture refuses public hosts, mainnet addresses and mismatched lock keys', () => {
  const {validateFixture} = require('../../app/background/packagedAcceptance/marketRuntime');
  const f = fixture();
  const data = {network: 'regtest', host: '127.0.0.1:18000', token: 'ab'.repeat(32),
    certificate: '-----BEGIN CERTIFICATE-----\nfixture', proof: f.original,
    transferTxHash: 'cd'.repeat(32), privateKey: publicTestKey.toString('hex')};
  assert.doesNotThrow(() => validateFixture(data));
  for (const host of ['market.learnhns.com', 'localhost:18000', '127.0.0.1:99999', '127.0.0.1:18000@evil.test', '127.0.0.2:18000']) {
    assert.throws(() => validateFixture({...data, host}), /loopback/);
  }
  assert.throws(() => validateFixture({...data, network: 'main'}), /Regtest/);
  assert.throws(() => validateFixture({...data, proof: {...data.proof, paymentAddr: Address.fromHash(Buffer.alloc(20, 1)).toString('main')}}));
  assert.throws(() => validateFixture({...data, privateKey: '02'.repeat(32)}), /key mismatch/);
});
