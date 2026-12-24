// Run only the exact app extracted by the test kit, on a fresh generated profile.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const {spawn, execFileSync} = require('node:child_process');
const {once} = require('node:events');
const {setTimeout: delay} = require('node:timers/promises');
const [source, app, output, scenario = 'restore-overlap'] = process.argv.slice(2);
const {initializeProfile, loadProfile, assertSafeProfileRoot} = require(path.join(source, 'scripts/launch-packaged-acceptance-macos.js'));
const {sanitizeAcceptanceEnvironment} = require(path.join(source, 'app/background/packagedAcceptance/policy.js'));
const {parseStructuredEvents} = require(path.join(source, 'scripts/lib/packaged-smoke-runner.cjs'));
const exe = path.join(app, 'Contents/MacOS/Bob LearnHNS');
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
// macOS can report /var while Node returns /private/var. Resolve both
// sides with Foundation and compare file identities, never path suffixes.
const quit = `ObjC.import('AppKit');
function sameExecutable(actual, expected) {
  const a = actual.URLByResolvingSymlinksInPath.fileReferenceURL;
  const b = $.NSURL.fileURLWithPath(expected).URLByResolvingSymlinksInPath.fileReferenceURL;
  return !!ObjC.unwrap(a.absoluteString) && a.isEqual(b);
}
function run(args) {
  const target = $.NSRunningApplication.runningApplicationWithProcessIdentifier(Number(args[0]));
  if (!target || target.processIdentifier !== Number(args[0])
      || ObjC.unwrap(target.bundleIdentifier) !== 'com.learnhns.Bob'
      || !sameExecutable(target.executableURL, args[1])) {
    throw Error('Isolated app identity mismatch.');
  }
  if (!target.terminate) throw Error('Quit request failed.');
}`;
async function main() {
  assert(['restore-overlap','restore-spv','restore-full'].includes(scenario));
  const root = assertSafeProfileRoot(fs.mkdtempSync(path.join(os.tmpdir(),'bob-rc-')));
  const runs = [];
  let requestId;
  for (let run=1;run<=2;run++) {
    const config = run === 1 ? initializeProfile(root, scenario) : loadProfile(root);
    assert(config.scenario === scenario && config.network === 'regtest' && config.transactionMode === 'disabled' &&
      config.externalTransactionNetwork === false && config.userData === path.join(root, 'user-data'));
    const id = Date.now()+'-'+run;
    config.statusPath = path.join(root,'runtime-status-'+id+'.json');
    config.eventLogPath = path.join(root,'backend-events-'+id+'.jsonl');
    const manifest = path.join(root,'manifest.json');
    fs.writeFileSync(manifest,JSON.stringify(config),{mode:0o600});
    const env = sanitizeAcceptanceEnvironment(process.env);
    for (const key of Object.keys(env)) if (/^(BOB_|ELECTRON_|NODE_OPTIONS$)/.test(key)) delete env[key];
    Object.assign(env,{BOB_LEARNHNS_FORK:'true',BOB_PACKAGED_ACCEPTANCE_TEST:'true',
      BOB_ACCEPTANCE_USER_DATA:config.userData,BOB_ACCEPTANCE_MANIFEST:manifest,BOB_ACCEPTANCE_TOKEN:config.activationToken});
    console.log(scenario+' — launching isolated recovery process '+run);
    const child = spawn(exe,[],{env,stdio:['ignore','pipe','pipe']});
    const exited = once(child,'close');
    let log = '';
    for (const stream of [child.stdout,child.stderr]) stream.on('data',part=>{log+=part.toString();});
    let status,exit,manualQuit = false;
    try {
      for(let n=0; n<600; n++) {
        if (fs.existsSync(config.statusPath)) {
          status = read(config.statusPath);
          if(status.ready || status.shutdownCompleted) break;
        }
        if (child.exitCode!==null || child.signalCode) break;
        await delay(200);
      }
      assert(status?.ready && status.ok && !status.backendErrors.length, 'Recovery fixture failed to become ready.');
      assert(fs.realpathSync(status.userData) === fs.realpathSync(config.userData));
      await delay(1500);
    } finally {
      if (child.exitCode===null && !child.signalCode) {
        try {execFileSync('/usr/bin/osascript',['-l','JavaScript','-e',quit,String(child.pid),fs.realpathSync(exe)],{timeout:10000});}
        catch {manualQuit = true; console.error('Please quit only the isolated recovery window with Command-Q.');}
      }
      exit = await Promise.race([exited,delay(60000,null,{ref:false})]);
      fs.writeFileSync(path.join(root,'user-data','private-recovery-'+run+'.log'),log,{mode:0o600});
      if (!exit) {child.unref(); child.stdout.destroy(); child.stderr.destroy(); throw Error('Timed out waiting for normal quit.');}
    }
    assert.deepEqual(exit,[0,null]);
    const end = read(config.statusPath);
    assert(end.ok && end.shutdownCompleted && !end.backendErrors.length && !parseStructuredEvents(log).length);
    assert(!fs.existsSync(config.eventLogPath)||!fs.readFileSync(config.eventLogPath,'utf8').trim());
    const f = status.fixture;
    assert(f.scenario === scenario && f.generatedDisposableKeysOnly && f.network === 'regtest' && !f.transactionFixturesEnabled);
    assert.equal(f.walletIds.length,5);
    assert.equal(f.walletsCreated.length,run===1 ? 5 : 0);
    const r = f.sourceFixture;
    assert(r.facility==='embedded-NodeService-WalletService' && r.scenario===scenario && !r.rawSigningAllowed && r.liveBroadcastCalls===0);
    assert.equal(r.height,run===1 ? 5 : 20);
    assert.equal(r.target,20);
    assert.equal(r.recoveryAdmissionClosed,run===1);
    if (run===1) {
      requestId=r.requestId;
      assert(requestId && r.pendingRequestIds.includes(requestId));
      if(scenario==='restore-overlap') {
        const o=r.overlapEvidence;
        assert(o.rescanRejections===5 && o.importSeedAdmissionRejected && o.importNamesAdmissionRejected &&
          o.noExtraWallet && !o.importSeedContentsRead && o.liveBroadcastCalls===0);
      }
    } else {
      assert(r.requestId===requestId && r.backendState.ready && !r.pendingRequestIds.length);
      assert.equal(r.balances.length,5);
      assert(r.balances.every(b=>b.confirmed>0 && b.historyCount>0 && b.unconfirmed===b.spendable+b.lockedUnconfirmed));
      assert.deepEqual(r.balances.map(b=>b.historyCount),[8,5,4,2,1]);
    }
    runs.push({run,manualQuit,height:r.height,target:r.target,admissionClosed:r.recoveryAdmissionClosed,generatedWallets:f.walletIds.length,
      newWallets:f.walletsCreated.length,cleanShutdown:true,backendErrors:0,queuedRequests:r.pendingRequestIds.length});
    console.log(scenario+' — height '+r.height+'/'+r.target+', clean shutdown.');
  }
  fs.writeFileSync(output,JSON.stringify({scenario,passed:true,runs,sameRecoveryRequest:true,allFiveHistoriesRestored:true,
    overlapRejectionsChecked:scenario==='restore-overlap'},null,2)+'\n',{mode:0o600});
}
main().catch(error=>{console.error(error.message);process.exitCode=1;});
