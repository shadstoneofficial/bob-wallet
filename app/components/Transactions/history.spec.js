import test from 'tape';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {translateLocale, predefinedLanguageItems} from '../../utils/i18n';
import Transactions from './index';

test('transaction labels use the active language without changing date order', t => {
  const history = new Transactions.WrappedComponent({transactions: new Map(), walletHeight: 0});
  const markup = locale => {
    history.context = {t: key => translateLocale(locale, null, key)};
    return renderToStaticMarkup(history.render());
  };
  for (const {value} of predefinedLanguageItems) {
    const html = markup(value);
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
