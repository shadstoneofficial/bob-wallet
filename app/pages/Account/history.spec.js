import React from 'react';
import {mount} from 'enzyme';
import {Provider} from 'react-redux';
import {MemoryRouter} from 'react-router-dom';
import {createMemoryHistory} from 'history';
import test from 'tape';
import sinon from 'sinon';
import dbClient from '../../utils/dbClient';
import reducers from '../../ducks';
import {I18nContext, predefinedLanguageItems, translateLocale} from '../../utils/i18n';
import Account from './index';

function historyPage(locale, isFetching, transactions = new Map(), progress = null) {
  const state = reducers(createMemoryHistory())(undefined, {type: '@@init'});
  state.node.chain.progress = 1;
  state.node.newBlockStatus = progress;
  Object.assign(state.wallet, {
    wid: 'fixture', network: 'regtest', initialized: true, balanceReady: true,
    isFetching, transactions, balance: {...state.wallet.balance, spendable: 1000000},
  });
  const store = {getState: () => state, subscribe: () => () => {}, dispatch: () => {}};
  const t = (key, ...args) => translateLocale(locale, null, key, ...args);
  // Keep the real history lifecycle, without Account analytics or a live wallet.
  const sandbox = sinon.createSandbox();
  let page;
  try {
    sandbox.stub(Account.WrappedComponent.prototype, 'componentDidMount');
    sandbox.stub(dbClient, 'get').resolves(5);
    page = mount(
      <Provider store={store}><MemoryRouter>
        <I18nContext.Provider value={{t, locale}}><Account /></I18nContext.Provider>
      </MemoryRouter></Provider>
    );
    return page.find('.account__transactions').getDOMNode().cloneNode(true);
  } finally {
    page?.unmount();
    sandbox.restore();
  }
}

test('Account translates both loading indicators and clears them on empty history', t => {
  for (const {value: locale} of predefinedLanguageItems) {
    const loading = historyPage(locale, true);
    const expected = translateLocale(locale, null, 'txnsLoading');
    t.equal(loading.querySelector('.account__transactions__loading').textContent, expected, locale);
    t.equal(loading.querySelector('.transactions__empty-list').textContent, expected, locale);
    const progress = translateLocale(locale, null, 'txnsProcessing', 100, 300);
    t.ok(progress.includes('100/300'), locale);
    if (locale !== 'en-US') {
      t.notEqual(expected, translateLocale('en-US', null, 'txnsLoading'));
      t.notEqual(progress, translateLocale('en-US', null, 'txnsProcessing', 100, 300));
    }
  }
  const processing = historyPage('th-TH', true, new Map(), {processed: 100, total: 300});
  t.equal(processing.querySelector('.transactions__empty-list').textContent, 'กำลังประมวลผลธุรกรรม 100/300');
  const empty = historyPage('th-TH', false);
  t.notOk(empty.querySelector('.account__transactions__loading'));
  t.equal(empty.querySelector('.transactions__empty-list').textContent, 'คุณไม่มีธุรกรรมใดๆ');
  t.end();
});

test('Thai Account keeps existing rows visible during a refresh', t => {
  const transactions = new Map([['receipt', {
    id: 'receipt', type: 'RECEIVE', date: 1, value: 1000000, meta: {from: 'fixture'},
  }]]);
  for (const fetching of [true, false]) {
    const history = historyPage('th-TH', fetching, transactions);
    t.equal(history.textContent.includes('กำลังโหลดประวัติการทำธุรกรรม...'), fetching);
    t.notOk(history.querySelector('.transactions__empty-list'));
    t.equal(history.querySelector('.transaction__balance-after').textContent,
      'ยอดที่ใช้ได้หลังทำรายการ 1.000000 HNS');
  }
  t.end();
});
