import React from 'react';
import test from 'tape';
import {renderToStaticMarkup} from 'react-dom/server';
import MarketListing from '../MarketListing';
import {I18nContext} from '../../../utils/i18n';
import en from '../../../../locales/en.json';

const t = (key, ...values) => {let i = 0; return (en[key] || key).replace(/%s/g, () => values[i++]);};
const deferred = () => {let resolve; const promise = new Promise(r => {resolve = r;}); return {resolve, promise};};
const confirmed = {status: 'confirmed', expiresAt: 1900000000, checkedAt: Date.now(), stale: false, price: 1000000};
function fixture() {
  const calls = [];
  const props = {reference: {walletId: 'fixture', network: 'regtest', host: 'market.example', name: 'example'},
    canRenew: true, authorize: async () => 'synthetic-password', download: (...args) => calls.push(['download', ...args]),
    api: {
      getListingMarketState: async (_, refresh) => {calls.push(['state', refresh]); return {...confirmed};},
      prepareMarketRenewal: async () => ({...confirmed, quote: {id: 'review', name: 'example', host: 'market.example',
        previousExpiresAt: 1900000000, expiresAt: 1900001000}}),
      renewMarketListing: async (...args) => {calls.push(['renew', ...args]); return {...confirmed, expiresAt: 1900001000};},
      downloadMarketProof: async () => ({expiresAt: 1900001000, name: 'example'}),
    }};
  const component = new MarketListing(props); component.context = {t}; component.mounted = true;
  component.setState = (update, cb) => {component.state = {...component.state, ...update}; cb?.();};
  return {component, props, calls};
}
function markup(component) {return renderToStaticMarkup(<I18nContext.Provider value={{t}}>{component.render()}</I18nContext.Provider>);}

test('seller shows confirmed market expiry separately with checked time and market proof download', async a => {
  const f = fixture(); await f.component.refresh(); const html = markup(f.component);
  a.ok(html.includes('Market visibility expiry')); a.ok(html.includes('Last checked:'));
  a.ok(html.includes('Renew on market')); a.ok(html.includes('Download market proof'));
  await f.component.download();
  a.equal(f.calls.find(c => c[0] === 'download')[1], 'example-market-proof.json');
  a.equal(JSON.parse(f.calls.find(c => c[0] === 'download')[2]).expiresAt, 1900001000);
  a.end();
});
test('unavailable market shows last known date without presenting it as active or renewed', a => {
  const f = fixture(); f.component.state.market = {...confirmed, status: 'unavailable', error: 'Offline'};
  const html = markup(f.component);
  a.ok(html.includes('Market expiry unavailable')); a.ok(html.includes('Last known market expiry'));
  a.notOk(html.includes('Unlock and renew')); a.notOk(html.includes('are confirmed'));
  a.ok(html.includes('Offline')); a.end();
});
test('review does not sign; explicit confirmation unlocks and sends one scoped request', async a => {
  const f = fixture(); await f.component.prepare();
  a.equal(f.calls.filter(c => c[0] === 'renew').length, 0);
  a.equal(f.component.state.quote.id, 'review');
  await f.component.renew();
  a.equal(f.calls.filter(c => c[0] === 'renew').length, 1);
  a.deepEqual(f.calls.find(c => c[0] === 'renew')[1], f.props.reference);
  a.equal(f.component.state.done, true); a.equal(f.component.state.quote, null); a.end();
});
test('wallet switch while password dialog is open prevents renewal', async a => {
  const f = fixture(); const pending = deferred(); f.props.authorize = () => pending.promise;
  await f.component.prepare(); const operation = f.component.renew();
  f.component.epoch++; pending.resolve('synthetic-password'); await operation;
  a.equal(f.calls.filter(c => c[0] === 'renew').length, 0); a.end();
});
test('late response after unmount cannot show success in another listing', async a => {
  const f = fixture(); const pending = deferred(); f.props.api.renewMarketListing = () => pending.promise;
  await f.component.prepare(); const operation = f.component.renew();
  await Promise.resolve(); f.component.componentWillUnmount(); pending.resolve(confirmed); await operation;
  a.equal(f.component.state.done, false); a.end();
});
test('renewal error reads cached state but never retries a write automatically', async a => {
  const f = fixture(); let writes = 0;
  f.props.api.renewMarketListing = async () => {writes++; throw Error('Response lost');};
  await f.component.prepare(); await f.component.renew();
  a.equal(writes, 1); a.equal(f.component.state.error, 'Response lost');
  a.equal(f.component.state.done, false); a.equal(f.component.state.quote, null);
  a.deepEqual(f.calls, [['state', false]]); a.end();
});
test('unknown and no-expiry listings cannot offer renewal', a => {
  const f = fixture();
  a.notOk(markup(f.component).includes('Renew on market'));
  f.component.state.market = {...confirmed, expiresAt: null};
  const html = markup(f.component); a.ok(html.includes('No expiry set')); a.notOk(html.includes('Renew on market'));
  a.end();
});

test('retrying an already authorized request does not unlock the wallet again', async a => {
  const f = fixture(); let unlocked = false;
  f.props.authorize = async () => {unlocked = true;};
  await f.component.prepare(); f.component.state.quote.retry = true;
  await f.component.renew();
  a.equal(unlocked, false); a.equal(f.calls.filter(c => c[0] === 'renew').length, 1); a.end();
});
