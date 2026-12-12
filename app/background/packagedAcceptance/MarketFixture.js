import React from 'react';
import {useStore} from 'react-redux';
import MarketListing from '../../pages/Exchange/MarketListing';
import {waitForPassphrase} from '../../ducks/walletActions';
import {clientStub} from '../shakedex/client';
import downloadJSON from '../../utils/downloadJSON';

const api = clientStub(() => require('electron').ipcRenderer);
export default function MarketFixture({fixture}) {
  const store = useStore();
  return <section className="exchange-market-fixture" data-testid="market-fixture">
    <h3>Single-listing renewal · disposable regtest</h3>
    <p>The market uses a generated regtest chain and local test storage.</p>
    <p>Local proof expiry: {new Date(fixture.originalExpiry * 1000).toISOString()}</p>
    <MarketListing reference={fixture.reference} canRenew={true} api={api}
      authorize={() => store.dispatch(waitForPassphrase())} download={downloadJSON}/>
  </section>;
}
