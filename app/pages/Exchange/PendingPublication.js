import React, {Component} from 'react';
import moment from 'moment';
import {I18nContext} from '../../utils/i18n';

export default class PendingPublication extends Component {
  static contextType = I18nContext;
  state = {publication: null, busy: false, error: ''};
  epoch = 0;
  mounted = false;
  componentDidMount() {this.mounted = true; this.refresh();}
  componentDidUpdate(previous) {
    if (JSON.stringify(previous.reference) !== JSON.stringify(this.props.reference)) {
      this.epoch++;
      this.setState({publication: null, busy: false, error: ''}, () => this.refresh());
    }
  }
  componentWillUnmount() {this.mounted = false; this.epoch++; clearTimeout(this.timer);}
  refresh = async (retry = false) => {
    if (retry && this.state.busy) return;
    clearTimeout(this.timer);
    const epoch = ++this.epoch;
    const {api, reference} = this.props;
    this.setState({busy: true, error: ''});
    try {
      const publication = await (retry ? api.retryPendingPublication(reference) : api.getPendingPublication(reference));
      if (this.mounted && epoch === this.epoch) this.setState({publication, busy: false});
    } catch (error) {
      if (this.mounted && epoch === this.epoch) this.setState({busy: false, error: error.message});
    } finally {
      if (this.mounted && epoch === this.epoch) this.timer = setTimeout(() => this.refresh(), 60000);
    }
  };
  render() {
    const {t} = this.context;
    const {publication: p, busy, error} = this.state;
    if (p?.status === 'stopped') return null;
    const retryable = ['none', 'rejected', 'exhausted'].includes(p?.status);
    return <div className="exchange-pending-publication" aria-live="polite">
      <div>{t('pendingNoticeTitle')}</div>
      <small>{p ? t(`pendingNotice_${p.status}`, p.host) : t('pendingNoticeLoading')}</small>
      {p?.status === 'retry' && <div><small>{t('pendingNoticeNext', moment(p.nextAttemptAt).utc().format('YYYY-MM-DD HH:mm [UTC]'))}</small></div>}
      {error && <div role="alert">{error}</div>}
      {retryable && this.props.canPublish && <div>
        <small>{t('pendingNoticeHelp', p.host)}</small>
        <button type="button" disabled={busy} onClick={() => this.refresh(true)}>{t('pendingNoticeRetry')}</button>
      </div>}
    </div>;
  }
}
