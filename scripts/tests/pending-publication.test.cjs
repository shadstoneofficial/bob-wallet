const test = require('node:test');
const assert = require('node:assert/strict');
process.env.NODE_BACKEND = 'js';
const {createPendingPublisher, createPublicationTransport, newJob, jobKey, rateKey,
  HOST_INTERVAL, MAX_AGE, MAX_ATTEMPTS} = require('../../app/background/shakedex/pendingPublication');
const {confirmPendingTransfer} = require('../../app/background/shakedex/pendingPublicationChain');
const Address = require('hsd/lib/primitives/address');
const rules = require('hsd/lib/covenants/rules');
const {createLockScript} = require('shakedex/src/script');
const publicKey = require('./fixtures/listing-renewal-v1.json').publicKey;
const clone = x => x == null ? x : JSON.parse(JSON.stringify(x));
const defer = () => {let resolve; const promise = new Promise(r => {resolve = r;}); return {promise, resolve};};

function fixture() {
  const state = {now: 1800000000000, generation: 0, eligibility: {status: 'waiting'}, posts: []};
  const scope = {walletId: 'synthetic', network: 'regtest', host: 'market.example', name: 'publication-fixture', transferTxHash: 'a'.repeat(64)};
  const item = {nameLock: {name: scope.name, transferTxHash: scope.transferTxHash,
    publicKey, lockScriptAddr: clone(Address.fromScript(createLockScript(Buffer.from(publicKey, 'hex')))), encryptedPrivateKey: 'untouched'},
  params: {mode: 'fixed', price: 2000000}, privateProofs: [{original: true}]};
  const records = new Map([[jobKey(scope), newJob(scope, item, state.now)]]);
  const deps = {now: () => state.now, capture: async () => ({...scope, generation: state.generation}),
    assertCurrent: async s => {if (s.generation !== state.generation) throw Object.assign(Error('scope'), {code: 'PUBLICATION_SCOPE_CHANGED'});},
    listing: async () => clone(item), list: async prefix => [...records].filter(([k]) => k.startsWith(prefix)).map(([, v]) => clone(v)),
    load: async key => clone(records.get(key)), save: async (key, value) => records.set(key, clone(value)),
    saveBatch: async entries => {for (const [key, value] of entries) records.set(key, clone(value));},
    confirm: async () => clone(state.eligibility),
    publish: async (s, payload) => {state.posts.push(JSON.stringify(payload));
      return {success: true, pending: {...payload, status: 'pending-submitted'}};},
  };
  let worker = createPendingPublisher(deps);
  return {state, scope, item, records, deps, get worker() {return worker;},
    job: () => records.get(jobKey(scope)), restart() {worker = createPendingPublisher(deps);},
    confirmed() {state.eligibility = {status: 'confirmed', outputIndex: 2};},
    advance() {state.now = Math.max(state.now + HOST_INTERVAL, this.job().nextAttemptAt, this.job().nextCheckAt);}};
}

test('confirmation polling never consumes a publication attempt; restart publishes exactly the stored transfer', async () => {
  const f = fixture(); const original = clone(f.item);
  await f.worker.sweep(); f.advance(); await f.worker.sweep();
  assert.equal(f.job().attempts, 0); assert.equal(f.state.posts.length, 0);
  f.restart(); f.confirmed(); f.advance(); await f.worker.sweep();
  assert.equal(f.job().status, 'published'); assert.equal(f.job().attempts, 1);
  assert.deepEqual(JSON.parse(f.state.posts[0]), {name: f.scope.name, network: 'regtest', transferTxHash: f.scope.transferTxHash, transferOutputIdx: 2});
  f.restart(); f.advance(); await f.worker.sweep(); assert.equal(f.state.posts.length, 1);
  assert.deepEqual(f.item, original, 'keys, parameters and private proofs are unchanged');
});

test('lost accepted response replays identical bytes after restart and backoff', async () => {
  const f = fixture(); f.confirmed(); const publish = f.deps.publish;
  f.deps.publish = async (...args) => {await publish(...args); throw Error('lost response');};
  await f.worker.sweep(); assert.equal(f.job().status, 'retry');
  f.restart(); f.deps.publish = publish;
  await f.worker.sweep(); assert.equal(f.state.posts.length, 1);
  f.advance(); await f.worker.sweep();
  assert.equal(f.job().status, 'published'); assert.equal(f.state.posts.length, 2);
  assert.equal(f.state.posts[0], f.state.posts[1]);
});

test('429 Retry-After survives restart and manual retry; one host budget covers other listings', async () => {
  const f = fixture(); f.confirmed(); const until = f.state.now + 7200000;
  f.deps.publish = async () => {throw Object.assign(Error('limited'), {status: 429, retryAt: until});};
  await f.worker.sweep(); assert.equal(f.job().nextAttemptAt, until);
  assert.equal(f.records.get(rateKey(f.scope)).nextAttemptAt, until);
  f.restart(); await f.worker.retry({...f.scope, generation: 0});
  assert.equal(f.job().attempts, 1); assert.equal(f.job().nextAttemptAt, until);
  f.state.now = until - 1; await f.worker.sweep(); assert.equal(f.job().attempts, 1);
});

test('Retry-After from confirmation reads pauses checks and publication across restart', async () => {
  const f = fixture(); let checks = 0;
  f.deps.confirm = async () => {checks++; throw Object.assign(Error('limited'), {status: 429, retryAt: f.state.now + 3600000});};
  await f.worker.sweep(); f.restart(); f.state.now += 120000; await f.worker.sweep();
  assert.equal(checks, 1); assert.equal(f.job().attempts, 0); assert.equal(f.state.posts.length, 0);
});

test('shared host budget serializes multiple listings and survives process recreation', async () => {
  const f = fixture(); f.confirmed();
  const other = {...f.scope, name: 'other-fixture', transferTxHash: 'b'.repeat(64)};
  const second = {...clone(f.item), nameLock: {...clone(f.item.nameLock), name: other.name, transferTxHash: other.transferTxHash}};
  f.records.set(jobKey(other), newJob(other, second, f.state.now));
  f.deps.listing = async s => clone(s.name === other.name ? second : f.item);
  await f.worker.sweep(); assert.equal(f.state.posts.length, 1);
  f.restart(); await f.worker.sweep(); assert.equal(f.state.posts.length, 1);
  f.advance(); await f.worker.sweep(); assert.equal(f.state.posts.length, 2);
});

test('six failed POSTs or seven days stop automatic work without erasing recovery data', async () => {
  const f = fixture(); f.confirmed(); f.deps.publish = async () => {throw Object.assign(Error('offline'), {status: 503});};
  for (let i = 0; i < MAX_ATTEMPTS; i++) {f.advance(); await f.worker.sweep(); f.restart();}
  assert.equal(f.job().attempts, MAX_ATTEMPTS); assert.equal(f.job().status, 'exhausted');
  f.advance(); await f.worker.sweep(); assert.equal(f.job().attempts, MAX_ATTEMPTS);
  await f.worker.retry({...f.scope, generation: 0}); assert.equal(f.job().attempts, 0);
  const g = fixture(); g.state.now += MAX_AGE; await g.worker.sweep();
  assert.equal(g.job().status, 'exhausted'); assert.equal(g.job().attempts, 0);
});

test('permanent rejection stops; conflicts and unavailable verification back off', async () => {
  for (const status of [400, 401, 403, 404, 409, 408, 429, 503]) {
    const f = fixture(); f.confirmed(); f.deps.publish = async () => {throw Object.assign(Error('failure'), {status});};
    await f.worker.sweep();
    assert.equal(f.job().status, [400, 401, 403, 404].includes(status) ? 'rejected' : 'retry');
  }
  const f = fixture(); f.deps.confirm = async () => {throw Error('unsynced');};
  await f.worker.sweep(); assert.equal(f.job().attempts, 0); assert.equal(f.job().status, 'waiting');
});

test('cancellation, finalization, proof publication and missing listings stop queued work', async () => {
  for (const flag of ['nameLockCancel', 'cancelFinalize', 'finalizeLock', 'auction', 'marketSubmission']) {
    const f = fixture(); f.confirmed(); f.item[flag] = {record: 'preserved'};
    await f.worker.sweep(); assert.equal(f.job().status, 'stopped'); assert.equal(f.state.posts.length, 0);
  }
  const f = fixture(); f.deps.listing = async () => null; await f.worker.sweep(); assert.equal(f.job().status, 'stopped');
});

test('late local cancellation and wallet A-B-A changes prevent a POST', async () => {
  const f = fixture(); f.deps.confirm = async () => {f.item.nameLockCancel = {}; return {status: 'confirmed', outputIndex: 2};};
  await f.worker.sweep(); assert.equal(f.state.posts.length, 0);
  const g = fixture(); g.deps.confirm = async () => {g.state.generation += 2; return {status: 'confirmed', outputIndex: 2};};
  await assert.rejects(g.worker.sweep(), {code: 'PUBLICATION_SCOPE_CHANGED'}); assert.equal(g.state.posts.length, 0);
});

test('scope switches pause stored work; late acknowledgements only update the original job', async () => {
  const f = fixture(); f.confirmed();
  for (const change of [{walletId: 'other'}, {network: 'main'}, {host: 'other.example'}]) {
    f.deps.capture = async () => ({...f.scope, ...change, generation: 0}); await f.worker.sweep();
    assert.equal(f.state.posts.length, 0);
  }
  f.deps.capture = async () => ({...f.scope, generation: f.state.generation});
  const publish = f.deps.publish; f.deps.publish = async (...args) => {const r = await publish(...args); f.state.generation++; return r;};
  await f.worker.sweep(); assert.equal(f.job().status, 'published');
  assert.equal([...f.records.keys()].filter(k => k.includes('/v1/')).length, 1);
});

test('attempt reservation failure prevents transport, and concurrent sweeps cannot duplicate it', async () => {
  const f = fixture(); f.confirmed(); f.deps.saveBatch = async () => {throw Error('disk full');};
  await assert.rejects(f.worker.sweep(), /disk full/); assert.equal(f.state.posts.length, 0);
  const g = fixture(); g.confirmed(); await Promise.all([g.worker.sweep(), g.worker.sweep(), g.worker.sweep()]);
  assert.equal(g.state.posts.length, 1);
});

test('listing operations share admission with an in-flight publication', async () => {
  const f = fixture(); f.confirmed(); const gate = defer(); const publish = f.deps.publish;
  const started = defer();
  f.deps.publish = async (...args) => {started.resolve(); await gate.promise; return publish(...args);};
  const sweep = f.worker.sweep(); await started.promise; let changed = false;
  const op = f.worker.exclusive(() => {changed = true;});
  await new Promise(r => setImmediate(r)); assert.equal(changed, false);
  gate.resolve(); await Promise.all([sweep, op]); assert.equal(changed, true);
});

test('mismatched acknowledgements are never marked published; terminal replay is not revived', async () => {
  for (const patch of [{name: 'other'}, {network: 'main'}, {transferOutputIdx: 10}, {transferTxHash: 'b'.repeat(64)}, {status: 'unknown'}]) {
    const f = fixture(); f.confirmed(); f.deps.publish = async (_, p) => ({success: true, pending: {...p, status: 'pending-submitted', ...patch}});
    await f.worker.sweep(); assert.equal(f.job().status, 'retry');
  }
  const f = fixture(); f.confirmed(); f.deps.publish = async (_, p) => ({success: true, replayed: true, pending: {...p, status: 'expired'}});
  await f.worker.sweep(); assert.equal(f.job().status, 'stopped');
});

function chainFixture() {
  const f = fixture(); const snapshot = {network: 'regtest', chain: {height: 100, tip: 'f'.repeat(64), progress: 1}};
  const target = Address.fromScript(createLockScript(Buffer.from(publicKey, 'hex')));
  const name = {info: {owner: {hash: f.scope.transferTxHash, index: 2}, state: 'CLOSED', transfer: 90, stats: {blocksUntilExpire: 1000}}};
  const coin = {hash: f.scope.transferTxHash, index: 2, height: 90, covenant: {type: 9,
    items: [rules.hashName(Buffer.from(f.scope.name)).toString('hex'), '00000000', '00', target.hash.toString('hex')]}};
  const tx = {hash: f.scope.transferTxHash, height: -1};
  const source = {snapshot: async () => clone(snapshot), name: async () => clone(name), coin: async () => clone(coin), transfer: async () => clone(tx)};
  return {...f, snapshot, name, coin, tx, source, check: () => confirmPendingTransfer(f.scope, f.item, source)};
}

test('chain checks confirmed ownership, covenant, lock target, network and a stable tip', async () => {
  const f = chainFixture(); assert.deepEqual(await f.check(), {status: 'confirmed', outputIndex: 2});
  for (const mutate of [f => {f.coin.height = -1;}, f => {f.coin.height = 101;}, f => {f.coin.covenant.type = 10;},
    f => {f.coin.covenant.items[0] = 'b'.repeat(64);}, f => {f.coin.hash = 'c'.repeat(64);}, f => {f.name.info.transfer = 0;}]) {
    const g = chainFixture(); mutate(g); assert.notEqual((await g.check()).status, 'confirmed');
  }
  const g = chainFixture(); g.coin.covenant.items[3] = 'bb'.repeat(32); assert.equal((await g.check()).status, 'ended');
  const h = chainFixture(); h.snapshot.network = 'main'; await assert.rejects(h.check(), /synced node/);
  const j = chainFixture(); j.snapshot.chain.progress = 0.5; await assert.rejects(j.check(), /synced node/);
  const k = chainFixture(); let calls = 0; k.source.snapshot = async () => ({...k.snapshot, chain: {...k.snapshot.chain, tip: (calls++ ? 'a' : 'f').repeat(64)}});
  await assert.rejects(k.check(), /chain changed/);
});

test('unconfirmed/reorged transfer waits; confirmed spent transfer and registration expiry stop', async () => {
  const f = chainFixture(); f.name.info.owner.hash = 'b'.repeat(64);
  assert.equal((await f.check()).status, 'waiting');
  f.tx.height = 80; assert.equal((await f.check()).status, 'ended');
  const g = chainFixture(); g.name.info.stats.blocksUntilExpire = 0; assert.equal((await g.check()).status, 'ended');
});

test('transport preserves HTML errors/HTTP-date delays, disables redirects and aborts stalled requests', async () => {
  const now = 1800000000000; let options;
  for (const retry of ['7200', new Date(now + 7200000).toUTCString()]) {
    const request = createPublicationTransport(async (_, opts) => {options = opts; return {ok: false, status: 429,
      headers: {get: () => retry}, json: async () => {throw Error('HTML');}};}, async () => {}, () => now);
    await assert.rejects(request({host: 'example.invalid'}, '/api/v2/pending-listings', {name: 'fixture'}), e => e.status === 429 && e.retryAt === now + 7200000);
    assert.equal(options.redirect, 'error'); assert.equal(options.size, 1024 * 1024);
  }
  const request = createPublicationTransport(async (_, opts) => new Promise((_, reject) => {
    opts.signal.addEventListener('abort', () => reject(Error('aborted')));
  }), async () => {}, () => now, 10);
  await assert.rejects(request({host: 'example.invalid'}, '/'), /aborted/);
});
