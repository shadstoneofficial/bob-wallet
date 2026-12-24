const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const {writeJsonAtomic} = require('./runtime');

// An occluded macOS window can stop delivering animation frames while the
// DOM and publisher keep advancing. Only unthrottle the isolated test window
// during capture. Neither the scheduler nor the retry policy is driven here.
async function capturePendingFrame(contents, expected, trace = [], priorHash) {
  const throttled = contents.getBackgroundThrottling();
  let previous;
  try {
    contents.setBackgroundThrottling(false);
    for (let attempt = 1; attempt <= 5; attempt++) {
      const entry = {attempt};
      trace.push(entry);
      contents.invalidate();
      entry.ready = await contents.executeJavaScript(`new Promise(resolve => {
        const timer = setTimeout(() => resolve('paint-timeout'), 2000);
        requestAnimationFrame(() => requestAnimationFrame(() => {
          clearTimeout(timer);
          const notice = document.querySelector('[data-testid=pending-fixture] .exchange-pending-publication');
          resolve(notice && notice.innerText.includes(${JSON.stringify(expected)}) ? 'ready' : 'notice-mismatch');
        }));
      })`);
      if (entry.ready !== 'ready') {previous = null; continue;}
      const image = await contents.capturePage();
      entry.empty = image.isEmpty();
      if (entry.empty) {previous = null; continue;}
      const png = image.toPNG();
      entry.sha256 = crypto.createHash('sha256').update(png).digest('hex');
      if (entry.sha256 === priorHash) {
        entry.stale = true;
        previous = null;
        continue;
      }
      if (previous && png.equals(previous)) return png;
      previous = png;
    }
    throw Error('Pending status did not produce a stable screenshot: ' + expected);
  } finally {
    if (!contents.isDestroyed()) contents.setBackgroundThrottling(throttled);
  }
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
  const visual = {captured: false, attempts: []};
  const capture = async (label, expected) => {
    // Capture errors are still fatal to visual acceptance, but must not skip
    // the next scheduler tick or lose the independent functional evidence.
    try {
      visual.windowVisible = window.isVisible();
      const previous = ['waiting', 'retry'][run - 2];
      const file = name => path.join(config.userData, name);
      let priorHash;
      if (previous) {
        const prior = file(`pending-${run - 1}-${previous}.png`);
        if (fs.existsSync(prior)) priorHash = crypto.createHash('sha256').update(fs.readFileSync(prior)).digest('hex');
      }
      const png = await capturePendingFrame(window.webContents, expected, visual.attempts, priorHash);
      fs.writeFileSync(file(`pending-${run}-${label}.png`), png);
      visual.captured = true;
    } catch {
      visual.error = 'Could not save a stable ' + label + ' screenshot.';
    }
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
      if (process.argv.includes('--bob-test-hide-final')) window.hide();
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
    writeJsonAtomic(reportPath, {ok: visual.captured, functionalPassed: true, run,
      phase: run === 3 ? 'complete' : 'restart-required', evidence: state,
      realTimers: true, manualRetryCalls: state.manualRetryCalls, visual});
  } catch (error) {
    writeJsonAtomic(reportPath, {ok: false, run, error: error.message, visual});
  } finally {
    // Production closeDB owns publisher shutdown; exercise it via normal app quit.
    app.quit();
  }
}
module.exports = {runPendingDesktop, capturePendingFrame};
