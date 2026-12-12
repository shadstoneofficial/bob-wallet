// Fixed disposable scenario only. The ordinary Shakedex renewal method remains
// denied by acceptance policy; this adapter cannot address a public host or key.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const https = require('https');
const secp = require('bcrypto/lib/secp256k1');
const Address = require('hsd/lib/primitives/address');
const {createBobMarketRenewal} = require('../shakedex/bobMarketRenewal');
const {getScenarioDefinition} = require('./scenarios');
const STATE_KEY = 'acceptance-market-renewal-v1';

function validateFixture(data) {
  assert(data?.network === 'regtest', 'Regtest fixture required.');
  assert(/^127\.0\.0\.1:[0-9]{4,5}$/.test(data.host) && Number(data.host.split(':')[1]) <= 65535,
    'Only a loopback fixture market is permitted.');
  assert(/^[a-f0-9]{64}$/.test(data.token), 'Fixture token required.');
  assert(data.certificate?.startsWith('-----BEGIN CERTIFICATE-----'), 'Fixture TLS certificate required.');
  assert(data.proof && /^[a-z0-9_-]{1,63}$/.test(data.proof.name), 'Fixed fixture name required.');
  assert(/^[a-f0-9]{64}$/.test(data.transferTxHash), 'Generated transfer transaction required.');
  Address.fromString(data.proof.paymentAddr, 'regtest');
  assert(/^[a-f0-9]{64}$/.test(data.privateKey), 'Generated lock key required.');
  const key = Buffer.from(data.privateKey, 'hex');
  try {assert(secp.publicKeyCreate(key).toString('hex') === data.proof.publicKey, 'Fixture lock key mismatch.');}
  finally {key.fill(0);}
  return data;
}

async function createMarketAcceptanceRuntime(config, services) {
  const definition = getScenarioDefinition(config.scenario);
  assert(definition?.fixtureType === 'market-renewal' && config.network === 'regtest'
    && config.transactionMode === 'disabled' && config.externalTransactionNetwork === false,
  'A validated, fixed market scenario is required.');
  const wallet = services.wallet.service;
  const node = services.node.service;
  assert(wallet.name === 'acceptance-primary' && node.networkName === 'regtest'
    && wallet.node.wdb.network.type === 'regtest' && await node.getSpvMode(), 'Disposable SPV wallet required.');
  const fixture = validateFixture(JSON.parse(fs.readFileSync(path.join(config.userData, 'market-fixture.json'), 'utf8')));
  const {encrypt, decrypt} = require('../../utils/encrypt');
  const proof = fixture.proof;
  const reference = {walletId: 'acceptance-primary', network: 'regtest', host: fixture.host,
    name: proof.name, transferTxHash: fixture.transferTxHash,
    lockingTxHash: proof.lockingTxHash, lockingOutputIdx: proof.lockingOutputIdx, publicKey: proof.publicKey};
  const prefix = id => `exchange/listings/${id}`;
  const listingKey = `${prefix(reference.walletId)}/${reference.name}/${reference.transferTxHash}`;
  const seedListing = {
    nameLock: {name: proof.name, transferTxHash: reference.transferTxHash,
      publicKey: proof.publicKey, encryptedPrivateKey: encrypt(fixture.privateKey, config.fixturePassphrase)},
    auction: proof,
    privateProofs: [{auction: {...proof, expiresAt: proof.expiresAt + 123}}],
  };
  const existing = await services.shakedex.get(listingKey);
  if (!existing) await services.shakedex.put(listingKey, seedListing);
  else assert(JSON.stringify(existing) === JSON.stringify(seedListing), 'Original fixture proofs changed across restart.');
  // The seed is disposable test material; it never enters the renderer or logs.
  delete fixture.privateKey;
  const originalListing = JSON.stringify(await services.shakedex.get(listingKey));
  const state = await services.db.get(STATE_KEY) || {decryptions: 0, unlocks: 0, desktopRuns: 0};
  const persist = () => services.db.put(STATE_KEY, state);
  const agent = new https.Agent({ca: fixture.certificate, keepAlive: false});
  const routes = new Set([`/listing/${proof.name}/proof.json`, '/api/v2/hsd/status',
    `/api/v2/coin/${proof.lockingTxHash}/${proof.lockingOutputIdx}`, `/api/v2/names/${proof.name}/status`,
    `/api/v2/listings/${proof.name}/renew`]);
  const fetchImpl = (url, options) => {
    const parsed = new URL(url);
    assert(parsed.origin === `https://${fixture.host}` && routes.has(parsed.pathname)
      && !parsed.search && !parsed.hash, 'Non-fixture transport refused.');
    return require('node-fetch')(url, {...options, agent,
      headers: {...options.headers, Authorization: `Bearer ${fixture.token}`}});
  };
  const scopedWallet = new Proxy(wallet, {get(target, property) {
    if (property === 'client') {
      const client = target.client;
      return {unlock: async (...args) => {state.unlocks++; await persist(); return client.unlock(...args);},
        lock: (...args) => client.lock(...args)};
    }
    const value = target[property];
    return typeof value === 'function' ? value.bind(target) : value;
  }});
  const adapter = createBobMarketRenewal({walletService: scopedWallet, nodeService: node,
    getMarketApiHost: async () => fixture.host, getMarketGeneration: () => 0,
    get: services.shakedex.get, put: services.shakedex.put, listingPrefix: prefix,
    decrypt: (...args) => {state.decryptions++; return decrypt(...args);}, fetchImpl});
  const guarded = operation => async (ref, ...args) => {
    if (typeof args[args.length - 1] === 'function') args.pop();
    assert(ref && Object.keys(reference).every(key => ref[key] === reference[key]), 'Fixed fixture listing required.');
    try {return await operation(ref, ...args);} finally {await persist();}
  };
  const methods = {
    getListingMarketState: guarded(adapter.service.state), prepareMarketRenewal: guarded(adapter.service.prepare),
    renewMarketListing: guarded(adapter.service.renew), downloadMarketProof: guarded(adapter.service.download),
  };
  methods.renewMarketListing.suppressLogging = true;
  return {
    methods,
    async beginDesktopRun() {state.desktopRuns++; await persist(); return state.desktopRuns;},
    async describe() {
      return {reference, mode: definition.marketMode, originalExpiry: proof.expiresAt, ...state,
        originalProofsPreserved: JSON.stringify(await services.shakedex.get(listingKey)) === originalListing};
    },
    close() {agent.destroy();},
  };
}
module.exports = {createMarketAcceptanceRuntime, validateFixture};
