import test from 'tape';
import {Redirect, Route} from 'react-router-dom';
import {createMemoryHistory} from 'history';
import {ProtectedRoute} from '../App';
import AccountLogin from './index';
import walletClient from '../../utils/walletClient';

test('locked update navigation retains only the supported destination', t => {
  const props = {wallets: ['fixture'], isLocked: true,
    location: {pathname: '/settings/general'}};
  const redirected = ProtectedRoute(props);
  t.equal(redirected.type, Redirect);
  t.equal(redirected.props.to, '/login?next=updates');
  t.equal(ProtectedRoute({...props, isLocked: false}).type, Route,
    'an unlocked wallet opens settings directly');
  t.equal(ProtectedRoute({...props, wallets: []}).props.to, '/funding-options',
    'a missing wallet still requires setup');
  t.equal(ProtectedRoute({...props, location: {pathname: '/send'}}).props.to, '/login',
    'other protected pages keep the existing login behavior');
  t.equal(ProtectedRoute({...props, location: {pathname: '/settings/connection'}}).type, Route,
    'connection settings remain accessible while locked');
  t.end();
});

test('update intent survives failed login, is consumed after success, and respects deeplinks', async t => {
  let Login = AccountLogin;
  while (Login.WrappedComponent) Login = Login.WrappedComponent;
  const originalLock = walletClient.lock;
  const calls = [];
  walletClient.lock = async () => {calls.push('lock');};
  try {
    const history = createMemoryHistory({initialEntries: ['/login?next=updates']});
    let fail = true;
    const props = {
      wallets: ['fixture'], location: history.location, history,
      unlockWallet: async () => {calls.push('unlock'); if (fail) throw new Error('fixture');},
      fetchWallet: async () => {calls.push('fetch');},
      verifyPhrase: async () => {calls.push('verify');},
      clearDeeplink: () => {calls.push('clear');},
      openShakedexBuyDeeplink: () => {calls.push('deeplink');},
    };
    const login = new Login(props);
    login.setState = update => {login.state = {...login.state, ...update};};
    await login.handleLogin('fixture-only');
    t.equal(history.location.pathname, '/login', 'failed unlock cannot enter settings');
    t.equal(history.location.search, '?next=updates', 'retry retains update intent');
    t.ok(login.state.showError);
    fail = false;
    calls.length = 0;
    await login.handleLogin('fixture-only');
    t.equal(history.location.pathname, '/settings/general');
    t.equal(history.location.search, '', 'intent is consumed');
    t.equal(history.length, 1, 'back cannot replay the login intent');
    t.deepEqual(calls, ['unlock', 'fetch', 'verify', 'lock'],
      'normal wallet authentication and key locking still run');

    for (const search of ['', '?next=https://example.invalid', '?next=/send']) {
      history.replace(`/login${search}`);
      login.props = {...props, location: history.location};
      await login.handleLogin('fixture-only');
      t.equal(history.location.pathname, '/overview', 'unknown or absent intent uses Overview');
    }
    for (const pending of [{pendingDeeplink: 'fixture-buy-link'},
      {deeplinkParams: {presignJSONString: 'fixture-proof'}}]) {
      history.replace('/login?next=updates');
      login.props = {...props, location: history.location, ...pending};
      await login.handleLogin('fixture-only');
      t.equal(history.location.pathname, '/exchange', 'pending purchase link keeps priority');
    }
    history.replace('/login?next=updates');
    login.props = {...props, location: history.location,
      verifyPhrase: async () => {throw new Error('verification failed');}};
    await login.handleLogin('fixture-only');
    t.equal(history.location.pathname, '/login', 'failed verification cannot consume the destination');
  } finally {walletClient.lock = originalLock;}
  t.end();
});
