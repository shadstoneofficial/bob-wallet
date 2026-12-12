// No Electron singleton or wallet files: dependencies are supplied by the backend.
const crypto = require('crypto');
const secp256k1 = require('bcrypto/lib/secp256k1');
const Address = require('hsd/lib/primitives/address');

const YEAR = 365 * 86400;
const QUOTE_TTL = 5 * 60000;
const MAX_AGE = 5 * 60000;
function failure(code, message) { return Object.assign(new Error(message), {code}); }
function requireThat(ok, message, code = 'MARKET_INVALID') {
  if (!ok) throw failure(code, message);
}
function renewalMessage(r) {
  requireThat(['main', 'testnet', 'regtest', 'simnet'].includes(r.network)
    && /^[a-z0-9_-]{1,63}$/.test(r.name)
    && /^[a-f0-9]{64}$/.test(r.lockingTxHash)
    && Number.isSafeInteger(r.lockingOutputIdx) && r.lockingOutputIdx >= 0 && r.lockingOutputIdx <= 0xffffffff
    && Number.isSafeInteger(r.previousExpiresAt) && r.previousExpiresAt > 0
    && Number.isSafeInteger(r.expiresAt) && r.expiresAt > r.previousExpiresAt,
  'Invalid market renewal fields.');
  return ['LearnHNS Market listing renewal v1', r.network, r.name, r.lockingTxHash,
    r.lockingOutputIdx, r.previousExpiresAt, r.expiresAt].join('\n');
}
function renewalDigest(r) { return crypto.createHash('sha256').update(renewalMessage(r), 'ascii').digest(); }
function scopeKey(s) {
  return 'exchange/market-v1/' + [s.walletId, s.network, s.host, s.name,
    s.lockingTxHash, s.lockingOutputIdx, s.publicKey].map(v => encodeURIComponent(String(v))).join('/');
}
function terms(proof) {
  return JSON.stringify([proof.name, proof.lockingTxHash, proof.lockingOutputIdx,
    proof.publicKey, proof.paymentAddr, proof.feeAddr || null, proof.data]);
}
function validateProof(proof, s) {
  requireThat(proof && proof.name === s.name && proof.lockingTxHash === s.lockingTxHash
    && proof.lockingOutputIdx === s.lockingOutputIdx && proof.publicKey === s.publicKey,
  'The market proof belongs to a different listing lock or key.', 'MARKET_LOCK_CHANGED');
  requireThat(proof.expiresAt == null || (Number.isSafeInteger(proof.expiresAt) && proof.expiresAt > 0),
    'The market returned an invalid expiry.');
  requireThat(Array.isArray(proof.data) && proof.data.length === 1
    && Number.isSafeInteger(proof.data[0].price) && proof.data[0].price > 0,
  'Only a fixed-price market proof can be renewed.');
  try { Address.fromString(proof.paymentAddr, s.network); }
  catch (_) { throw failure('MARKET_NETWORK', 'The market proof belongs to a different network.'); }
  return proof;
}

// Every operation is serialized per persisted scope. Wallet generations are only
// admission checks, never storage keys, so a restart can recover a pending request.
function createMarketRenewal(deps) {
  const busy = new Set();
  const quotes = new Map();
  const now = deps.now || Date.now;
  async function run(reference, fn) {
    const s = await deps.resolve(reference);
    const key = scopeKey(s);
    requireThat(!busy.has(key), 'A market operation for this listing is already running.', 'MARKET_BUSY');
    busy.add(key);
    try {
      await deps.assertCurrent(s);
      return await fn(s, key);
    } finally { busy.delete(key); }
  }
  const load = async key => (await deps.load(key)) || {};
  function view(record) {
    // Never return a pending signature or private wallet data to the renderer.
    return {status: record.status || 'unknown', expiresAt: record.expiresAt ?? null,
      checkedAt: record.checkedAt || null, attemptedAt: record.attemptedAt || null,
      error: record.error || '', pending: !!record.pending,
      retryAfter: record.retryAfter || null, price: record.proof?.data?.[0]?.price ?? null,
      stale: !record.checkedAt || now() - record.checkedAt > MAX_AGE};
  }
  async function refresh(s, key) {
    const record = await load(key);
    try {
      const proof = validateProof(await deps.request(s, `/listing/${s.name}/proof.json`), s);
      await deps.assertCurrent(s);
      const next = {...record, status: 'confirmed', proof, expiresAt: proof.expiresAt ?? null,
        checkedAt: now(), attemptedAt: now(), error: ''};
      if (next.pending && (proof.expiresAt !== next.pending.previousExpiresAt
          || next.pending.expiresAt <= now() / 1000)) {
        // Lost HTTP response or another device already extended this same lock.
        delete next.pending;
        delete next.retryAfter;
      }
      await deps.save(key, next);
      return next;
    } catch (err) {
      if (err.code === 'MARKET_SCOPE_CHANGED') throw err;
      const next = {...record, status: err.status === 404 ? 'not-listed' : 'unavailable',
        attemptedAt: now(), error: err.message};
      await deps.save(key, next);
      return next;
    }
  }
  async function currentProof(s, key) {
    const record = await refresh(s, key);
    requireThat(record.status === 'confirmed', record.error || 'Market expiry is unavailable.', 'MARKET_UNAVAILABLE');
    return record;
  }
  async function prepare(reference) {
    return run(reference, async (s, key) => {
      for (const [id, q] of quotes) if (now() - q.createdAt > QUOTE_TTL) quotes.delete(id);
      const record = await currentProof(s, key);
      await deps.validateChain(s, record.proof);
      await deps.assertCurrent(s);
      requireThat(record.expiresAt !== null, 'This market listing has no expiry to extend.', 'MARKET_NO_EXPIRY');
      requireThat(!record.retryAfter || now() >= record.retryAfter,
        'The market is rate limiting renewals. Wait until the displayed retry time.', 'MARKET_RATE_LIMIT');
      const expiresAt = record.pending?.expiresAt || Math.floor(now() / 1000) + YEAR - 3600;
      requireThat(expiresAt > record.expiresAt && expiresAt > now() / 1000,
        'This listing already runs as long as a renewal can extend it. Check your clock if this seems wrong.', 'MARKET_NO_EXTENSION');
      const id = crypto.randomBytes(24).toString('hex');
      const q = {id, key, scope: s, createdAt: now(), previousExpiresAt: record.expiresAt,
        expiresAt, terms: terms(record.proof), retry: !!record.pending};
      quotes.set(id, q);
      return {...view(record), quote: {id, previousExpiresAt: q.previousExpiresAt,
        expiresAt, retry: q.retry, host: s.host, name: s.name}};
    });
  }
  async function renew(reference, quoteId, passphrase) {
    return run(reference, async (s, key) => {
      const q = quotes.get(quoteId);
      quotes.delete(quoteId);
      requireThat(q && q.key === key && now() - q.createdAt <= QUOTE_TTL,
        'The renewal review expired. Refresh and review this listing again.', 'MARKET_REVIEW_EXPIRED');
      await deps.assertCurrent(q.scope);
      let record = await currentProof(s, key);
      if (record.expiresAt >= q.expiresAt) return {...view(record), reconciled: true};
      requireThat(record.expiresAt === q.previousExpiresAt && terms(record.proof) === q.terms,
        'The market listing changed. Refresh and review its current price and expiry again.', 'MARKET_STALE');
      requireThat(!record.retryAfter || now() >= record.retryAfter, 'Wait before retrying this renewal.', 'MARKET_RATE_LIMIT');
      await deps.validateChain(s, record.proof);
      await deps.assertCurrent(s);
      let request = record.pending;
      if (!request) {
        request = {network: s.network, name: s.name, lockingTxHash: s.lockingTxHash,
          lockingOutputIdx: s.lockingOutputIdx, previousExpiresAt: q.previousExpiresAt, expiresAt: q.expiresAt};
        // This callback decrypts only the stored lock key after wallet admission.
        request.signature = await deps.sign(s, renewalDigest(request), passphrase);
      }
      requireThat(request.expiresAt === q.expiresAt && request.previousExpiresAt === q.previousExpiresAt
        && request.network === s.network && request.name === s.name
        && request.lockingTxHash === s.lockingTxHash && request.lockingOutputIdx === s.lockingOutputIdx
        && /^[a-f0-9]{128}$/.test(request.signature)
        && secp256k1.verify(renewalDigest(request), Buffer.from(request.signature, 'hex'), Buffer.from(s.publicKey, 'hex')),
      'The saved renewal request is invalid. No request was sent.');
      await deps.assertCurrent(s);
      // Durable before transport: a lost response or process exit retries identical bytes.
      record = {...record, pending: request};
      await deps.save(key, record);
      await deps.assertCurrent(s);
      let ack;
      try {
        ack = await deps.request(s, `/api/v2/listings/${s.name}/renew`, request);
        requireThat(ack?.success === true && ack.name === s.name && ack.expiresAt === request.expiresAt
          && (ack.renewed === true || ack.replayed === true), 'The market returned an invalid renewal confirmation.');
      } catch (err) {
        if (err.status === 400 || err.status === 404 || err.status === 409) delete record.pending;
        record.status = 'unavailable';
        record.error = err.message;
        if (err.status === 429) record.retryAfter = now() + (err.retryAfter || 3600) * 1000;
        await deps.save(key, record);
        throw err;
      }
      // Persist the server's acknowledgment under the captured scope, even if
      // the user switched wallets while the request was in flight.
      record = {...record, expiresAt: ack.expiresAt, checkedAt: now(), cid: ack.cid,
        status: 'unavailable', proof: null, error: 'Renewal accepted; refresh to verify the downloadable market proof.'};
      await deps.save(key, record);
      await deps.assertCurrent(s);
      record = await currentProof(s, key);
      requireThat(record.expiresAt >= request.expiresAt, 'The downloadable market proof has not caught up. Refresh before retrying.', 'MARKET_UNCONFIRMED');
      return {...view(record), renewed: ack.renewed, replayed: ack.replayed};
    });
  }
  return {
    prepare, renew,
    state: (ref, fetchLatest = true) => run(ref, async (s, key) => view(fetchLatest ? await refresh(s, key) : await load(key))),
    download: ref => run(ref, async (s, key) => (await currentProof(s, key)).proof),
    recordUpload: (ref, response) => run(ref, async (s, key) => {
      const record = await load(key);
      if (response.expiresAt === null || (Number.isSafeInteger(response.expiresAt) && response.expiresAt > 0)) {
        await deps.save(key, {...record, status: 'confirmed', expiresAt: response.expiresAt,
          checkedAt: now(), error: '', proof: null});
      }
      return view(await refresh(s, key));
    }),
  };
}

// Fixed origin, bounded response size/time and redirects disabled for signatures.
function createMarketTransport(fetchImpl, timeout = 20000, assertCurrent = async () => {}) {
  let active = 0;
  const queue = [];
  return async (scope, route, body) => {
    if (active >= 4) await new Promise(resolve => queue.push(resolve));
    else active++;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      await assertCurrent(scope);
      const response = await fetchImpl(`https://${scope.host}${route}`, {method: body ? 'POST' : 'GET',
        redirect: 'error', signal: controller.signal, size: 1024 * 1024,
        headers: body ? {'Content-Type': 'application/json'} : {}, body: body ? JSON.stringify(body) : undefined});
      let json;
      try { json = await response.json(); }
      catch (err) {
        if (err.name === 'AbortError') throw err;
        // Proxies and Flask's rate limiter can return HTML or an empty body.
        // HTTP status and Retry-After still govern rejection/retry handling.
        if (response.ok) throw failure('MARKET_UNAVAILABLE', 'The market returned an unreadable response. Refresh before retrying.');
      }
      if (!response.ok) {
        const message = typeof json?.error === 'string' ? json.error : json?.error?.message;
        const err = failure('MARKET_HTTP', message || `Market request failed (HTTP ${response.status}).`);
        err.status = response.status;
        const retry = response.headers.get('retry-after');
        err.retryAfter = /^\d+$/.test(retry || '') ? Math.min(Number(retry), 86400) : 3600;
        throw err;
      }
      return json;
    } catch (err) {
      if (err.name === 'AbortError') throw failure('MARKET_TIMEOUT', 'The market request timed out. Refresh before retrying; renewal may already have been accepted.');
      throw err;
    } finally { clearTimeout(timer); const next = queue.shift(); if (next) next(); else active--; }
  };
}

module.exports = {createMarketRenewal, createMarketTransport, renewalMessage, renewalDigest,
  validateProof, scopeKey, failure, YEAR};
