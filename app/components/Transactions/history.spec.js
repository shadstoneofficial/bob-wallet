import test from 'tape';
import React from 'react';
import sinon from 'sinon';
import dbClient from '../../utils/dbClient';
import {renderToStaticMarkup} from 'react-dom/server';
import {translateLocale, predefinedLanguageItems, I18nContext} from '../../utils/i18n';
import Transactions from './index';
import {Provider} from 'react-redux';
import {MemoryRouter} from 'react-router-dom';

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
    id: String(day), date: day, type: 'RECEIVE', value: 1000000, meta: {from: 'fixture-' + day},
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
    const root = document.createElement('div');
    root.innerHTML = html;
    const rows = Array.from(root.querySelectorAll('.transaction__container'), row => [
      row.querySelector('.transaction__party').textContent.trim(),
      row.querySelector('.transaction__balance-after').textContent.trim(),
    ]);
    t.deepEqual(rows, (sortBy ? [1, 2, 3] : [3, 2, 1]).map(n => [
      'fixture-' + n, 'ยอดที่ใช้ได้หลังทำรายการ ' + n + '.000000 HNS',
    ]));
    t.false(html.includes('Spendable after'));
  }
  t.end();
});

test('a delayed page size cannot block history or start another request after navigation', async t => {
  let resolve;
  const read = sinon.stub(dbClient, 'get').returns(new Promise(done => {resolve = done;}));
  try {
    const fetchTransactions = sinon.spy();
    const history = new Transactions.WrappedComponent({fetchTransactions});
    history.setState = sinon.spy();
    const mounted = history.componentDidMount();
    t.equal(fetchTransactions.callCount, 1, 'requests history without waiting for preferences');
    history.componentWillUnmount();
    resolve(20);
    await mounted;
    t.equal(fetchTransactions.callCount, 1, 'no late fetch');
    t.false(history.setState.called, 'no state update after leaving history');
  } finally {
    read.restore();
  }
  t.end();
});

test('history restores the preferred page size and tolerates a failed read', async t => {
  const read = sinon.stub(dbClient, 'get');
  read.onFirstCall().resolves(20);
  read.onSecondCall().rejects(new Error('preference unavailable'));
  try {
    for (const expected of [20, 5]) {
      const fetchTransactions = sinon.spy();
      const history = new Transactions.WrappedComponent({fetchTransactions});
      history.setState = patch => {history.state = {...history.state, ...patch};};
      await history.componentDidMount();
      t.equal(history.state.itemsPerPage, expected);
      t.equal(fetchTransactions.callCount, 1);
      history.componentWillUnmount();
    }
  } finally {
    read.restore();
  }
  t.end();
});

test('a late page size read cannot overwrite the user’s new selection', async t => {
  let resolve;
  const read = sinon.stub(dbClient, 'get').returns(new Promise(done => {resolve = done;}));
  const write = sinon.stub(dbClient, 'put').resolves();
  try {
    const history = new Transactions.WrappedComponent({fetchTransactions: sinon.spy()});
    history.setState = patch => {history.state = {...history.state, ...patch};};
    const mounted = history.componentDidMount();
    await history.selectPageSize(10);
    resolve(50);
    await mounted;
    t.equal(history.state.itemsPerPage, 10);
    t.true(write.calledOnceWithExactly('main-tx-items-per-page', 10));
    history.componentWillUnmount();
  } finally {
    write.restore();
    read.restore();
  }
  t.end();
});
