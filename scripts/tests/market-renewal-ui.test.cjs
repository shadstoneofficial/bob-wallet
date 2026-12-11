const assert = require('node:assert/strict');
const test = require('node:test');
require('@babel/register')({configFile: false, babelrc: false,
  presets: [['@babel/preset-env', {targets: {node: 'current'}}], '@babel/preset-react'],
  plugins: [['@babel/plugin-proposal-decorators', {legacy: true}], '@babel/plugin-proposal-class-properties']});
require.extensions['.scss'] = () => {};
require('jsdom-global')('<div id="modal-root"></div>');
global.IS_REACT_ACT_ENVIRONMENT = true;
const React = require('react');
const {createRoot} = require('react-dom/client');
const {act} = require('react-dom/test-utils');
const sinon = require('sinon');
const en = require('../../locales/en.json');
const t = (key, ...values) => {let i = 0; return (en[key] || key).replace(/%s/g, () => values[i++]);};
const I18nContext = React.createContext({t});
// Keep this mounted UI test independent of Electron and any wallet profile.
require.cache[require.resolve('../../app/utils/i18n')] = {exports: {I18nContext}};
const MarketListing = require('../../app/pages/Exchange/MarketListing').default;

test('an idle mounted row ages its observation and retry deadline without network activity', async () => {
  const clock = sinon.useFakeTimers({now: 1800000000000, toFake: ['Date', 'setTimeout', 'clearTimeout']});
  const container = document.createElement('div');
  const root = createRoot(container);
  let reads = 0;
  const props = {
    reference: {walletId: 'fixture', network: 'regtest', host: 'fixture.invalid', name: 'fixture'},
    canRenew: true,
    api: {getListingMarketState: async () => {
      reads++;
      return {status: 'confirmed', checkedAt: Date.now(), stale: false,
        expiresAt: 1900000000, retryAfter: Date.now() + 90000};
    }},
  };
  try {
    await act(async () => root.render(React.createElement(MarketListing, props)));
    assert(!container.textContent.includes('Last known market expiry'));
    assert(container.textContent.includes('Retry after'));
    const renewalButton = () => [...container.querySelectorAll('button')].find(b => b.textContent === 'Renew on market');
    assert(renewalButton().disabled);
    await act(async () => {await clock.tickAsync(90001);});
    assert(!container.textContent.includes('Retry after'));
    assert(!renewalButton().disabled);
    await act(async () => {await clock.tickAsync(210000);});
    assert(container.textContent.includes('Market expiry unavailable'));
    assert(container.textContent.includes('Last known market expiry'));
    assert.equal(reads, 1, 'aging never makes a request');
    await act(async () => root.unmount());
    assert.equal(clock.countTimers(), 0, 'unmount clears the next clock boundary');
  } finally {
    await act(async () => root.unmount());
    clock.restore();
  }
});
