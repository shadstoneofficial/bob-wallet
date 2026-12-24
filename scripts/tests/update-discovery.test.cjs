const test = require('node:test');
const assert = require('node:assert/strict');
require('@babel/register')({configFile: false, babelrc: false,
  presets: [['@babel/preset-env', {targets: {node: 'current'}}]]});
const {UpdateDiscovery} = require('../../app/background/updates/discovery');
function setup(extra = {}) {
  const timers = new Map(); let id = 0, checks = 0, stored;
  const discovery = new UpdateDiscovery({controller: {enabled: true,
    check: async () => {checks++;}, getState: async () => ({stage: 'available', target: '3.0.0'})},
    read: async () => stored, write: async value => {stored = value;},
    schedule: (fn, ms) => {timers.set(++id, {fn, ms}); return id;}, cancel: n => timers.delete(n), ...extra});
  return {discovery, timers, checks: () => checks, stored: () => stored,
    fire: async () => {const [id, task] = timers.entries().next().value; timers.delete(id); await task.fn();}};
}
test('delayed discovery, six-hour cadence, no startup request and only one timer', async () => {
  const f = setup(); await f.discovery.ready;
  assert.equal(f.checks(), 0); assert.equal([...f.timers.values()][0].ms, 30000);
  await f.fire(); assert.equal(f.checks(), 1); assert.equal(f.timers.size, 1);
  assert.equal([...f.timers.values()][0].ms, 21600000);
  assert.equal((await f.discovery.getState()).target, '3.0.0');
  f.discovery.stop(); assert.equal(f.timers.size, 0);
});
test('persisted opt-out, preference validation and serialized writes', async () => {
  const f = setup({read: async () => false}); await f.discovery.ready;
  assert.equal(f.timers.size, 0);
  await assert.rejects(f.discovery.setAutomatic('true'), /boolean/);
  await Promise.all([f.discovery.setAutomatic(true), f.discovery.setAutomatic(false)]);
  assert.equal(f.stored(), false); assert.equal(f.timers.size, 0);
  await f.discovery.setAutomatic(true); assert.equal(f.timers.size, 1);
});
test('development/test and preference-read failure never contact release host', async () => {
  for (const extra of [{controller: {enabled: false, getState: async () => ({stage:'disabled'})}},
    {read: async () => {throw Error('db');}}]) {
    const f = setup(extra); await f.discovery.ready;
    assert.equal(f.timers.size, 0); assert.equal(f.checks(), 0);
  }
});
test('opt-out or shutdown during an outstanding check cannot rearm', async () => {
  for (const stop of [false, true]) {
    let finish; const f = setup({controller: {enabled: true, check: () => new Promise(r => {finish=r;}), getState: async () => ({})}});
    await f.discovery.ready; const pending = f.fire();
    if (stop) f.discovery.stop(); else await f.discovery.setAutomatic(false);
    finish(); await pending; assert.equal(f.timers.size, 0);
  }
});
test('failed preference save retains old value; closing gate suppresses checks', async () => {
  const f = setup({write: async () => {throw Error('disk');}}); await f.discovery.ready;
  await assert.rejects(f.discovery.setAutomatic(false), /disk/);
  assert.equal((await f.discovery.getState()).automatic, true);
  let closing = false; const g = setup({closing: () => closing}); await g.discovery.ready;
  closing = true; await g.fire(); assert.equal(g.checks(), 0); assert.equal(g.timers.size, 0);
});

test('notice opens the internal panel, shows install readiness and ignores stale unmounted responses', async () => {
  const fs = require('fs'); const path = require('path'); const React = require('react');
  const source = fs.readFileSync(path.join(__dirname, '../../app/components/UpdateNotice/index.js'), 'utf8');
  const compiled = require('@babel/core').transformSync(source, {configFile:false,babelrc:false,
    presets:[['@babel/preset-env',{targets:{node:'current'}}],'@babel/preset-react']}).code;
  const app = {isAcceptance: true};
  let resolve; const exports = {};
  new Function('require','exports',compiled)(name => {
    if (name === 'electron') return {app};
    if (name==='react') return React;
    if (name==='react-router-dom') return {Link: p => React.createElement('a',{href:p.to},p.children)};
    if (name.endsWith('/ipc/ipc')) return {makeClient:()=>({getState:()=>new Promise(r=>{resolve=r;})})};
    if (name.endsWith('/i18n')) return {I18nContext:React.createContext({})};
    throw Error(name);
  },exports);
  const stages = [];
  const isolated = new exports.default({onStage: stage => stages.push(stage)});
  isolated.componentDidMount();
  assert.deepEqual(stages, ['disabled']);
  assert.equal(resolve, undefined, 'no sidebar polling in isolated mode');
  assert.equal(isolated.render(), null);
  isolated.componentWillUnmount();
  app.isAcceptance = false;
  const view = new exports.default({onStage: stage => stages.push(stage)}); const render = () => require('react-dom/server').renderToStaticMarkup(view.render());
  for (const locale of ['en','zh-CN','ru-RU','th-TH']) {
    const strings=require(`../../locales/${locale}.json`); view.context={t:key=>strings[key]};
    view.state={stage:'available',target:'3.0.0'}; assert.match(render(),/href="\/settings\/general"/); assert(render().includes(strings.updateAvailable));
    view.state={stage:'downloaded',target:'3.0.0'}; assert(render().includes(strings.updatesInstall));
    for (const stage of ['current','error','disabled','checking']) {view.state={stage,target:'3.0.0'}; assert.equal(render(),'');}
  }
  view.setState = () => {};
  view.componentDidMount();
  resolve({stage: 'current'});
  await new Promise(r => setImmediate(r));
  view.componentWillUnmount();
  assert.deepEqual(stages, ['disabled', 'current']);
  let changed=0; view.setState=()=>changed++;
  view.componentDidMount();view.componentWillUnmount();resolve({stage:'available',target:'4.0.0'});
  await new Promise(r=>setImmediate(r));assert.equal(changed,0);
  assert.deepEqual(stages, ['disabled', 'current']);
});
