import React, {Component} from 'react';
import moment from 'moment';
import MiniModal from '../../components/Modal/MiniModal';
import {I18nContext} from '../../utils/i18n';
import {displayBalance} from '../../utils/balances';

const date = seconds => moment(seconds * 1000).utc().format('YYYY-MM-DD HH:mm [UTC]');
const MARKET_MAX_AGE = 5 * 60000;

// This component owns only one scoped listing's UI. Epochs discard late replies
// after wallet/network/channel changes, including A -> B -> A navigation.
export default class MarketListing extends Component {
  static contextType = I18nContext;
  state = {market: null, busy: false, error: '', quote: null, done: false};
  epoch = 0;
  mounted = false;
  componentDidMount() {
    this.mounted = true;
    this.refresh(false);
  }
  componentDidUpdate(previous) {
    if (JSON.stringify(previous.reference) !== JSON.stringify(this.props.reference)
        || previous.revision !== this.props.revision) {
      this.epoch++;
      this.setState({market: null, busy: false, error: '', quote: null, done: false}, () => this.refresh(false));
    }
    this.scheduleClock();
  }
  componentWillUnmount() { this.mounted = false; this.epoch++; clearTimeout(this.clockTimer); }
  scheduleClock = () => {
    clearTimeout(this.clockTimer);
    const {market} = this.state;
    const now = Date.now();
    // Redraw only at a freshness/expiry/retry boundary; no background requests.
    const deadlines = [market?.checkedAt + MARKET_MAX_AGE + 1, market?.retryAfter,
      market?.expiresAt * 1000, (market?.expiresAt - 30 * 86400) * 1000]
      .filter(value => Number.isFinite(value) && value > now);
    if (deadlines.length) this.clockTimer = setTimeout(() => this.forceUpdate(),
      Math.min(2147483647, Math.min(...deadlines) - now));
  };
  current = epoch => this.mounted && epoch === this.epoch;
  refresh = async (force = true) => {
    const epoch = ++this.epoch;
    const reference = this.props.reference;
    this.setState({busy: true, error: '', quote: null, done: false});
    try {
      let market = await this.props.api.getListingMarketState(reference, false);
      if (!this.current(epoch)) return;
      this.setState({market});
      if (force || market.status !== 'confirmed' || Date.now() - market.checkedAt > 60000) {
        market = await this.props.api.getListingMarketState(reference, true);
      }
      if (this.current(epoch)) this.setState({market, busy: false});
    } catch (error) {
      if (this.current(epoch)) this.setState({busy: false, error: error.message, market: {...this.state.market, status: 'unavailable'}});
    }
  };
  prepare = async () => {
    const epoch = ++this.epoch;
    this.setState({busy: true, error: '', done: false});
    try {
      const market = await this.props.api.prepareMarketRenewal(this.props.reference);
      if (this.current(epoch)) this.setState({market, quote: market.quote, busy: false});
    } catch (error) {
      if (this.current(epoch)) this.setState({busy: false, error: error.message, quote: null});
    }
  };
  renew = async () => {
    if (this.state.busy || !this.state.quote) return;
    const epoch = ++this.epoch;
    const {reference, authorize, api} = this.props;
    const quote = this.state.quote;
    this.setState({busy: true, error: ''});
    try {
      const passphrase = quote.retry ? undefined : await authorize();
      if (!this.current(epoch)) return;
      const market = await api.renewMarketListing(reference, quote.id, passphrase);
      if (this.current(epoch)) this.setState({market, quote: null, busy: false, done: true});
    } catch (error) {
      if (!this.current(epoch)) return;
      this.setState({busy: false, quote: null, error: error.message === 'No Password' ? '' : error.message});
      // Read only: never create or resend a renewal as an error-recovery side effect.
      try {
        const market = await api.getListingMarketState(reference, false);
        if (this.current(epoch)) this.setState({market});
      } catch (_) { /* Keep the actionable error and last observation. */ }
    }
  };
  download = async () => {
    const epoch = ++this.epoch;
    const reference = this.props.reference;
    this.setState({busy: true, error: ''});
    try {
      const proof = await this.props.api.downloadMarketProof(reference);
      if (this.current(epoch)) {
        this.props.download(`${reference.name}-market-proof.json`, JSON.stringify(proof));
        this.setState({busy: false});
      }
    } catch (error) {
      if (this.current(epoch)) this.setState({busy: false, error: error.message});
    }
  };
  render() {
    const {t} = this.context;
    const {market, busy, error, quote, done} = this.state;
    const confirmed = market?.status === 'confirmed';
    const stale = market?.stale || !market?.checkedAt || Date.now() - market.checkedAt > MARKET_MAX_AGE;
    const expired = market?.expiresAt && market.expiresAt <= Date.now() / 1000;
    const retryBlocked = market?.retryAfter > Date.now();
    return <div className="exchange-market-listing" aria-live="polite">
      <strong>{t('marketExpiry')}</strong>
      <div>{confirmed && !stale
        ? (market.expiresAt === null ? t('marketNoExpiry') : date(market.expiresAt))
        : t(market?.status === 'not-listed' ? 'marketNotListed' : 'marketExpiryUnavailable')}</div>
      {market?.checkedAt && <small>{t('marketLastChecked', date(market.checkedAt / 1000))}</small>}
      {(!confirmed || stale) && market?.expiresAt && <div>{t('marketLastKnown', date(market.expiresAt))}</div>}
      {confirmed && expired && <div>{t('marketVisibilityExpired')}</div>}
      {confirmed && !expired && market?.expiresAt && market.expiresAt - Date.now() / 1000 <= 30 * 86400
        && <div>{t('marketExpirySoon')}</div>}
      {market?.pending && <div>{t('marketPendingRenewal')}</div>}
      {retryBlocked && <div>{t('marketRetryAfter', date(market.retryAfter / 1000))}</div>}
      {(error || market?.error) && <div className="exchange-submit-confirmation__error" role="alert">{error || market.error}</div>}
      {done && <div role="status">{t('marketRenewed')}</div>}
      <div className="exchange-market-listing__actions">
        <button type="button" disabled={busy} onClick={() => this.refresh()}>{t(busy ? 'marketChecking' : 'marketRefresh')}</button>
        {confirmed && market.expiresAt !== null && this.props.canRenew && <button type="button"
          disabled={busy || retryBlocked} onClick={this.prepare}>{t(market.pending ? 'marketRetryRenewal' : 'marketRenew')}</button>}
        {confirmed && <button type="button" disabled={busy} onClick={this.download}>{t('marketDownload')}</button>}
      </div>
      {quote && <MiniModal title={t('marketRenew')} onClose={() => !busy && this.setState({quote: null})}>
        <p>{quote.name}/ · {quote.host}</p>
        <p>{t('marketRenewDates', date(quote.previousExpiresAt), date(quote.expiresAt))}</p>
        <p>{t('marketCurrentPrice', displayBalance(market.price))}</p>
        <p>{t('marketRenewExplanation')}</p>
        <p>{t('marketRenewSignatureWarning')}</p>
        {quote.retry && <p>{t('marketPendingRenewal')}</p>}
        <div className="place-bid-modal__buttons">
          <button type="button" className="place-bid-modal__cancel" disabled={busy} onClick={() => this.setState({quote: null})}>{t('cancel')}</button>
          <button type="button" className="place-bid-modal__send" disabled={busy} onClick={this.renew}>{t(busy ? 'marketChecking' : quote.retry ? 'marketRetryRenewal' : 'marketConfirmRenewal')}</button>
        </div>
      </MiniModal>}
    </div>;
  }
}
