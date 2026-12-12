const assert = require('node:assert/strict');
const test = require('node:test');
require('@babel/register')({configFile: false, babelrc: false,
  presets: [['@babel/preset-env', {targets: {node: 'current'}}], '@babel/preset-react'],
  plugins: ['@babel/plugin-proposal-class-properties']});
require('jsdom-global')();
global.IS_REACT_ACT_ENVIRONMENT = true;
const React = require('react');
const {createRoot} = require('react-dom/client');
const {act} = require('react-dom/test-utils');
const sinon = require('sinon');
const en = require('../../locales/en.json');
const t = (key, ...values) => {let i = 0; return (en[key] || key).replace(/%s/g, () => values[i++]);};
require.cache[require.resolve('../../app/utils/i18n')] = {exports: {I18nContext: React.createContext({t})}};
const PendingPublication = require('../../app/pages/Exchange/PendingPublication').default;

test('publication status polls read-only; explicit retry never offers another transfer or a password', async () => {
  const clock = sinon.useFakeTimers({now: 1800000000000, toFake: ['Date', 'setTimeout', 'clearTimeout']});
  const container = document.createElement('div'); const root = createRoot(container);
  let reads = 0; let retries = 0;
  const reference = {walletId: 'fixture', network: 'regtest', host: 'fixture.invalid', name: 'fixture', transferTxHash: 'a'.repeat(64)};
  const api = {getPendingPublication: async () => {reads++; return {status: 'exhausted', host: reference.host};},
    retryPendingPublication: async ref => {assert.deepEqual(ref, reference); retries++; return {status: 'waiting', host: ref.host};}};
  try {
    await act(async () => root.render(React.createElement(PendingPublication, {reference, api, canPublish: true})));
    assert(container.textContent.includes('Automatic publication attempts'));
    assert(container.textContent.includes('This does not send another transaction'));
    assert.equal(container.querySelectorAll('input').length, 0);
    await act(async () => clock.tickAsync(60000)); assert.equal(reads, 2); assert.equal(retries, 0);
    await act(async () => container.querySelector('button').click());
    assert.equal(retries, 1); assert(container.textContent.includes('Waiting for verified TRANSFER confirmation'));
    assert.equal(container.querySelectorAll('button').length, 0);
  } finally {await act(async () => root.unmount()); assert.equal(clock.countTimers(), 0); clock.restore();}
});

test('late status from a previous wallet is discarded and paused notices cannot switch markets', async () => {
  const container = document.createElement('div'); const root = createRoot(container);
  let resolve;
  const old = new Promise(r => {resolve = r;});
  const api = {getPendingPublication: async ref => ref.walletId === 'old' ? old : {status: 'paused', host: 'original.invalid'}};
  try {
    await act(async () => root.render(React.createElement(PendingPublication, {reference: {walletId: 'old'}, api, canPublish: true})));
    await act(async () => root.render(React.createElement(PendingPublication, {reference: {walletId: 'new'}, api, canPublish: true})));
    await act(async () => resolve({status: 'published', host: 'old.invalid'}));
    assert(container.textContent.includes('original.invalid')); assert(!container.textContent.includes('old.invalid'));
    assert.equal(container.querySelectorAll('button').length, 0);
  } finally {await act(async () => root.unmount());}
});
