const test = require('node:test');
const assert = require('node:assert/strict');
process.env.NODE_BACKEND = 'js';
const secp = require('bcrypto/lib/secp256k1');
const Address = require('hsd/lib/primitives/address');
const {createLockScript} = require('shakedex/src/script');
const {validatePendingFixture, createPendingAcceptanceRuntime} = require('../../app/background/packagedAcceptance/pendingRuntime');
const {wrapAcceptanceDbMethods} = require('../../app/background/packagedAcceptance/policy');
const {capturePendingFrame, runPendingDesktop} = require('../../app/background/packagedAcceptance/pendingDesktopDriver');
const {observedStatus} = require('../lib/pending-screenshots.cjs');

function mockContents(frames) {
  return {
    throttled: true,
    getBackgroundThrottling() {return this.throttled;},
    setBackgroundThrottling(value) {this.throttled = value;},
    isDestroyed: () => false,
    invalidate() {},
    executeJavaScript: async () => 'ready',
    async capturePage() {
      assert.equal(this.throttled, false);
      const frame = frames.shift();
      return {isEmpty: () => !frame, toPNG: () => Buffer.from(frame)};
    },
  };
}

test('desktop capture requires stable frames distinct from the prior run and restores throttling', async () => {
  const frames = ['retry', 'retry', null, 'published', 'published'];
  const contents = mockContents(frames);
  const trace = [];
  const hash = require('node:crypto').createHash('sha256').update('retry').digest('hex');
  const png = await capturePendingFrame(contents, 'accepted', trace, hash);
  assert.equal(png.toString(), 'published');
  assert(contents.throttled && trace[0].stale && trace[1].stale && trace[2].empty);
  assert.equal(trace[3].sha256, trace[4].sha256);
  frames.push('waiting', 'retry', 'waiting', 'retry', 'waiting');
  await assert.rejects(capturePendingFrame(contents, 'retry'), /stable screenshot/);
  assert(contents.throttled);
  contents.throttled = false;
  contents.executeJavaScript = async () => 'paint-timeout';
  await assert.rejects(capturePendingFrame(contents, 'accepted'), /stable screenshot/);
  assert.equal(contents.throttled, false);
});

test('a failed acceptance capture does not skip the duplicate suppression check', async t => {
  const fs = require('node:fs');
  const path = require('node:path');
  const userData = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'bob-capture-'));
  t.after(() => fs.rmSync(userData, {recursive: true, force: true}));
  const contents = mockContents([]);
  contents.executeJavaScript = async code => {
    if (code.includes('requestAnimationFrame')) return 'paint-timeout';
    if (code.includes('login_password_input')) return false;
    if (code.includes('innerText')) return 'Pending notice accepted by';
    return true;
  };
  let quit = false;
  let reads = 0;
  const market = {
    beginDesktopRun: async () => 3,
    describe: async () => {
      reads++;
      return {creations: 1, prohibitedWalletCalls: 0, manualRetryCalls: 0, originalListingPreserved: true,
        publication: {status: 'published', attempts: 2}};
    },
  };
  t.mock.timers.enable({apis: ['setTimeout']});
  const task = runPendingDesktop({config: {userData, marketAutomation: true, scenario: 'pending-publication'},
    window: {webContents: contents, isVisible: () => false}, market, app: {quit() {quit = true;}}});
  await new Promise(resolve => setImmediate(resolve));
  assert(!quit && reads === 1);
  t.mock.timers.tick(64999);
  await new Promise(resolve => setImmediate(resolve));
  assert(!quit && reads === 1);
  t.mock.timers.tick(1);
  await task;
  assert(quit && reads === 2 && contents.throttled);
  const result = JSON.parse(fs.readFileSync(path.join(userData, 'pending-desktop-result-3.json')));
  assert(!result.ok && result.functionalPassed && !result.visual.captured && result.visual.error);
  assert.equal(result.visual.attempts.length, 5);
  assert(result.visual.attempts.every(entry => entry.ready === 'paint-timeout'));
  assert(!fs.readdirSync(userData).some(name => name.endsWith('.png')));
});

test('visual check identifies the notice independently of filenames, including stale or ambiguous text', () => {
  const en = require('../../locales/en.json');
  const waiting = en.pendingNotice_waiting;
  const retry = en.pendingNotice_retry.replace('retries are', 'retries\nare');
  assert.deepEqual([waiting, waiting, retry].map(observedStatus), ['waiting', 'waiting', 'retry']);
  assert.deepEqual([waiting, retry, en.pendingNotice_published].map(observedStatus), ['waiting', 'retry', 'accepted']);
  assert.equal(observedStatus(''), 'unverified');
  assert.equal(observedStatus(retry + ' ' + en.pendingNotice_published), 'unverified');
});

test('pending desktop admission rejects normal mode, wrong profile/network/wallet, public hosts and mismatched generated keys', () => {
  const before = process.env.BOB_PACKAGED_ACCEPTANCE_TEST;
  const key = secp.privateKeyGenerate();
  const publicKey = secp.publicKeyCreate(key);
  const config = {scenario: 'pending-publication', network: 'regtest', nodeMode: 'spv',
    transactionMode: 'disabled', externalTransactionNetwork: false, userData: '/isolated'};
  const deps = {appUserData: '/isolated', walletService: {name: 'acceptance-primary', node: {wdb: {network: {type: 'regtest'}}}},
    nodeService: {networkName: 'regtest'}};
  const fixture = {network: 'regtest', host: '127.0.0.1:12345', token: 'a'.repeat(64),
    certificate: '-----BEGIN CERTIFICATE-----', privateKey: key.toString('hex'),
    nameLock: {name: 'fixture', transferTxHash: 'b'.repeat(64), transferOutputIdx: 0,
      publicKey: publicKey.toString('hex'), lockScriptAddr: Address.fromScript(createLockScript(publicKey)).toString('regtest')}};
  const check = (c = config, d = deps, f = fixture) => validatePendingFixture(c, d, f);
  try {
    delete process.env.BOB_PACKAGED_ACCEPTANCE_TEST;
    assert.throws(() => check(), /Acceptance only/);
    process.env.BOB_PACKAGED_ACCEPTANCE_TEST = 'true'; check();
    for (const change of [{scenario: 'multiwallet'}, {network: 'main'}, {nodeMode: 'full'},
      {transactionMode: 'enabled'}, {externalTransactionNetwork: true}, {userData: '/normal'}]) {
      assert.throws(() => check({...config, ...change}));
    }
    assert.throws(() => check(config, {...deps, nodeService: {networkName: 'main'}}));
    for (const host of ['market.learnhns.com', '127.0.0.1.evil:12345', '127.0.0.1:65536', 'user@127.0.0.1:12345']) {
      assert.throws(() => check(config, deps, {...fixture, host}));
    }
    assert.throws(() => check(config, deps, {...fixture, privateKey: '1'.repeat(64)}));
    assert.throws(() => check(config, deps, {...fixture, token: ''}));
  } finally {
    key.fill(0);
    if (before === undefined) delete process.env.BOB_PACKAGED_ACCEPTANCE_TEST;
    else process.env.BOB_PACKAGED_ACCEPTANCE_TEST = before;
  }
});

test('renderer cannot reset the durable pending acceptance counters', async () => {
  const db = wrapAcceptanceDbMethods({put: () => assert.fail(), del: () => assert.fail()}, true);
  await assert.rejects(db.put('acceptance-pending-publication-v1', {}), /blocked/);
  await assert.rejects(db.del('acceptance-pending-publication-v1'), /blocked/);
});

test('desktop evidence catches a listing lost after restart and a manual retry attempt', async t => {
  const fs = require('node:fs');
  const path = require('node:path');
  const userData = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'pending-evidence-'));
  const before = process.env.BOB_PACKAGED_ACCEPTANCE_TEST;
  const key = secp.privateKeyGenerate();
  t.after(() => {
    key.fill(0);
    fs.rmSync(userData, {recursive: true, force: true});
    if (before === undefined) delete process.env.BOB_PACKAGED_ACCEPTANCE_TEST;
    else process.env.BOB_PACKAGED_ACCEPTANCE_TEST = before;
  });
  process.env.BOB_PACKAGED_ACCEPTANCE_TEST = 'true';
  const publicKey = secp.publicKeyCreate(key);
  const nameLock = {name: 'fixture', transferTxHash: 'a'.repeat(64), transferOutputIdx: 0,
    publicKey: publicKey.toString('hex'), lockScriptAddr: Address.fromScript(createLockScript(publicKey)).toString('regtest')};
  fs.writeFileSync(path.join(userData, 'market-fixture.json'), JSON.stringify({
    network: 'regtest', host: '127.0.0.1:12345', token: 'b'.repeat(64),
    certificate: '-----BEGIN CERTIFICATE-----', privateKey: key.toString('hex'), nameLock,
  }), {mode: 0o600});
  const stored = {nameLock, params: {price: 10}};
  const originalHash = require('node:crypto').createHash('sha256').update(JSON.stringify(stored)).digest('hex');
  let listing = stored;
  const runtime = await createPendingAcceptanceRuntime({
    scenario: 'pending-publication', network: 'regtest', nodeMode: 'spv', transactionMode: 'disabled',
    externalTransactionNetwork: false, userData,
  }, {
    appUserData: userData, listingPrefix: () => 'listings',
    walletService: {name: 'acceptance-primary', client: {}, recoveryAdmission: {isBusy: () => false},
      node: {wdb: {network: {type: 'regtest'}}}},
    nodeService: {networkName: 'regtest', getSpvMode: async () => true},
    stateDB: {get: async () => ({creations: 1, originalHash})},
    get: async id => id.startsWith('listings/') ? listing : null,
  });
  t.after(() => runtime.close());
  assert.equal((await runtime.describe()).originalListingPreserved, true);
  listing = null;
  assert.equal((await runtime.describe()).originalListingPreserved, false);
  assert.equal((await runtime.describe()).manualRetryCalls, 0);
  await assert.rejects(runtime.publisher.retry(null), /Invalid pending listing reference/);
  assert.equal((await runtime.describe()).manualRetryCalls, 1);
});
