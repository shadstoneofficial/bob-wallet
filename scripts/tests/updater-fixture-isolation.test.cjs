const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {transformSync} = require('@babel/core');
const source = fs.readFileSync(path.join(__dirname, '../../app/main.js'), 'utf8');
const prefix = source.slice(0, source.indexOf('// Deeplink handler for osx'));
const code = transformSync(prefix + '\nglobalThis.result = {earlyStartupError, Sentry};', {
  configFile: false, babelrc: false,
  presets: [['@babel/preset-env', {targets: {node: 'current'}}]],
}).code;
for (const extra of [{}, {BOB_PACKAGED_SMOKE_TEST: 'true', BOB_SMOKE_USER_DATA: '/production-profile'}]) {
  test(`unactivated fixture rejects startup without production side effects ${JSON.stringify(extra)}`, () => {
    const calls = [];
    const app = {getName: () => 'Unknown', getPath: () => '/appdata',
      setName: name => calls.push(['name', name]),
      setPath: (key, value) => calls.push([key, value]),
      setAsDefaultProtocolClient: () => {throw new Error('Protocol takeover');}};
    const sandbox = {exports: {}, console: {error() {}},
      process: {env: {...extra}, argv: [], execPath: '/fixture', platform: 'darwin'},
      require(name) {
        if (name === 'isomorphic-fetch') return {};
        if (name === 'electron') return {app};
        if (name === 'path') return path;
        if (name === 'os') return {tmpdir: () => '/tmp'};
        if (name === 'fs') return {mkdtempSync: prefix => prefix + 'unique'};
        if (name.endsWith('/runtime')) return {validatePackagedTestModes() {}, loadAcceptanceConfig: () => null,
          createBackendErrorMonitor: () => ({observeConsoleError() {}})};
        if (['/fixture', '/policy', '/startup'].some(suffix => name.endsWith(suffix))) return {};
        throw new Error(`Unexpected initialization: ${name}`);
      }};
    vm.runInNewContext(code, sandbox);
    assert.match(sandbox.result.earlyStartupError.message, /requires an isolated/);
    assert.equal(sandbox.result.Sentry, null);
    assert.deepEqual(calls, [['name', 'Bob LearnHNS Updater Fixture'],
      ['userData', '/tmp/bob-updater-fixture-unactivated-unique']]);
  });
}
test('private package cannot claim production URL schemes or updater cache', () => {
  const pkg = require('../../package.json');
  assert.equal(pkg.build.protocols, undefined);
  assert.equal(pkg.build.appId, 'com.learnhns.BobUpdaterFixture');
  assert.equal(fs.readFileSync(path.join(__dirname, '../../resources/manual-update.yml'), 'utf8').trim(),
    'updaterCacheDirName: bob-learnhns-private-fixture-updater');
  assert.ok(source.indexOf('if (earlyStartupError) throw earlyStartupError;') < source.indexOf('await services.shakedex.start(server)'));
  assert.ok(source.indexOf('if (isPrivateUpdaterFixture) {\n      app.exit(1);') < source.indexOf('await dialog.showMessageBox'));
});
