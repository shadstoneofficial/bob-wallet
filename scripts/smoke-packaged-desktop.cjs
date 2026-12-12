// Windows/Linux counterpart to smoke-packaged-macos.js. Runs only the supplied
// unpacked candidate, with fresh temporary data and the existing regtest policy.
const fs = require('fs');
const os = require('os');
const path = require('path');
const {runChild, validateSmokeResult} = require('./lib/packaged-smoke-runner.cjs');

if (!['win32', 'linux'].includes(process.platform)) {
  throw new Error('This packaged smoke runner requires Windows or Linux.');
}
if (!process.argv[2]) throw new Error('Supply the unpacked candidate executable.');
const executable = fs.realpathSync(path.resolve(process.argv[2]));
if (!fs.statSync(executable).isFile()) throw new Error('Candidate executable must be a file.');
const smokeProfile = 'existing-p2p-spv';
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'bob-packaged-smoke-'));
const userData = path.join(tempRoot, 'user-data');
const reportPath = path.join(tempRoot, 'report.json');
fs.mkdirSync(userData);

async function main() {
  const {result, stdout, stderr} = await runChild({executable,
    env: {...process.env,
      BOB_LEARNHNS_FORK: 'true',
      BOB_PACKAGED_SMOKE_TEST: 'true',
      BOB_SMOKE_USER_DATA: userData,
      BOB_SMOKE_REPORT: reportPath,
      BOB_SMOKE_PROFILE: smokeProfile,
    },
    timeoutMs: 120000,
  });
  const {report} = validateSmokeResult({result, stdout, stderr, reportPath,
    smokeProfile, replacements: [[tempRoot, '<smoke-temp>']]});
  console.log(`Packaged ${process.platform} smoke test passed: ${JSON.stringify(report)}`);
}

main().finally(() => fs.rmSync(tempRoot, {recursive: true, force: true})).catch(error => {
  console.error(error.stack || error.message);
  process.exitCode = 1;
});
