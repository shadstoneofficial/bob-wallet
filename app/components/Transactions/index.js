import React, { Component } from 'react';
import { connect } from 'react-redux';
import PropTypes from 'prop-types';
import c from 'classnames';
import fs from 'fs';

import Transaction from './Transaction';
import './index.scss';
import { fetchTransactions } from '../../ducks/walletActions';
import Dropdown from '../Dropdown';
import BidSearchInput from '../BidSearchInput';
import Fuse from '../../vendor/fuse';
import dbClient from "../../utils/dbClient";
import walletClient from "../../utils/walletClient";
import {I18nContext} from "../../utils/i18n";
import { debounce } from '../../utils/throttle';
import { displayBalance } from '../../utils/balances';

const {dialog} = require('electron');

const ITEM_PER_DROPDOWN = [
  { label: '5', value: 5 },
  { label: '10', value: 10 },
  { label: '20', value: 20 },
  { label: '50', value: 50 },
];

const TX_VIEW_ITEMS_PER_PAGE_KEY = 'main-tx-items-per-page';

@connect(
  (state) => ({
    transactions: state.wallet.transactions,
    walletHeight: state.wallet.walletHeight,
    spendableBalance: state.wallet.balance.spendable,
    isFetching: state.wallet.isFetching,
    transactionStatus: state.node.newBlockStatus,
    walletRequestGeneration: state.wallet.requestGeneration || 0,
  }),
  (dispatch) => ({
    fetchTransactions: () => dispatch(fetchTransactions()),
  })
)
export default class Transactions extends Component {
  static propTypes = {
    transactions: PropTypes.instanceOf(Map).isRequired,
    walletHeight: PropTypes.number.isRequired,
    spendableBalance: PropTypes.number,
    isFetching: PropTypes.bool.isRequired,
    transactionStatus: PropTypes.shape({
      processed: PropTypes.number.isRequired,
      total: PropTypes.number.isRequired,
    }),
    walletRequestGeneration: PropTypes.number.isRequired,
  };

  static contextType = I18nContext;

  async componentDidMount() {
    // History can load with the default page size while the preference is read.
    this.restorePageSize = true;
    this.props.fetchTransactions();

    let saved;
    try {
      saved = await dbClient.get(TX_VIEW_ITEMS_PER_PAGE_KEY);
    } catch {
      return; // A missing preference must not block wallet history.
    }
    if (this.restorePageSize && ITEM_PER_DROPDOWN.some(item => item.value === saved)) {
      this.setState({itemsPerPage: saved, currentPageIndex: 0});
    }
  }

  async componentDidUpdate(prevProps, prevState) {

    if (this.props.walletRequestGeneration !== prevProps.walletRequestGeneration) {
      this.refreshTransactions.cancel();
      this.props.fetchTransactions();
      return;
    }

    // Refresh transactions on new blocks
    if (this.props.walletHeight !== prevProps.walletHeight) {
      this.refreshTransactions();
    }

    if (
      this.props.transactions.size !== prevProps.transactions.size
      || this.props.spendableBalance !== prevProps.spendableBalance
    ) {
      this.fuse = null;
    }
  }

  componentWillUnmount() {
    this.restorePageSize = false;
    this.refreshTransactions.cancel();
  }

  selectPageSize = async itemsPerPage => {
    // A late read must not undo a choice made on the current screen.
    this.restorePageSize = false;
    this.setState({itemsPerPage, currentPageIndex: 0});
    try {
      await dbClient.put(TX_VIEW_ITEMS_PER_PAGE_KEY, itemsPerPage);
    } catch {
      console.warn('Could not save the transaction history page size.');
    }
  };

  refreshTransactions = debounce(() => this.props.fetchTransactions(), 5000)

  state = {
    currentPageIndex: 0,
    itemsPerPage: 5,
    sortBy: 0,
    query: '',
  };

  handleOnChange = e => this.setState({ query: e.target.value, currentPageIndex: 0 });

  onExport = async () => {
    const headers = ['time', 'txhash', 'fee', 'type', 'value', 'spendable_balance_after', 'domains'];
    let csvData = headers.join(',') + '\n';

    for (const tx of this.getTransactionsWithBalances()) {
      const row = {
        time: new Date(tx.date).toISOString(),
        txhash: tx.id,
        fee: tx.fee,
        type: tx.type,
        value: getTransactionDelta(tx) / 1e6,
        spendable_balance_after: typeof tx.balanceAfter === 'number' ? tx.balanceAfter / 1e6 : '',
        domains: tx.domains?.join(', ') || tx.meta.domain || '',
      }
      csvData += headers.map(key => `"${row[key]}"`).join(',') + '\n'
    }

    const savePath = dialog.showSaveDialogSync({
      filters: [{name: 'spreadsheet', extensions: ['csv']}],
    });
    if (savePath) {
      fs.writeFile(savePath, csvData, (err) => {
        if (err) {
          throw err;
        }
      });
    }
  }

  getTransactionsWithBalances() {
    const transactions = Array.from(this.props.transactions.values())
      .sort((a, b) => b.date - a.date);

    let runningBalance = Number(this.props.spendableBalance) || 0;
    return transactions.map(tx => {
      const txWithBalance = {
        ...tx,
        balanceAfter: runningBalance,
      };
      runningBalance -= getTransactionDelta(tx);
      return txWithBalance;
    });
  }

  getTransactions() {
    const { sortBy, query } = this.state;
    let transactions = this.getTransactionsWithBalances();

    if (!this.fuse) {
      this.fuse = new Fuse(transactions, {
        keys: ['id', 'meta.to', 'meta.from', 'type', 'meta.domain', 'value', 'balanceAfter'],
        shouldSort: false,
        threshold: .3,
      });
    }

    if (query) {
      transactions = this.fuse.search(query);
    }

    transactions = sortBy === 1
      ? transactions.reverse()
      : transactions;

    return transactions;
  }

  render() {
    const { currentPageIndex, itemsPerPage } = this.state;
    const {t} = this.context;
    let i = currentPageIndex * itemsPerPage;
    let result = [];
    const len = i + itemsPerPage;

    const transactions = this.getTransactions();

    if (!transactions.length) {
      const {isFetching, transactionStatus} = this.props;
      let message = t('txnsEmpty');
      if (isFetching) {
        message = transactionStatus
          ? t('txnsProcessing', transactionStatus.processed, transactionStatus.total)
          : t('txnsLoading');
      }
      result.push(
        <div key="empty" className="transactions__empty-list">
          {message}
        </div>
      );
    }

    for (;i < len; i++) {
      const tx = transactions[i];
      if (tx) {
        result.push(
          <div className="transaction__container" key={tx.id+tx.pending}>
            <Transaction transaction={tx} />
          </div>
        );
      }
    }

    return (
      <div className="transactions">
        <div className="transactions__header">
          <div className="transactions__balance-summary">
            <div className="transactions__balance-summary__label">{t('txnsCurrentSpendable')}</div>
            <div className="transactions__balance-summary__value">
              {displayBalance(this.props.spendableBalance || 0)} HNS
            </div>
          </div>
          <BidSearchInput
            className="transactions__search"
            placeholder={t('txnsSearchPlaceholder')}
            onChange={this.handleOnChange}
            value={this.state.query}
          />
          <div className="transactions__go-to">
            <div className="transactions__go-to__text">{t('sortBy')}:</div>
            <Dropdown
              className="transactions__go-to__dropdown transactions__sort-by__dropdown"
              items={[
                {label: t('txnsDateDescending')},
                {label: t('txnsDateAscending')},
              ]}
              onChange={sortBy => this.setState({ sortBy })}
              currentIndex={this.state.sortBy}
            />
          </div>
          <div className="transactions__export">
            <button
              className="watching__download"
              onClick={this.onExport}
            >
              {t('export')}
            </button>
          </div>
        </div>
        {result}
        {this.renderPageNumbers(transactions)}
      </div>
    );
  }

  renderGoTo(transactions) {
    const {t} = this.context;
    const { currentPageIndex, itemsPerPage } = this.state;
    const totalPages = Math.ceil(transactions.length / itemsPerPage);
    return (
      <div className="transactions__page-control__dropdowns">
        <div className="transactions__go-to">
          <div className="transactions__go-to__text">{t('itemsPerPage')}:</div>
          <Dropdown
            className="transactions__go-to__dropdown transactions__items-per__dropdown"
            items={ITEM_PER_DROPDOWN}
            onChange={this.selectPageSize}
            currentIndex={ITEM_PER_DROPDOWN.findIndex(({ value }) => value === this.state.itemsPerPage)}
          />
        </div>
        <div className="transactions__go-to">
          <div className="transactions__go-to__text">{t('page')}</div>
          <Dropdown
            className="transactions__go-to__dropdown"
            items={Array(totalPages).fill(0).map((_, i) => ({ label: `${i + 1}` }))}
            onChange={currentPageIndex => this.setState({ currentPageIndex })}
            currentIndex={currentPageIndex}
          />
          <div className="transactions__go-to__total">{t('paginationOf', String(totalPages))}</div>
        </div>
      </div>
    )
  }

  renderPageNumbers(transactions) {
    const { currentPageIndex, itemsPerPage } = this.state;
    const totalPages = Math.ceil(transactions.length / itemsPerPage);
    const pageIndices = getPageIndices(transactions, itemsPerPage, currentPageIndex);

    return (
      <div className="transactions__page-control">
        <div className="transactions__page-control__numbers">
          <div
            className="transactions__page-control__start"
            onClick={() => this.setState({
              currentPageIndex: Math.max(currentPageIndex - 1, 0),
            })}
          />
          {pageIndices.map((pageIndex, i) => {
            if (pageIndex === '...') {
              return (
                <div key={`${pageIndex}-${i}`} className="transactions__page-control__ellipsis">...</div>
              );
            }

            return (
              <div
                key={`${pageIndex}-${i}`}
                className={c('transactions__page-control__page', {
                  'transactions__page-control__page--active': currentPageIndex === pageIndex,
                })}
                onClick={() => this.setState({ currentPageIndex: pageIndex })}
              >
                {pageIndex + 1}
              </div>
            )
          })}
          <div
            className="transactions__page-control__end"
            onClick={() => this.setState({
              currentPageIndex: Math.min(currentPageIndex + 1, totalPages - 1),
            })}
          />
        </div>
        {this.renderGoTo(transactions)}
      </div>
    );
  }
}

//TODO: Connect component to Redux and grab transactionsOrder directly

function getPageIndices(transactions, itemsPerPage, currentPageIndex) {
  const totals = Math.ceil(transactions.length / itemsPerPage);
  const results = [];

  if (totals < 7) {
    return Array(totals)
      .fill(0)
      .map((_, n) => n);
  }

  results.push(0);

  for (let i = currentPageIndex - 1; i < currentPageIndex + 2; i++) {
    if (i >= 0 && i < totals) {
      results.push(i);
    }
  }

  results.push(totals - 1);
  const pageIndices = [ ...new Set(results) ];

  const answer = [];
  pageIndices.forEach((pageIndex, index) => {
    if (index === 0) {
      answer.push(pageIndex);
      return;
    }

    if (pageIndices[index - 1] + 1 !== pageIndices[index]) {
      answer.push('...');
    }

    answer.push(pageIndex);
  });
  return answer;
}

function isNegativeValue(type) {
  switch (type) {
    // Positive
    case 'RECEIVE':
    case 'COINBASE':
    case 'REDEEM':
    case 'REVEAL':
    case 'REGISTER':
      return false;

    // Neutral
    case 'UPDATE':
    case 'RENEW':
    case 'OPEN':
    case 'FINALIZE':
    case 'CLAIM':
      return false;

    // Negative
    case 'SEND':
    case 'BID':
      return true;

    // Should not reach here
    default:
      return false;
  }
}

function getTransactionDelta(tx) {
  if (!tx) {
    return 0;
  }

  switch (tx.type) {
    case 'SEND':
    case 'BID':
      return -tx.value;
    case 'FINALIZE':
    case 'TRANSFER':
      return tx.value;
    default:
      return isNegativeValue(tx.type) ? -tx.value : tx.value;
  }
}
