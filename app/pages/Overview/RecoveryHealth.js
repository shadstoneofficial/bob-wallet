import React, {useContext, useState} from 'react';
import {connect} from 'react-redux';
import pkg from '../../../package.json';
import {isSyncComplete} from '../../components/SyncStatus';
import {I18nContext} from '../../utils/i18n';

const height = n => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff ? n : 'unknown';
const choice = (value, allowed) => allowed.includes(value) ? value : 'unknown';

function platform() {
  if (/^Mac/.test(navigator.platform)) return 'macOS';
  if (/^Win/.test(navigator.platform)) return 'Windows';
  if (/^Linux/.test(navigator.platform)) return 'Linux';
  return 'unknown';
}

// Construct the entire clipboard payload here. Never interpolate wallet text,
// endpoints, translations, logs, raw errors, identifiers or exact holdings.
export function recoveryHealth({node, wallet, storage, myDomains}) {
  const chain = node.chain || {};
  const network = choice(node.network, ['main', 'testnet', 'regtest', 'simnet']);
  const mode = node.isCustomRPCConnected ? 'Custom RPC'
    : node.spv === true ? 'SPV' : node.spv === false ? 'Full node' : 'unknown';
  const sync = !node.isRunning ? 'offline' : isSyncComplete(chain) ? 'synced' : 'syncing';
  const rescan = choice(wallet.rescanStatus, ['starting', 'waiting', 'scanning', 'complete', 'failed', 'idle']);
  const active = wallet.walletSync || ['starting', 'waiting', 'scanning'].includes(rescan);
  const selected = wallet.wid && !wallet.requestWallet && wallet.network === node.network;
  const scope = selected ? choice(wallet.walletsDetails[wallet.wid]?.importScope, ['full', 'limited']) : 'unknown';
  const names = selected ? choice(myDomains.lookup, [
    'loading', 'read failed', 'ownership check failed', 'no records',
    'auction filter only', 'no owned coins', 'owned found',
  ]) : 'unknown';
  const history = !selected ? 'unknown' : wallet.isFetching ? 'loading'
    : wallet.transactions.size ? 'some' : 'none cached';
  const report = [
    'Bob LearnHNS recovery report v1',
    'App ' + pkg.version + ' / ' + platform(),
    'Network ' + network + ' / ' + mode,
    'Chain ' + sync + ' / height ' + height(chain.height) + ' / best peer ' + height(chain.bestPeerHeight),
    'Wallet height ' + height(wallet.walletHeight),
    'Rescan ' + (active && ['idle', 'complete', 'unknown'].includes(rescan) ? 'in progress' : rescan)
      + (active ? ' / target ' + height(wallet.rescanHeight) : ''),
    'Import range requested this session ' + scope,
    'Storage blocked ' + (storage.blocked ? 'yes' : 'no'),
    'Balance snapshot ' + (selected && wallet.balanceReady ? 'loaded' : 'pending'),
    'Name lookup ' + names,
    'Transactions in cache ' + history,
  ].join('\n');

  let guidance = 'recoveryCheckProfile';
  if (storage.blocked) guidance = 'storageErrorSyncStatus';
  else if (rescan === 'failed') guidance = 'walletRescanFailed';
  else if (sync === 'offline') guidance = 'noConnection';
  else if (active || sync !== 'synced' || wallet.walletHeight < chain.height) guidance = 'recoveryWait';
  else if (names === 'read failed' || names === 'ownership check failed') guidance = 'recoveryLookupFailed';
  else if (scope === 'limited') guidance = 'recoveryLimited';
  return {report, guidance};
}

export function RecoveryHealth({report, guidance}) {
  const {t} = useContext(I18nContext);
  const [result, setResult] = useState(null);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(report);
      setResult({report, message: 'recoveryCopied'});
    } catch {
      setResult({report, message: 'recoveryCopyFailed'});
    }
  };
  return (
    <section className="overview__recovery">
      <h4>{t('recoveryCheck')}</h4>
      <p>{t(guidance)}</p>
      <p>{t('recoveryPrivacy')}</p>
      <details>
        <summary>{t('recoveryPreview')}</summary>
        <pre>{report}</pre>
      </details>
      <button type="button" onClick={copy}>{t('recoveryCopy')}</button>
      <span role="status">{result?.report === report ? t(result.message) : ''}</span>
    </section>
  );
}

export default connect(recoveryHealth)(RecoveryHealth);
