import test from 'tape';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {translateLocale, predefinedLanguageItems} from '../../utils/i18n';
import Transactions from './index';
import {Provider} from 'react-redux';
import {MemoryRouter} from 'react-router-dom';
import {I18nContext} from '../../utils/i18n';

test('transaction labels use the active language without changing date order', t => {
  const history = new Transactions.WrappedComponent({transactions: new Map(), walletHeight: 0});
  const markup = locale => {
    history.context = {t: key => translateLocale(locale, null, key)};
    return renderToStaticMarkup(history.render());
  };
  for (const {value} of predefinedLanguageItems) {
    const html = markup(value);
    const after = translateLocale(value, null, 'txnsSpendableAfter', '1.000000');
    t.ok(after.includes('1.000000 HNS'), value + ' txnsSpendableAfter');
    if (value !== 'en-US') t.notEqual(after, translateLocale('en-US', null, 'txnsSpendableAfter', '1.000000'));
    for (const key of ['txnsCurrentSpendable', 'txnsDateDescending', 'txnsDateAscending']) {
      const label = translateLocale(value, null, key);
      t.ok(html.includes(label), value + ' ' + key);
      if (value !== 'en-US') t.notEqual(label, translateLocale('en-US', null, key));
    }
  }
  t.ok(markup('th-TH').includes('ยอดที่ใช้ได้ปัจจุบัน'));
  history.props = {...history.props, transactions: new Map([[1, {date: 1, type: 'SEND', value: 1}], [2, {date: 2, type: 'SEND', value: 2}]])};
  t.deepEqual(history.getTransactions().map(tx => tx.date), [2, 1]);
  history.state.sortBy = 1;
  t.deepEqual(history.getTransactions().map(tx => tx.date), [1, 2]);
  t.end();
});

test('Thai transaction rows show the spendable balance after each receipt in either order', t => {
  const receipts = [1, 3, 2].map(day => [day, {
    id: String(day), date: day, type: 'RECEIVE', value: 1000000, meta: {from: 'fixture'},
  }]);
  const history = new Transactions.WrappedComponent({
    transactions: new Map(receipts), spendableBalance: 3000000, walletHeight: 3,
  });
  history.context = {t: (key, ...args) => translateLocale('th-TH', null, key, ...args)};
  const state = {node: {explorer: {}}};
  const store = {getState: () => state, subscribe: () => () => {}, dispatch: () => {}};
  for (const sortBy of [0, 1]) {
    history.state.sortBy = sortBy;
    const html = renderToStaticMarkup(<Provider store={store}><MemoryRouter>
      <I18nContext.Provider value={history.context}>{history.render()}</I18nContext.Provider>
    </MemoryRouter></Provider>);
    const balances = html.match(/ยอดที่ใช้ได้หลังทำรายการ [0-9.]+ HNS/g);
    t.deepEqual(balances, (sortBy ? [1, 2, 3] : [3, 2, 1]).map(n => 'ยอดที่ใช้ได้หลังทำรายการ ' + n + '.000000 HNS'));
    t.false(html.includes('Spendable after'));
  }
  t.end();
});
