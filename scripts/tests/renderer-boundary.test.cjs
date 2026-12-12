const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const root = path.resolve(__dirname, '../..');

test('Windows close quits normally but permits packaged smoke window recreation', async () => {
  const {EventEmitter} = require('node:events');
  const source = fs.readFileSync(path.join(root, 'app/mainWindow.js'), 'utf8');
  const code = require('@babel/core').transformSync(source, {configFile: false, babelrc: false,
    presets: [['@babel/preset-env', {targets: {node: 'current'}}]]}).code;
  for (const env of [{}, {BOB_PACKAGED_ACCEPTANCE_TEST: 'true'}, {BOB_PACKAGED_SMOKE_TEST: 'true'}]) {
    let quits = 0;
    class Window extends EventEmitter {
      constructor() {
        super();
        this.webContents = Object.assign(new EventEmitter(), {
          isDestroyed: () => false, isLoadingMainFrame: () => false,
          setWindowOpenHandler() {}, getURL: () => 'file:///fixture/app.html',
        });
      }
      isDestroyed() { return false; }
      show() {}
      focus() {}
      loadURL() { return Promise.resolve(); }
    }
    const exports = {};
    const electron = {BrowserWindow: Window, app: {quit: () => quits++},
      ipcMain: {on() {}, handle() {}}, dialog: {}};
    new Function('require', 'exports', 'process', '__dirname', code)(name => {
      if (name === 'electron') return electron;
      if (name === './utils/deeplinkTrace') return {default: () => {}};
      if (name === './utils/urlPolicy') return {getSafeExternalUrl: () => null};
      return require(name);
    }, exports, {platform: 'win32', env}, '/fixture');
    const first = exports.default();
    first.webContents.emit('did-finish-load');
    const firstReady = await exports.waitForMainWindowReady();
    first.emit('closed');
    assert.equal(exports.getMainWindow(), null);
    assert.equal(quits, env.BOB_PACKAGED_SMOKE_TEST === 'true' ? 0 : 1);
    if (env.BOB_PACKAGED_SMOKE_TEST === 'true') {
      const second = exports.default();
      second.webContents.emit('did-finish-load');
      const secondReady = await exports.waitForMainWindowReady(firstReady.generation);
      assert.notEqual(second, first);
      assert(secondReady.generation > firstReady.generation);
    }
  }
});

test('renderer connection constants do not import the private backend lifecycle', () => {
  for (const file of ['app/ducks/node.js', 'app/components/SplashScreen/index.js',
    'app/pages/AppHeader/index.js', 'app/pages/App/index.js', 'app/pages/Settings/index.js',
    'app/pages/Settings/CustomRPCConfigModal.js']) {
    const source = fs.readFileSync(path.join(root, file), 'utf8');
    assert(!/from\s+["'][^"']*connections\/service["']/.test(source), file);
    assert(/from\s+["'][^"']*connections\/types["']/.test(source), file);
  }
  const constants = fs.readFileSync(path.join(root, 'app/background/connections/types.js'), 'utf8');
  assert(!/\brequire\s*\(|\bimport\b/.test(constants));
  assert.match(constants, /P2P: 'P2P'/);
  assert.match(constants, /Custom: 'Custom'/);
  assert.match(constants, /TEST: 'TEST'/);
});
