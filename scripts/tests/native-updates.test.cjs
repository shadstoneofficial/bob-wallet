const test = require('node:test');
const assert = require('node:assert/strict');
const {EventEmitter} = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
require('@babel/register')({configFile: false, babelrc: false,
  presets: [['@babel/preset-env', {targets: {node: 'current'}}]]});
const {NativeUpdateSession} = require('../../app/background/updates/native');
const {createUpdateDiagnostics} = require('../../app/background/updates/diagnostics');
const {deadline, UpdateController} = require('../../app/background/updates/controller');
const {UpdateGate} = require('../../app/background/updates/gate');

function setup() {
  const native = new EventEmitter(), app = new EventEmitter(), events = [];
  let installs = 0, checks = 0;
  native.checkForUpdates = () => { checks++; };
  native.quitAndInstall = () => { installs++; native.emit('before-quit-for-update'); };
  const session = new NativeUpdateSession({native, app, record: (event, details) => events.push({event, ...details})});
  return {native, app, events, session, counts: () => ({installs, checks})};
}

test('native observer catches synchronous completion and waits for actual quit handoff', async () => {
  const f = setup();
  f.native.checkForUpdates = () => f.native.emit('update-downloaded');
  await f.session.stage();
  let settled = false;
  const install = f.session.install().then(() => { settled = true; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(settled, false); // before-quit-for-update is only invocation, not success.
  f.app.emit('will-quit'); await install;
  assert.equal(f.counts().installs, 1);
  assert(f.events.some(e => e.event === 'native-update-downloaded'));
  f.session.dispose();
});

test('native error after staging stays observable and prevents install', async () => {
  const f = setup();
  const stage = f.session.stage(); f.native.emit('update-downloaded'); await stage;
  f.native.emit('error', new Error('native validation revoked'));
  assert.throws(() => f.session.install(), /validation revoked/);
  assert.equal(f.counts().installs, 0);
  f.session.dispose();
});

test('asynchronous native install errors reject the awaited handoff', async () => {
  const f = setup();
  const stage = f.session.stage(); f.native.emit('update-downloaded'); await stage;
  const install = f.session.install();
  queueMicrotask(() => f.native.emit('error', Object.assign(new Error('ShipIt failed'), {code: 13, domain: 'SQRLInstallerErrorDomain'})));
  await assert.rejects(install, /ShipIt failed/);
  assert(f.events.some(e => e.event === 'native-error' && e.phase === 'installing' && e.code === 13));
  f.session.dispose();
});

test('timeout abandons completion without duplicate native checks or late installation', async () => {
  const f = setup();
  await assert.rejects(deadline(f.session.stage(), 5, 'native'), /timed out/);
  f.session.abandon();
  f.native.emit('update-downloaded');
  assert.throws(() => f.session.install(), /validation has not completed/);
  assert.throws(() => f.session.stage(), /already been attempted/);
  assert.deepEqual(f.counts(), {checks: 1, installs: 0});
  f.session.dispose();
  assert.equal(f.native.listenerCount('error'), 0);
});

test('native errors before stage, synchronous throws and no-update signals fail explicitly', async () => {
  for (const mode of ['before', 'throw', 'no-update']) {
    const f = setup();
    if (mode === 'before') {
      f.native.emit('error', new Error('feed failed'));
      assert.throws(() => f.session.stage(), /feed failed/);
    } else {
      f.native.checkForUpdates = () => {
        if (mode === 'throw') throw new Error('native call failed');
        f.native.emit('update-not-available');
      };
      await assert.rejects(f.session.stage());
    }
    assert.equal(f.counts().installs, 0);
    f.session.dispose();
  }
});

test('controller catches asynchronous install rejection and retains wallet admission fence', async () => {
  const gate = new UpdateGate(), events = [];
  let recovered = false, abandoned = false;
  const c = new UpdateController({version:'2.3.22', gate, isBusy: () => false,
    shutdown: async () => {}, onInstallFailure: () => {recovered = true;},
    diagnostics: {begin() {}, snapshot() {}, record: name => events.push(name)}});
  c.state.stage = 'downloaded'; c.release = {version:'2.3.23'};
  c.updater = {stage: async () => {}, install: async () => {throw new Error('native install error');},
    abandon: () => {abandoned = true;}};
  await c.install();
  assert.equal(c.state.stage, 'installFailed');
  assert.equal(c.state.error, 'native install error');
  assert(gate.closing && recovered && abandoned);
  assert.deepEqual(events, ['wallet-shutdown-start','wallet-shutdown-complete','native-stage-complete','install-failed']);
});

test('missing quit handoff times out with recovery, and late quit cannot restore success', async () => {
  const f = setup(), gate = new UpdateGate(), events = [];
  let recoveries = 0, closes = 0;
  f.native.checkForUpdates = () => f.native.emit('update-downloaded');
  const c = new UpdateController({version: '2.3.22', gate, isBusy: () => false,
    shutdown: async () => {}, quit: () => {closes++;},
    onInstallFailure: () => {recoveries++;}, timeouts: {handoff: 5},
    diagnostics: {begin() {}, snapshot() {}, record: (event, details) => events.push({event, ...details})}});
  c.state.stage = 'downloaded'; c.release = {version: '2.3.23'}; c.updater = f.session;
  await c.install();
  assert.equal(c.state.stage, 'installFailed');
  assert.match(c.state.error, /install handoff timed out/);
  assert.equal(recoveries, 1);
  assert(gate.closing);
  assert.equal(f.counts().installs, 1);
  f.app.emit('will-quit');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(c.state.stage, 'installFailed');
  assert(!events.some(e => e.event === 'install-handoff-observed'));
  assert(events.some(e => e.event === 'install-failed' && e.phase === 'install-handoff'));
  await c.close();
  assert.equal(closes, 1);
  assert.equal(f.counts().installs, 1);
  f.session.dispose();
});

test('native authorization/storage rejection keeps the wallet fenced and never invokes install', async () => {
  // These are native-event injection checks, not physical permission/disk tests.
  for (const code of ['EACCES', 'ENOSPC']) {
    const f = setup(), gate = new UpdateGate();
    f.native.checkForUpdates = () => queueMicrotask(() => f.native.emit('error',
      Object.assign(new Error('Native preparation rejected'), {code})));
    const c = new UpdateController({version: '2.3.22', gate, isBusy: () => false,
      shutdown: async () => {}});
    c.state.stage = 'downloaded'; c.release = {version: '2.3.23'}; c.updater = f.session;
    await c.install();
    assert.equal(c.state.stage, 'installFailed');
    assert(gate.closing);
    assert.equal(f.counts().installs, 0);
    f.native.emit('update-downloaded');
    assert.equal(f.counts().installs, 0);
    await assert.rejects(c.install(), /Download an update first/);
    f.session.dispose();
  }
});

test('replacement journal compares the actual new process version, never a prior successful exit', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bob-updater-diagnostics-'));
  const app = version => ({getPath: () => dir, getVersion: () => version});
  try {
    createUpdateDiagnostics(app('2.3.22')).begin('2.3.23');
    createUpdateDiagnostics(app('2.3.22'));
    createUpdateDiagnostics(app('2.3.23'));
    const entries = fs.readFileSync(path.join(dir,'update-diagnostics/events.jsonl'),'utf8').trim().split('\n').map(JSON.parse);
    assert.deepEqual(entries.filter(e=>e.event==='replacement-observed-on-launch').map(e=>e.versionMatched), [false,true]);
    assert(!JSON.stringify(entries).includes(dir));
  } finally { fs.rmSync(dir,{recursive:true}); }
});
