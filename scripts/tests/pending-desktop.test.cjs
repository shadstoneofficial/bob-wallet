const test = require('node:test');
const assert = require('node:assert/strict');
process.env.NODE_BACKEND = 'js';
const secp = require('bcrypto/lib/secp256k1');
const Address = require('hsd/lib/primitives/address');
const {createLockScript} = require('shakedex/src/script');
const {validatePendingFixture} = require('../../app/background/packagedAcceptance/pendingRuntime');
const {wrapAcceptanceDbMethods} = require('../../app/background/packagedAcceptance/policy');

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
