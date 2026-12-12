import React, { Component } from 'react';
import { connect } from 'react-redux';
import PropTypes from 'prop-types';
import c from 'classnames';
import * as walletActions from '../../ducks/walletActions';
import './login.scss';
import Submittable from '../../components/Submittable';
import { Link, Redirect } from 'react-router-dom';
import Dropdown from '../../components/Dropdown';
import { withRouter } from 'react-router';
import walletClient from "../../utils/walletClient";
import {I18nContext} from "../../utils/i18n";
import {clearDeeplink, setDeeplinkParams} from '../../ducks/app';

@withRouter
@connect(
  (state) => ({
    wallets: state.wallet.wallets,
    walletsDetails: state.wallet.walletsDetails,
    pendingDeeplink: state.app.deeplink,
    deeplinkParams: state.app.deeplinkParams,
  }),
  dispatch => ({
    unlockWallet: (name, passphrase) => dispatch(walletActions.unlockWallet(name, passphrase)),
    verifyPhrase: (passphrase) => dispatch(walletActions.verifyPhrase(passphrase)),
    fetchWallet: () => dispatch(walletActions.fetchWallet()),
    clearDeeplink: () => dispatch(clearDeeplink()),
    openShakedexBuyDeeplink: (message) => {
      const url = new URL(message);
      const params = url.searchParams;
      const presignJSONString = params.get('presign');
      const name = params.get('name');

      if (!presignJSONString) {
        throw new Error('Shakedex buy link is missing its listing proof.');
      }

      dispatch(setDeeplinkParams({
        presignJSONString,
        name,
        openedAt: Date.now(),
      }));
    },
  }),
)
export default class AccountLogin extends Component {
  static propTypes = {
    unlockWallet: PropTypes.func.isRequired,
    verifyPhrase: PropTypes.func.isRequired,
    fetchWallet: PropTypes.func.isRequired,
    clearDeeplink: PropTypes.func.isRequired,
    openShakedexBuyDeeplink: PropTypes.func.isRequired,
  };

  static defaultProps = {
    className: '',
  };

  static contextType = I18nContext;

  state = {
    passphrase: '',
    showError: false,
    chosenWallet: 0,
  };

  async handleLogin(passphrase) {
    const {wallets} = this.props;

    try {
      const walletName = wallets[this.state.chosenWallet];
      await this.props.unlockWallet(
        walletName,
        passphrase,
      );
      await this.props.fetchWallet();
      await this.props.verifyPhrase(passphrase);
      if (this.props.pendingDeeplink) {
        const pendingDeeplink = this.props.pendingDeeplink;
        this.props.clearDeeplink();
        this.props.openShakedexBuyDeeplink(pendingDeeplink);
        this.props.history.push('/exchange');
      } else if (this.props.deeplinkParams && this.props.deeplinkParams.presignJSONString) {
        this.props.history.push('/exchange');
      } else if (new URLSearchParams(this.props.location.search).get('next') === 'updates') {
        // Consume the menu destination only after successful authentication.
        this.props.history.replace('/settings/general');
      } else {
        this.props.history.push('/overview');
      }
      await walletClient.lock();
    } catch (error) {
      return this.setState({showError: true});
    }
  }

  render() {
    const {walletsDetails} = this.props;
    const {passphrase, showError} = this.state;
    const {t} = this.context;

    if (!this.props.wallets.length) {
      return <Redirect to="/funding-options" />;
    }

    return (
      <div className="login">
        <div className="login_header_text">{t('loginTitle')}</div>
        <Submittable onSubmit={() => this.handleLogin(passphrase)}>
          <Dropdown
            items={this.props.wallets.map((w) => ({
              label: (walletsDetails[w] && walletsDetails[w].displayName) || w,
            }))}
            currentIndex={this.state.chosenWallet}
            onChange={(i) => this.setState({ chosenWallet: i })}
          />
          <div>
            <input
              className={c("login_password_input", {
                "login_password_input--error": showError,
              })}
              type="password"
              placeholder={t('passwordInputPlaceholder')}
              onChange={(e) =>
                this.setState({ passphrase: e.target.value, showError: false })
              }
              value={passphrase}
              autoFocus
            />
          </div>
          <div className="login_password_error">
            {showError && t('loginError')}
          </div>
        </Submittable>
        <button
          className="extension_cta_button login_cta"
          onClick={() => this.handleLogin(passphrase)}
        >
          {t('unlockWallet')}
        </button>
        <div className="login_subheader_text">{t('forgotPassword')}</div>
        <Link
          to="/import-seed/phrase"
          className="login_subheader_text login_subheader_text__accent"
        >
          {t('restoreWithSeed')}
        </Link>
        <Link
          to="/funding-options"
          className="login_subheader_text login_subheader_text__accent"
        >
          {t('createNewWallet')}
        </Link>
      </div>
    );
  }
}
