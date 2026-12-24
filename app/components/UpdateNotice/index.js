import React from 'react';
import {Link} from 'react-router-dom';
import {makeClient} from '../../background/ipc/ipc';
import {I18nContext} from '../../utils/i18n';
const client = makeClient(() => require('electron').ipcRenderer, 'Updates', ['getState'], 5000);
export default class UpdateNotice extends React.Component {
  static contextType = I18nContext;
  state = {};
  componentDidMount() {
    if (require('electron').app?.isAcceptance === true) return;
    this.mounted = true;
    this.poll();
  }
  componentWillUnmount() { this.mounted = false; clearTimeout(this.timer); }
  poll = async () => {
    try {
      const next = await client.getState();
      if (this.mounted) this.setState({stage: next.stage, target: next.target});
    } catch (_) {
      if (this.mounted) this.setState({stage: 'unavailable', target: null});
    }
    if (this.mounted) this.timer = setTimeout(this.poll, 5000);
  };
  render() {
    const {stage, target} = this.state;
    if (!target || !['available', 'downloading', 'downloaded', 'downloadFailed', 'installFailed'].includes(stage)) return null;
    const {t} = this.context;
    return <div className="sidebar__footer__row" aria-live="polite">
      <Link className="sidebar__footer__update-notif" to="/settings/general">
        {t(stage === 'downloaded' ? 'updatesInstall' : 'updateAvailable')} ({target})
      </Link>
    </div>;
  }
}
