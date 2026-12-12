// Durable publication of public TRANSFER references only. This worker has no
// wallet signing, unlocking, transaction creation or broadcast capability.
const PREFIX = 'exchange/pending-publication/v1/';
const CHECK_INTERVAL = 60000;
const HOST_INTERVAL = 185000; // below the Market's 20 POSTs/hour limit
const MAX_ATTEMPTS = 6;
const MAX_AGE = 7 * 86400000;
const DELAYS = [60000, 300000, 900000, 3600000, 14400000, 21600000];
const TERMINAL = new Set(['published', 'rejected', 'exhausted', 'stopped']);
const part = value => encodeURIComponent(value);
const scopePrefix = s => `${PREFIX}${part(s.walletId)}/${part(s.network)}/${part(s.host)}/`;
const jobKey = s => `${scopePrefix(s)}${part(s.name)}/${s.transferTxHash}`;
const rateKey = s => `exchange/pending-publication-rate/${part(s.host)}`;
const ended = listing => !listing || !!(listing.finalizeLock || listing.auction
  || listing.nameLockCancel || listing.cancelFinalize || listing.marketSubmission);

function newJob(scope, listing, now) {
  const lock = listing?.nameLock;
  if (!lock || !/^[a-z0-9_-]{1,63}$/.test(scope.name || '')
      || !/^[a-f0-9]{64}$/.test(scope.transferTxHash || '')
      || lock.name !== scope.name || lock.transferTxHash !== scope.transferTxHash || ended(listing)) {
    throw new Error('This listing is no longer awaiting transfer finalization.');
  }
  return {version: 1, scope: {walletId: scope.walletId, network: scope.network, host: scope.host,
    name: scope.name, transferTxHash: scope.transferTxHash},
  status: 'waiting', attempts: 0, createdAt: now, deadline: now + MAX_AGE, nextAttemptAt: now,
  nextCheckAt: now, payload: null, error: ''};
}

function createPendingPublisher(deps) {
  const now = deps.now || Date.now;
  let tail = Promise.resolve();
  let running = false;
  let timer;
  let sweeping;
  const exclusive = fn => {
    const result = tail.then(fn);
    tail = result.catch(() => {});
    return result;
  };
  const save = job => deps.save(jobKey(job.scope), job);
  async function current(scope, job) {
    await deps.assertCurrent(scope);
    const listing = await deps.listing(job.scope);
    await deps.assertCurrent(scope);
    if (ended(listing) || listing.nameLock.name !== job.scope.name
        || listing.nameLock.transferTxHash !== job.scope.transferTxHash) return null;
    return listing;
  }
  async function processJob(scope, job) {
    if (TERMINAL.has(job.status)) return;
    const listing = await current(scope, job);
    if (!listing) return save({...job, status: 'stopped', error: ''});
    if (now() >= job.deadline || job.attempts >= MAX_ATTEMPTS) {
      return save({...job, status: 'exhausted'});
    }
    if (now() < job.nextCheckAt || now() < job.nextAttemptAt) return;
    const rate = await deps.load(rateKey(job.scope));
    if (rate?.nextAttemptAt > now()) return save({...job, nextCheckAt: rate.nextAttemptAt});
    let eligibility;
    try {
      // Bound the complete read-only check, including local-node RPC calls.
      // Its late result cannot reach publication or save state after timeout.
      let timeout;
      try {
        eligibility = await Promise.race([deps.confirm(scope, listing), new Promise((_, reject) => {
          timeout = setTimeout(() => reject(new Error('Confirmation check timed out.')), 15000);
        })]);
      } finally {clearTimeout(timeout);}
      await deps.assertCurrent(scope);
    } catch (error) {
      if (error.code === 'PUBLICATION_SCOPE_CHANGED') throw error;
      const nextCheckAt = Math.max(now() + CHECK_INTERVAL, error.retryAt || 0);
      const entries = [[jobKey(job.scope), {...job, status: 'waiting', nextCheckAt,
        error: 'Transfer confirmation could not be verified. Bob will check again.'}]];
      if (error.retryAt > now()) entries.push([rateKey(job.scope), {nextAttemptAt: nextCheckAt}]);
      return deps.saveBatch(entries);
    }
    if (eligibility.status !== 'confirmed') {
      return save({...job, status: eligibility.status === 'ended' ? 'stopped' : 'waiting',
        nextCheckAt: now() + CHECK_INTERVAL, error: eligibility.error || ''});
    }
    const payload = {name: job.scope.name, network: job.scope.network,
      transferTxHash: job.scope.transferTxHash, transferOutputIdx: eligibility.outputIndex};
    if (job.payload && JSON.stringify(job.payload) !== JSON.stringify(payload)) {
      return save({...job, status: 'stopped', error: 'The confirmed transfer output changed.'});
    }
    // Re-read local terminal markers after chain/transport admission waits.
    if (!await current(scope, job)) return save({...job, status: 'stopped', error: ''});
    const attempt = {...job, payload, status: 'retry', attempts: job.attempts + 1,
      nextAttemptAt: now() + DELAYS[job.attempts], nextCheckAt: now(), error: ''};
    // Reserve the attempt and shared host budget before sending. A crash may
    // consume an attempt, but can never reset counters or cause a tight loop.
    await deps.saveBatch([[jobKey(job.scope), attempt],
      [rateKey(job.scope), {nextAttemptAt: now() + HOST_INTERVAL}]]);
    await deps.assertCurrent(scope);
    try {
      const result = await deps.publish(scope, payload);
      const p = result?.pending;
      if (result?.success !== true || p?.name !== payload.name || p?.network !== payload.network
          || p?.transferTxHash !== payload.transferTxHash || p?.transferOutputIdx !== payload.transferOutputIdx) {
        throw new Error('The market returned an unconfirmed publication response.');
      }
      const terminal = ['active', 'cancelled', 'expired', 'failed', 'superseded'].includes(p.status);
      if (!terminal && !['pending-submitted', 'transfer-lockup', 'ready-to-finalize', 'awaiting-proof'].includes(p.status)) {
        throw new Error('The market returned an unknown pending-listing status.');
      }
      // A late response belongs only to its original durable scope. No active
      // wallet/profile listing object is overwritten with a stale snapshot.
      await save({...attempt, status: terminal ? 'stopped' : 'published', publishedAt: now(),
        marketStatus: p.status, error: ''});
    } catch (error) {
      if (error.code === 'PUBLICATION_SCOPE_CHANGED') throw error;
      const permanent = Number.isInteger(error.status) && error.status >= 400 && error.status < 500
        && ![408, 409, 425, 429].includes(error.status);
      const next = Math.max(attempt.nextAttemptAt, error.retryAt || 0);
      const status = permanent ? 'rejected'
        : attempt.attempts >= MAX_ATTEMPTS || next >= attempt.deadline ? 'exhausted' : 'retry';
      const entries = [[jobKey(job.scope), {...attempt, status, nextAttemptAt: next,
        error: permanent ? `The market rejected this notice (HTTP ${error.status}).`
          : 'Publication is not confirmed. Bob will retry the same transfer notice.'}]];
      if (error.retryAt > now()) entries.push([rateKey(job.scope),
        {nextAttemptAt: Math.max(now() + HOST_INTERVAL, error.retryAt)}]);
      await deps.saveBatch(entries);
    }
  }
  async function sweepJobs() {
    const scope = await deps.capture();
    if (!scope) return;
    const jobs = (await deps.list(scopePrefix(scope))).filter(j => !TERMINAL.has(j.status));
    jobs.sort((a, b) => Math.max(a.nextCheckAt, a.nextAttemptAt) - Math.max(b.nextCheckAt, b.nextAttemptAt));
    for (const job of jobs.slice(0, 5)) {
      if (job.scope.walletId !== scope.walletId || job.scope.network !== scope.network || job.scope.host !== scope.host) continue;
      // Yield admission between listings so a user finalizing/cancelling a
      // lock cannot get stuck behind an entire batch of network checks.
      await exclusive(() => processJob({...scope, name: job.scope.name, transferTxHash: job.scope.transferTxHash}, job));
    }
  }
  function sweep() {
    if (!sweeping) sweeping = sweepJobs().finally(() => {sweeping = null;});
    return sweeping;
  }
  async function tick() {
    try { if (running) await sweep(); }
    catch (error) { if (error.code !== 'PUBLICATION_SCOPE_CHANGED') deps.onError?.(error); }
    finally { if (running) {timer = setTimeout(tick, CHECK_INTERVAL); timer.unref?.();} }
  }
  return {
    exclusive,
    sweep,
    start() {if (!running) {running = true; timer = setTimeout(tick, 1000); timer.unref?.();}},
    async stop() {
      running = false; clearTimeout(timer); deps.abort?.();
      await sweeping?.catch(() => {});
      await tail;
    },
    retry: scope => exclusive(async () => {
      await deps.assertCurrent(scope);
      const listing = await deps.listing(scope);
      const previous = await deps.load(jobKey(scope));
      // Manual requests cannot bypass an active retry/Retry-After budget.
      if (previous && !TERMINAL.has(previous.status)) return previous;
      if (previous?.status === 'published' || previous?.status === 'stopped') return previous;
      const job = newJob(scope, listing, now());
      await deps.assertCurrent(scope);
      await save(job);
      return job;
    }),
  };
}

function createPublicationTransport(fetchImpl, assertCurrent, now = Date.now, timeout = 20000) {
  const controllers = new Set();
  const request = async (scope, route, body) => {
    const controller = new AbortController();
    controllers.add(controller);
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      await assertCurrent(scope);
      const response = await fetchImpl(`https://${scope.host}${route}`, {method: body ? 'POST' : 'GET',
        redirect: 'error', signal: controller.signal, size: 1024 * 1024,
        headers: body ? {'Content-Type': 'application/json'} : {}, body: body ? JSON.stringify(body) : undefined});
      let json;
      try {json = await response.json();} catch (_) { /* Status/Retry-After also apply to HTML responses. */ }
      if (!response.ok) {
        const error = Object.assign(new Error(`Market request failed (HTTP ${response.status}).`), {status: response.status});
        const retry = response.headers.get('retry-after');
        const parsed = /^\d+$/.test(retry || '') ? now() + Number(retry) * 1000 : Date.parse(retry);
        error.retryAt = Number.isFinite(parsed) ? Math.max(now(), parsed) : response.status === 429 ? now() + 3600000 : 0;
        throw error;
      }
      if (!json || typeof json !== 'object') throw new Error('Unreadable market response.');
      return json;
    } finally {clearTimeout(timer); controllers.delete(controller);}
  };
  request.abort = () => {for (const controller of controllers) controller.abort();};
  return request;
}
module.exports = {createPendingPublisher, createPublicationTransport, newJob, jobKey, scopePrefix,
  rateKey, ended, CHECK_INTERVAL, HOST_INTERVAL, MAX_ATTEMPTS, MAX_AGE};
