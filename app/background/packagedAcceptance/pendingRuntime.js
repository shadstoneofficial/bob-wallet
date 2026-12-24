const assert = require('assert');
const fs = require('fs');
const path = require('path');
const https = require('https');
const crypto = require('crypto');
const secp = require('bcrypto/lib/secp256k1');
const Address = require('hsd/lib/primitives/address');
const {createLockScript} = require('shakedex/src/script');
const {createBobPendingPublication} = require('../shakedex/bobPendingPublication');
const KEY = 'acceptance-pending-publication-v1';

function validatePendingFixture(config, deps, fixture) {
  assert(process.env.BOB_PACKAGED_ACCEPTANCE_TEST === 'true'
    && process.env.BOB_PACKAGED_SMOKE_TEST !== 'true', 'Acceptance only.');
  assert(config.scenario === 'pending-publication' && config.network === 'regtest'
    && config.nodeMode === 'spv' && config.transactionMode === 'disabled'
    && config.externalTransactionNetwork === false && config.userData === deps.appUserData,
  'Fixed isolated profile required.');
  assert(deps.walletService.name === 'acceptance-primary' && deps.nodeService.networkName === 'regtest'
    && deps.walletService.node.wdb.network.type === 'regtest', 'Disposable wallet required.');
  assert(fixture.network === 'regtest' && /^127\.0\.0\.1:[0-9]{4,5}$/.test(fixture.host)
    && Number(fixture.host.split(':')[1]) <= 65535 && /^[a-f0-9]{64}$/.test(fixture.token)
    && fixture.certificate?.startsWith('-----BEGIN CERTIFICATE-----'), 'Loopback TLS fixture required.');
  const lock = fixture.nameLock;
  assert(/^[a-z0-9_-]{1,63}$/.test(lock?.name) && /^[a-f0-9]{64}$/.test(lock.transferTxHash)
    && Number.isSafeInteger(lock.transferOutputIdx) && lock.transferOutputIdx >= 0
    && /^[a-f0-9]{64}$/.test(fixture.privateKey), 'Generated transfer required.');
  const key = Buffer.from(fixture.privateKey, 'hex');
  try {assert(secp.publicKeyCreate(key).toString('hex') === lock.publicKey);} finally {key.fill(0);}
  assert(Address.fromScript(createLockScript(Buffer.from(lock.publicKey, 'hex'))).toString('regtest') === lock.lockScriptAddr);
}

async function createPendingAcceptanceRuntime(config, deps) {
  const fixture = JSON.parse(fs.readFileSync(path.join(config.userData, 'market-fixture.json'), 'utf8'));
  validatePendingFixture(config, deps, fixture);
  assert(await deps.nodeService.getSpvMode());
  const lock = fixture.nameLock;
  const reference = {walletId: 'acceptance-primary', network: 'regtest', host: fixture.host,
    name: lock.name, transferTxHash: lock.transferTxHash};
  const listingKey = `${deps.listingPrefix(reference.walletId)}/${lock.name}/${lock.transferTxHash}`;
  const state = await deps.stateDB.get(KEY) || {runs: 0, creations: 0, prohibitedWalletCalls: 0, originalHash: null};
  const persist = () => deps.stateDB.put(KEY, state);
  const digest = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
  const agent = new https.Agent({ca: fixture.certificate, keepAlive: false});
  const routes = new Set(['/api/v2/hsd/status', `/api/v2/names/${lock.name}/status`,
    `/api/v2/coin/${lock.transferTxHash}/${lock.transferOutputIdx}`, `/api/v2/tx/${lock.transferTxHash}/status`,
    '/api/v2/pending-listings']);
  let reads = 0;
  let manualRetryCalls = 0;
  const observedWallet = new Proxy(deps.walletService, {get(target, key) {
    if (key === 'client') return new Proxy(target.client, {get(client, method) {
      if (/^(unlock|sign|send)/.test(String(method))) return async () => {
        state.prohibitedWalletCalls++; await persist(); throw Error('Publisher accessed wallet authorization.');
      };
      const value = client[method]; return typeof value === 'function' ? value.bind(client) : value;
    }});
    const value = target[key]; return typeof value === 'function' ? value.bind(target) : value;
  }});
  const publisher = createBobPendingPublication({...deps, walletService: observedWallet, disabled: false,
    getMarketApiHost: async () => fixture.host, getMarketGeneration: () => 0,
    fetchImpl: (url, options) => {
      const parsed = new URL(url);
      assert(parsed.origin === `https://${fixture.host}` && routes.has(parsed.pathname)
        && !parsed.search && !parsed.hash, 'Non-fixture request refused.');
      assert(options.method === (parsed.pathname === '/api/v2/pending-listings' ? 'POST' : 'GET'));
      if (options.method === 'GET') reads++;
      return require('node-fetch')(url, {...options, agent,
        headers: {...options.headers, Authorization: `Bearer ${fixture.token}`}});
    },
  });
  return {
    publisher: {
      ...publisher,
      retry(ref) {
        manualRetryCalls++;
        return publisher.retry(ref);
      },
    },
    create: () => publisher.exclusive(async () => {
      if (await deps.get(listingKey)) return;
      assert(state.creations === 0, 'Never recreate the transfer.');
      const item = {nameLock: {...lock, encryptedPrivateKey: require('../../utils/encrypt').encrypt(fixture.privateKey, config.fixturePassphrase)},
        params: {mode: 'fixed', price: 2000000}, privateProofs: [{fixtureNote: 'preserve-original'}]};
      const stored = await publisher.saveTransfer(await publisher.capture(), item);
      state.creations++; state.originalHash = digest(stored); await persist();
    }),
    async beginDesktopRun() {state.runs++; await persist(); return state.runs;},
    async describe() {
      const listing = await deps.get(listingKey);
      return {reference, created: !!listing, runs: state.runs, creations: state.creations, prohibitedWalletCalls: state.prohibitedWalletCalls, reads,
        manualRetryCalls,
        originalListingPreserved: !!listing && digest(listing) === state.originalHash,
        publication: listing ? await publisher.state(reference) : null};
    },
    async close() {await publisher.stop(); agent.destroy();},
  };
}
module.exports = {createPendingAcceptanceRuntime, validatePendingFixture};
