import React from 'react';
import test from 'tape';
import {mount} from 'enzyme';
import {Provider} from 'react-redux';
import {createStore} from 'redux';
import {MemoryRouter} from 'react-router-dom';
import {shell} from '../../../renderer/electron';
import dbClient from '../../../utils/dbClient';
import {I18nContext, translateLocale} from '../../../utils/i18n';
import {version} from '../../../../package.json';
import SplashScreen from '../index';

test('startup rollback error provides safe next steps and an explicit external guide', t => {
  const store = createStore(() => ({node: {network: 'main'}}));
  const originalGet = dbClient.get;
  const originalOpen = shell.openExternal;
  const opened = [];
  dbClient.get = async () => true;
  shell.openExternal = url => opened.push(url);
  const guide = 'https://bobwallet.org/docs/spv-sync-and-rescan/#cannot-rollback';
  const render = (error, locale = 'en-US') => mount(
    <Provider store={store}>
      <MemoryRouter>
        <I18nContext.Provider value={{locale, t: key => translateLocale(locale, null, key)}}>
          <SplashScreen error={error} />
        </I18nContext.Provider>
      </MemoryRouter>
    </Provider>
  );
  try {
    const error = 'WDB: Cannot rollback to the future.';
    const page = render(error);
    t.ok(page.text().includes('sync'), 'explains the sync mismatch');
    t.ok(page.text().includes('Do not delete'), 'protects local data');
    t.ok(page.text().includes(error) && page.text().includes(version), 'keeps support details');
    t.equal(page.find('a').prop('href'), guide);
    t.deepEqual(opened, [], 'does not open a browser automatically');
    page.find('a').simulate('click');
    t.deepEqual(opened, [guide]);
    page.unmount();

    const localized = render('Error: WDB: Cannot rollback to the future', 'zh-CN');
    t.equal(localized.find('a').prop('href'), guide.replace('/docs/', '/zh/docs/'));
    localized.unmount();

    const other = render('WDB: Tip not found!');
    t.equal(other.text(), 'WDB: Tip not found!');
    t.equal(other.find('a').length, 0);
    other.unmount();
    const rpc = render('RPC:ECONNREFUSED');
    t.equal(rpc.find('.switch-p2p-button').length, 1);
    rpc.unmount();
  } finally {
    dbClient.get = originalGet;
    shell.openExternal = originalOpen;
  }
  t.end();
});
