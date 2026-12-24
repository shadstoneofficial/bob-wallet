import React from 'react';
import test from 'tape';
import sinon from 'sinon';
import {mount} from 'enzyme';
import {renderToStaticMarkup} from 'react-dom/server';
import {Provider} from 'react-redux';
import {MemoryRouter} from 'react-router-dom';
import {createMemoryHistory} from 'history';
import reducers from '../../ducks';
import {setUpdateStage} from '../../ducks/app';
import Overview from './index';
import DomainManager from '../DomainManager';
import Expiring from '../Expiring';
import {act} from 'react-dom/test-utils';
import {I18nContext} from '../../utils/i18n';
import SelectRescanStrategy from '../Onboarding/SelectRescanStrategy';
import {RecoveryHealth, recoveryHealth} from './RecoveryHealth';
import walletClient from '../../utils/walletClient';
import reducer, {getMyNames} from '../../ducks/myDomains';
import {INVALIDATE_WALLET_REQUESTS} from '../../ducks/walletReducer';

const context = {t: key => key};
const fixture = () => ({
  node: {network: 'main', isRunning: true, spv: true, apiKey: 'PRIVATE',
    chain: {synced: true, height: 360864, bestPeerHeight: 360864, tip: 'PRIVATE'}},
  wallet: {wid: 'PRIVATE', network: 'main', walletHeight: 360864, walletsDetails: {},
    transactions: new Map([['PRIVATE', {value: 987654321}]]), balanceReady: true,
    balance: {confirmed: 987654321}, receiveAddress: 'PRIVATE', accountKey: 'PRIVATE',
    rescanStatus: 'idle', activeRescanRequestIds: ['PRIVATE']},
  myDomains: {lookup: 'owned found', names: {PRIVATE: {}}, errorMessage: 'PRIVATE'},
  storage: {blocked: false, source: 'PRIVATE'},
});

test('SPV import defaults to block zero and requires explicit valid alternatives', t => {
  const requests = [];
  const wrapper = mount(<I18nContext.Provider value={context}>
    <SelectRescanStrategy currentStep={8} totalSteps={8} onBack={() => {}}
      onCancel={() => {}} onNext={height => requests.push(height)} />
  </I18nContext.Provider>);
  const submit = () => wrapper.find('button').simulate('click');
  const choose = mode => wrapper.find('input[value="' + mode + '"]').simulate('change');
  t.equal(wrapper.find('input[value="full"]').prop('checked'), true);
  submit();
  t.deepEqual(requests, [0]);
  choose('year');
  t.equal(wrapper.find('select').prop('value'), '');
  t.true(wrapper.find('button').prop('disabled'));
  wrapper.find('select').simulate('change', {target: {value: '2021'}});
  submit();
  t.equal(requests[1], 288 * 144, '2021 uses the 45-day buffer');
  wrapper.find('select').simulate('change', {target: {value: '2020'}});
  submit();
  t.equal(requests[2], 0);
  choose('height');
  for (const value of ['', '-1', '1e5', '7.4', '4294967296']) {
    wrapper.find('input[type="text"]').simulate('change', {target: {value}});
    t.true(wrapper.find('button').prop('disabled'), 'reject ' + value);
  }
  wrapper.find('input[type="text"]').simulate('change', {target: {value: '12345'}});
  submit();
  choose('full');
  submit();
  t.deepEqual(requests.slice(3), [12345, 0]);
  wrapper.unmount();
  t.end();
});

test('recovery report limits fields and distinguishes a synced chain from wallet recovery', t => {
  const state = fixture();
  const check = () => recoveryHealth(state);
  t.match(check().report, /Import range requested this session unknown/);
  t.false(/PRIVATE|987654321/.test(check().report));
  state.wallet.walletsDetails.PRIVATE = {importScope: 'limited'};
  t.equal(check().guidance, 'recoveryLimited');
  state.wallet.walletHeight = 0;
  t.match(check().report, /Wallet height 0\n/);
  t.equal(check().guidance, 'recoveryWait');
  state.wallet.walletHeight = 360864;
  state.node.chain.bestPeerHeight++;
  t.match(check().report, /Chain syncing/);
  state.wallet.rescanStatus = 'scanning';
  state.wallet.rescanHeight = 400000;
  t.match(check().report, /Rescan scanning \/ target 400000/);
  state.wallet.rescanStatus = 'failed';
  t.equal(check().guidance, 'walletRescanFailed');
  state.storage.blocked = true;
  t.equal(check().guidance, 'storageErrorSyncStatus');
  state.node.network = state.wallet.network = 'PRIVATE';
  state.wallet.walletsDetails.PRIVATE.importScope = state.myDomains.lookup = 'PRIVATE';
  state.wallet.rescanStatus = state.wallet.walletHeight = state.node.chain.height = 'PRIVATE';
  state.node.chain.bestPeerHeight = -1;
  t.false(/PRIVATE|987654321|-1/.test(check().report));
  t.match(check().report, /Network unknown/);
  t.end();
});

test('copy requires user action, matches the preview exactly and handles denial', async t => {
  const original = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  const writeText = sinon.stub().resolves();
  Object.defineProperty(navigator, 'clipboard', {configurable: true, value: {writeText}});
  const wrapper = mount(<I18nContext.Provider value={context}>
    <RecoveryHealth {...recoveryHealth(fixture())} />
  </I18nContext.Provider>);
  try {
    t.false(writeText.called);
    const click = async () => {
      await act(async () => { await wrapper.find('button').prop('onClick')(); });
      wrapper.update();
    };
    await click();
    t.true(writeText.calledOnceWithExactly(wrapper.find('pre').text()));
    t.equal(wrapper.find('[role="status"]').text(), 'recoveryCopied');
    writeText.rejects(new Error('PRIVATE'));
    await click();
    t.equal(wrapper.find('[role="status"]').text(), 'recoveryCopyFailed');
    t.false(wrapper.text().includes('PRIVATE'));
  } finally {
    wrapper.unmount();
    if (original) Object.defineProperty(navigator, 'clipboard', original);
    else delete navigator.clipboard;
  }
  t.end();
});

test('name lookup separates no records, filters, ownership, failure and stale wallets', async t => {
  const state = fixture();
  state.myDomains = reducer(undefined, {});
  const dispatch = action => {state.myDomains = reducer(state.myDomains, action);};
  const load = refresh => getMyNames(refresh)(dispatch, () => state);
  const names = sinon.stub(walletClient, 'getNames');
  const coin = sinon.stub(walletClient, 'getCoin');
  const record = {height: 1, name: 'PRIVATE', owner: {hash: 'PRIVATE', index: 0}};
  try {
    names.resolves([]);
    await load();
    t.equal(state.myDomains.lookup, 'no records');
    names.resolves([{...record, height: 360863}]);
    await load();
    t.equal(state.myDomains.lookup, 'auction filter only');
    names.resolves([record]);
    coin.resolves(null);
    await load();
    t.equal(state.myDomains.lookup, 'no owned coins');
    coin.rejects(new Error('PRIVATE'));
    await load();
    t.equal(recoveryHealth(state).guidance, 'recoveryLookupFailed');
    t.match(recoveryHealth(state).report, /ownership check failed/);
    t.false(recoveryHealth(state).report.includes('PRIVATE'));
    names.rejects(new Error('PRIVATE'));
    await load();
    t.equal(state.myDomains.lookup, 'read failed');
    names.resolves(Array.from({length: 2000}, (_, i) => ({...record, name: 'PRIVATE' + i})));
    coin.resolves({});
    await load();
    t.equal(Object.keys(state.myDomains.names).length, 2000);
    t.match(recoveryHealth(state).report, /Name lookup owned found/);
    t.false(/PRIVATE|2000/.test(recoveryHealth(state).report));
    let finish;
    names.returns(new Promise(resolve => {finish = resolve;}));
    const old = load();
    names.resolves([]);
    await load(true);
    finish([record]);
    await old;
    t.equal(state.myDomains.lookup, 'no records', 'post-scan refresh wins');
    names.resolves([record]);
    coin.returns(new Promise(resolve => {finish = resolve;}));
    const pending = load();
    await Promise.resolve();
    dispatch({type: INVALIDATE_WALLET_REQUESTS});
    finish({});
    await pending;
    t.deepEqual(state.myDomains.names, {});
    t.equal(state.myDomains.lookup, 'unknown');
  } finally {
    names.restore();
    coin.restore();
  }
  t.end();
});

test('failed ownership lookup cannot present a cached expiration or an empty wallet as current', t => {
  const state = reducers(createMemoryHistory())(undefined, {type: '@@init'});
  const data = fixture();
  Object.assign(state.node, data.node);
  Object.assign(state.wallet, data.wallet);
  state.myDomains = {...state.myDomains, lookup: 'ownership check failed',
    errorMessage: 'ownership check failed', names: {stale: {renewal: 360864}}};
  const store = {getState: () => state, subscribe: () => () => {}, dispatch: () => {}};
  const render = page => renderToStaticMarkup(<Provider store={store}><MemoryRouter>
    <I18nContext.Provider value={context}>{page}</I18nContext.Provider>
  </MemoryRouter></Provider>);
  const overview = render(<Overview />);
  for (const label of ['overviewOwnedNames', 'overviewExpiringSoon']) {
    t.match(overview, new RegExp(label + '</span><span[^>]*>overviewHealthUnknown</span>'));
  }
  for (const names of [state.myDomains.names, {}]) {
    state.myDomains = {...state.myDomains, names};
    const page = render(<Expiring />);
    t.match(page, /recoveryLookupFailed/);
    t.match(page, />retry<\/button>/);
    t.false(/expiringEmpty|>stale</.test(page));
    const manager = render(<DomainManager />);
    t.match(manager, /recoveryLookupFailed/);
    t.match(manager, />retry<\/button>/);
    t.false(/domain-manager__page-control|domainManagerEmpty|>stale</.test(manager));
  }
  state.myDomains = {...state.myDomains, names: {stale: {renewal: 360864}},
    isFetching: true, lookup: 'loading', errorMessage: ''};
  t.false(render(<DomainManager />).includes('domain-manager__page-control'),
    'hide cached pagination until the retry resolves');
  t.end();
});

test('Overview renders the actual zero wallet height beside a synced chain', t => {
  const state = reducers(createMemoryHistory())(undefined, {type: '@@init'});
  const data = fixture();
  Object.assign(state.node, data.node);
  Object.assign(state.wallet, data.wallet, {walletHeight: 0, balanceReady: false});
  const store = {getState: () => state, subscribe: () => () => {}, dispatch: () => {}};
  const strings = {t: (key, ...args) => [key, ...args].join(' ')};
  const html = renderToStaticMarkup(<Provider store={store}><MemoryRouter>
    <I18nContext.Provider value={strings}><Overview /></I18nContext.Provider>
  </MemoryRouter></Provider>);
  t.match(html, /overviewHealthHeights 360864 0/);
  t.false(html.includes('overviewHealthSynchronized'));
  t.match(html, /recoveryCopy/);
  t.match(html, /Wallet height 0/);
  t.end();
});

test('Overview only says up to date after a successful updater check', t => {
  const reduce = reducers(createMemoryHistory());
  let state = reduce(undefined, {type: '@@init'});
  const store = {getState: () => state, subscribe: () => () => {}, dispatch: () => {}};
  for (const [stage, key] of [
    [null, 'overviewUpdatesUnchecked'], ['disabled', 'overviewUpdatesDisabled'],
    ['checking', 'checking'], ['current', 'overviewHealthUpToDate'],
    ['available', 'overviewHealthUpdateAvailable'], ['downloaded', 'overviewUpdatesDownloaded'],
    ['error', 'overviewUpdatesFailed'], ['unavailable', 'unavailable'],
    ['installFailed', 'overviewUpdatesFailed'], ['unexpected', 'overviewHealthUnknown'],
  ]) {
    if (stage) state = reduce(state, setUpdateStage(stage));
    const html = renderToStaticMarkup(<Provider store={store}><MemoryRouter>
      <I18nContext.Provider value={context}><Overview /></I18nContext.Provider>
    </MemoryRouter></Provider>);
    t.ok(html.includes('overviewHealthUpdates</span><span class="overview__card-value">' + key + '</span>'), stage || 'initial');
    t.equal(html.includes('overviewHealthUpToDate'), stage === 'current');
  }
  t.end();
});
