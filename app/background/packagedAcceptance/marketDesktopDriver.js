// Argument-free fixed UI exercise, enabled only by the validated market fixture.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const {writeJsonAtomic} = require('./runtime');

async function runMarketDesktop({config, window, market, app}) {
  assert(config.marketAutomation === true && market, 'Validated market automation required.');
  const run = await market.beginDesktopRun();
  const initial = await market.describe();
  const reportPath = path.join(config.userData, `market-desktop-result-${run}.json`);
  const js = code => window.webContents.executeJavaScript(code);
  const wait = async (check, label) => {
    const deadline = Date.now() + 30000;
    while (Date.now() < deadline) {
      try {if (await check()) return;} catch (error) {if (error.code !== 'MARKET_BUSY') throw error;}
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw Error(`Desktop market test timed out: ${label}`);
  };
  const text = () => js('document.body.innerText');
  const click = async (selector, label) => {
    await wait(() => js(`!!document.querySelector(${JSON.stringify(selector)}) && !document.querySelector(${JSON.stringify(selector)}).disabled`), label);
    await js(`document.querySelector(${JSON.stringify(selector)}).click()`);
  };
  const clickNamed = async name => {
    await wait(() => js(`Array.from(document.querySelectorAll('button')).some(b => b.textContent.trim() === ${JSON.stringify(name)} && !b.disabled)`), name);
    await js(`Array.from(document.querySelectorAll('button')).find(b => b.textContent.trim() === ${JSON.stringify(name)} && !b.disabled).click()`);
  };
  const capture = async name => fs.writeFileSync(path.join(config.userData, `market-${run}-${name}.png`),
    (await window.webContents.capturePage()).toPNG());
  let downloaded = null;
  const expectedFile = `${initial.reference.name}-market-proof.json`;
  const downloadPath = path.join(config.userData, expectedFile);
  const onDownload = (event, item) => {
    if (!item.getURL().startsWith('blob:') || item.getFilename() !== expectedFile) {item.cancel(); return;}
    item.setSavePath(downloadPath);
    item.once('done', (_event, state) => {downloaded = state;});
  };
  window.webContents.session.on('will-download', onDownload);
  try {
    await wait(() => js("!!document.querySelector('.app__acceptance-nav')"), 'app readiness');
    await js("window.location.hash = '#/acceptance-fixtures'");
    await wait(() => js("!!document.querySelector('[data-testid=market-fixture]')"), 'fixed listing');
    await wait(() => js("Array.from(document.querySelectorAll('button')).some(b => b.textContent.trim() === 'Download market proof' && !b.disabled)"), 'confirmed market proof');
    const before = await market.methods.getListingMarketState(initial.reference, false);
    if (run === 1) {
      assert(before.expiresAt === initial.originalExpiry && before.expiresAt < Date.now() / 1000,
        'Board-expired market observation required.');
      await clickNamed('Renew on market');
      await wait(() => js("!!document.querySelector('.place-bid-modal__send')"), 'renewal review');
      await capture('review');
      await click('.place-bid-modal__cancel', 'cancel review');
      assert((await market.describe()).decryptions === 0, 'Review/cancel must not decrypt a key.');
      await clickNamed('Renew on market');
      await click('.place-bid-modal__send', 'confirm renewal');
      await wait(() => js("!!document.querySelector('input.login_password_input')"), 'actual password modal');
      await js(`(() => {const input = document.querySelector('input.login_password_input');
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(config.fixturePassphrase)});
        input.dispatchEvent(new Event('input', {bubbles:true}));})()`);
      await click('.login_cta', 'unlock disposable wallet');
      if (initial.mode !== 'success') {
        await wait(async () => (await text()).includes('Controlled '), 'injected interruption');
        const pending = await market.methods.getListingMarketState(initial.reference, false);
        assert(pending.pending && (await market.describe()).decryptions === 1, 'Signed request must persist before restart.');
        await capture('pending');
        writeJsonAtomic(reportPath, {ok: true, phase: 'restart-required', run, evidence: await market.describe()});
        return;
      }
    } else if (initial.mode === 'retry') {
      assert(run === 2 && before.pending, 'Pending request must survive a separate process.');
      await clickNamed('Retry renewal');
      await click('.place-bid-modal__send', 'retry existing authorization');
    } else {
      assert(run === 2 && initial.mode === 'reconcile' && !before.pending
        && before.expiresAt > initial.originalExpiry, 'Restart must reconcile the applied request.');
    }
    await wait(async () => {
      const value = await market.methods.getListingMarketState(initial.reference, false);
      return value.status === 'confirmed' && !value.pending && value.expiresAt > initial.originalExpiry;
    }, 'confirmed renewed expiry');
    if (initial.mode !== 'reconcile') await wait(async () =>
      (await text()).includes('The market expiry and downloadable proof are confirmed.'), 'visible renewal confirmation');
    assert(!await js("!!document.querySelector('input.login_password_input')"), 'Retry must not request another unlock.');
    await capture('confirmed');
    await clickNamed('Download market proof');
    await wait(() => downloaded !== null, 'proof file download');
    assert(downloaded === 'completed', 'Proof file must finish downloading.');
    const proof = JSON.parse(fs.readFileSync(downloadPath, 'utf8'));
    const original = JSON.parse(fs.readFileSync(path.join(config.userData, 'market-fixture.json'), 'utf8')).proof;
    assert.deepStrictEqual({...proof, expiresAt: original.expiresAt}, original, 'Downloaded sale terms must be unchanged.');
    const confirmed = await market.methods.getListingMarketState(initial.reference, false);
    const evidence = await market.describe();
    assert(proof.name === initial.reference.name && proof.expiresAt === confirmed.expiresAt, 'Downloaded expiry must match the market.');
    assert(evidence.decryptions === 1 && evidence.unlocks === 1 && evidence.originalProofsPreserved,
      'One encrypted-key authorization and unchanged local/private proofs required.');
    writeJsonAtomic(reportPath, {ok: true, phase: 'complete', run, evidence, downloadedExpiry: proof.expiresAt});
  } catch (error) {
    await capture('failure').catch(() => {});
    writeJsonAtomic(reportPath, {ok: false, run, error: error.message});
  } finally {
    window.webContents.session.removeListener('will-download', onDownload);
    market.close();
    window.destroy();
    app.quit();
  }
}
module.exports = {runMarketDesktop};
