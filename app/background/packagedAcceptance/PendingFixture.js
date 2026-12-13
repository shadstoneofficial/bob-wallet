import React, {useState} from 'react';
import PendingPublication from '../../pages/Exchange/PendingPublication';
import {clientStub} from '../shakedex/client';
import {makeClient} from '../ipc/ipc';
const api = clientStub(() => require('electron').ipcRenderer);
const fixed = makeClient(() => require('electron').ipcRenderer, 'PendingAcceptance', ['create']);

export default function PendingFixture({fixture}) {
  const [error, setError] = useState('');
  return <section data-testid="pending-fixture">
    <p>One generated TRANSFER; the real publisher, database, IPC and status component run here.</p>
    <p>Transaction construction belongs to the isolated chain fixture. No normal wallet is used.</p>
    {!fixture.created && <button data-testid="create-pending" onClick={() => fixed.create().catch(e => setError(e.message))}>Save generated pending listing</button>}
    <p role="alert">{error}</p>
    {fixture.created && <PendingPublication reference={fixture.reference} api={api} canPublish={false}/>}
  </section>;
}
