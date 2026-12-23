const assert = require('assert');
const fs = require('fs');
const path = require('path');
const {writeJsonAtomic} = require('./runtime');

// A DOM read can see React's new text before Chromium has presented that frame.
// Request a repaint, cross a paint opportunity and compare successive snapshots.
// The external macOS runner also checks the text in the saved pixels.
async function capturePendingFrame(contents, expected) {
  let previous;
  for (let attempt = 0; attempt < 5; attempt++) {
    contents.invalidate();
    const ready = await contents.executeJavaScript(`new Promise(resolve => {
      const timer = setTimeout(() => resolve(false), 2000);
      requestAnimationFrame(() => requestAnimationFrame(() => {
        clearTimeout(timer);
        const notice = document.querySelector('[data-testid=pending-fixture] .exchange-pending-publication');
        resolve(!!notice && notice.innerText.includes(${JSON.stringify(expected)}));
      }));
    })`);
    if (!ready) {previous = null; continue;}
    const image = await contents.capturePage();
    if (image.isEmpty()) {previous = null; continue;}
    const png = image.toPNG();
    if (previous && png.equals(previous)) return png;
    previous = png;
  }
  throw Error('Pending status did not produce a stable screenshot: ' + expected);
}

// Observes the real timer and UI. Never calls sweep(), manual retry or alters time.
async function runPendingDesktop({config, window, market, app}) {
  assert(config.marketAutomation && config.scenario === 'pending-publication');
  const run = await market.beginDesktopRun();
  const js = code => window.webContents.executeJavaScript(code);
  const wait = async (check, label, ms = 360000) => {
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) {
      if (await check()) return;
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    throw Error(`Pending desktop timed out: ${label}`);
  };
  const text = () => js("document.querySelector('[data-testid=pending-fixture]')?.innerText || ''");
  const capture = async (label, expected) => {
    const png = expected ? await capturePendingFrame(window.webContents, expected)
      : (await window.webContents.capturePage()).toPNG();
    fs.writeFileSync(path.join(config.userData, `pending-${run}-${label}.png`), png);
  };
  const reportPath = path.join(config.userData, `pending-desktop-result-${run}.json`);
  try {
    await wait(() => js("!!document.querySelector('.app__acceptance-nav')"), 'ready');
    await js("window.location.hash = '#/acceptance-fixtures'");
    await wait(() => js("!!document.querySelector('[data-testid=pending-fixture]')"), 'fixture route');
    if (run === 1) {
      await wait(() => js("!!document.querySelector('[data-testid=create-pending]')"), 'create control');
      await js("document.querySelector('[data-testid=create-pending]').click()");
      await wait(async () => (await market.describe()).reads >= 2, 'autonomous confirmation reads');
      const expected = 'Waiting for verified TRANSFER confirmation';
      await wait(async () => (await text()).includes(expected), 'waiting UI');
      const state = await market.describe();
      assert(state.publication.status === 'waiting' && state.publication.attempts === 0);
      await capture('waiting', expected);
    } else if (run === 2) {
      await wait(async () => (await market.describe()).publication?.status === 'retry', 'lost response persisted');
      const expected = 'Automatic retries are scheduled';
      await wait(async () => (await text()).includes(expected), 'retry UI');
      assert((await market.describe()).publication.attempts === 1);
      await capture('retry', expected);
    } else {
      assert(run === 3);
      const expected = 'Pending notice accepted by';
      await wait(async () => (await text()).includes(expected), 'accepted UI after automatic retry');
      const state = await market.describe();
      assert(state.publication.status === 'published' && state.publication.attempts === 2);
      await capture('accepted', expected);
      // One full additional production tick must not publish an accepted job again.
      await new Promise(resolve => setTimeout(resolve, 65000));
    }
    const state = await market.describe();
    assert(state.creations === 1 && state.prohibitedWalletCalls === 0 && state.originalListingPreserved);
    assert.strictEqual(state.manualRetryCalls, 0, 'Only the scheduler may retry publication.');
    if (run === 3) {
      assert(state.publication.status === 'published' && state.publication.attempts === 2,
        'Acceptance must persist through the next scheduler tick.');
    }
    assert(!await js("!!document.querySelector('input.login_password_input')"), 'No publisher unlock prompt.');
    writeJsonAtomic(reportPath, {ok: true, run, phase: run === 3 ? 'complete' : 'restart-required', evidence: state,
      realTimers: true, manualRetryCalls: state.manualRetryCalls});
  } catch (error) {
    await capture('failure').catch(() => {});
    writeJsonAtomic(reportPath, {ok: false, run, error: error.message});
  } finally {
    // Production closeDB owns publisher shutdown; exercise it via normal app quit.
    app.quit();
  }
}
module.exports = {runPendingDesktop, capturePendingFrame};
