// Opt-in local packaged test. No release, signing credentials or public services.
process.env.NODE_BACKEND = 'js';
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {initializeProfile} = require('./launch-packaged-acceptance-macos');
const {sanitizeAcceptanceEnvironment} = require('../app/background/packagedAcceptance/policy');
const {runChild, parseStructuredEvents} = require('./lib/packaged-smoke-runner.cjs');
const {createPendingDesktopMarket} = require('./lib/pending-desktop-server.cjs');
const {checkPendingScreenshots} = require('./lib/pending-screenshots.cjs');

async function main() {
  assert(process.platform === 'darwin', 'macOS desktop required.');
  const appPath = path.resolve(process.argv[2] || '');
  const hideFinal = process.argv.includes('--hide-final');
  const executable = path.join(appPath, 'Contents/MacOS/Bob LearnHNS');
  assert(fs.existsSync(executable), 'Pass the locally built app path.');
  const source = process.env.BOB_MARKET_SOURCE;
  const python = process.env.BOB_MARKET_PYTHON;
  assert(source && python, 'Set the isolated Market source and Python environment paths.');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bob-pending-desktop-'));
  const asarPath = path.join(appPath, 'Contents/Resources/app.asar');
  const asar = require('asar');
  const provenance = JSON.parse(asar.extractFile(asarPath, 'dist/build-provenance.json').toString());
  const evidence = {appPath, provenance, asarSHA256: crypto.createHash('sha256').update(fs.readFileSync(asarPath)).digest('hex'),
    marketSource: source, marketSourceHashes: Object.fromEntries(
      ['app/blueprints/api.py', 'app/blueprints/main.py', 'app/listing_renewal.py', 'app/proof_verifier.py', 'requirements.txt']
        .map(file => [file, crypto.createHash('sha256').update(fs.readFileSync(path.join(source, file))).digest('hex')])), cases: []};
  console.log(`Desktop evidence: ${root}`);
  for (const mode of ['pending']) {
    const scenario = 'pending-publication';
    const profileRoot = path.join(root, mode);
    const config = initializeProfile(profileRoot, scenario);
    config.marketAutomation = true;
    const market = await createPendingDesktopMarket({userData: config.userData, mode, source, python});
    try {
      const reports = [];
      for (let run = 1; run <= 3; run++) {
        if (run === 2) await market.confirm();
        config.statusPath = path.join(profileRoot, `runtime-status-${Date.now()}-${run}.json`);
        config.eventLogPath = path.join(profileRoot, `backend-events-${Date.now()}-${run}.jsonl`);
        const manifestPath = path.join(profileRoot, 'manifest.json');
        fs.writeFileSync(manifestPath, JSON.stringify(config), {mode: 0o600});
        const env = sanitizeAcceptanceEnvironment(process.env);
        for (const key of Object.keys(env)) if (key.startsWith('BOB_') || key === 'NODE_OPTIONS' || key === 'ELECTRON_RUN_AS_NODE') delete env[key];
        Object.assign(env, {BOB_LEARNHNS_FORK: 'true', BOB_PACKAGED_ACCEPTANCE_TEST: 'true',
          BOB_ACCEPTANCE_USER_DATA: config.userData, BOB_ACCEPTANCE_MANIFEST: manifestPath,
          BOB_ACCEPTANCE_TOKEN: config.activationToken});
        console.log(`Running ${scenario}, app process ${run}.`);
        const args = run === 3 && hideFinal ? ['--bob-test-hide-final'] : [];
        const result = await runChild({executable, args, env, timeoutMs: 480000});
        fs.writeFileSync(path.join(config.userData, `desktop-process-${run}.log`), result.stdout + '\n' + result.stderr, {mode: 0o600});
        assert(!result.result.timeout && result.result.code === 0, `App failed; see ${config.userData}/desktop-process-${run}.log`);
        const status = JSON.parse(fs.readFileSync(config.statusPath, 'utf8'));
        assert(status.ok && status.shutdownCompleted && status.backendErrors.length === 0, 'Clean backend shutdown required.');
        assert(parseStructuredEvents(result.stdout + result.stderr).length === 0, 'Unexpected structured backend errors.');
        const report = JSON.parse(fs.readFileSync(path.join(config.userData, `pending-desktop-result-${run}.json`), 'utf8'));
        assert(report.functionalPassed ?? report.ok, report.error);
        assert(report.evidence.created && report.evidence.originalListingPreserved);
        assert.equal(report.evidence.manualRetryCalls, 0);
        assert(report.phase === (run < 3 ? 'restart-required' : 'complete'));
        if (hideFinal && run === 3) {
          assert.equal(report.visual?.windowVisible, false, 'Final capture must exercise a hidden window.');
        }
        reports.push(report);
        const current = market.evidence();
        assert.equal(current.syntheticTransfers, run === 1 ? 0 : 1);
        assert.equal(current.posts, run === 1 ? 0 : run === 2 ? 1 : 2);
        assert.equal(current.pendingRows, run === 1 ? 0 : 1);
      }
      const server = market.evidence();
      assert(server.pins === 0 && server.posts === 2 && server.pendingRows === 1
        && server.syntheticTransfers === 1 && server.identicalRetries && server.replayed);
      assert(server.postTimes[1] - server.postTimes[0] >= 185000, 'Persisted host cooldown must survive restart.');
      evidence.cases.push({scenario, reports, server});
      console.log(`Functional checks passed for ${scenario}. Checking saved screenshots.`);
    } finally {await market.close();}
  }
  assert.equal(crypto.createHash('sha256').update(fs.readFileSync(asarPath)).digest('hex'), evidence.asarSHA256);
  const report = path.join(root, 'evidence.json');
  evidence.functionalPassed = true;
  evidence.visualSequencePassed = false;
  try {
    const captures = evidence.cases[0].reports.map(r => r.visual);
    if (captures.some(v => v && !v.captured)) {
      evidence.visualError = 'A screenshot could not be captured. See the per-run visual attempts.';
    } else {
      Object.assign(evidence, checkPendingScreenshots(path.join(root, 'pending', 'user-data')));
    }
  } catch (error) {
    evidence.visualError = 'Could not check PNG text. Verify macOS Vision, Swift and the three screenshot files.';
    throw error;
  } finally {
    evidence.passed = evidence.functionalPassed && evidence.visualSequencePassed;
    fs.writeFileSync(report, JSON.stringify(evidence, null, 2));
  }
  assert(evidence.visualSequencePassed, `Screenshot status mismatch. Review ${report}`);
  console.log(`Desktop acceptance passed: ${report}`);
}
main().catch(error => {console.error(error.stack || error.message); process.exitCode = 1;});
