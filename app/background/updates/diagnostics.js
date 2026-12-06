import fs from 'fs';
import path from 'path';
import os from 'os';
import {execFile} from 'child_process';
import {promisify} from 'util';
import {fileURLToPath} from 'url';
import {randomBytes} from 'crypto';

const run = promisify(execFile);
const writable = file => { try { fs.accessSync(file, fs.constants.W_OK); return true; } catch (_) { return false; } };
const plist = async file => JSON.parse((await run('/usr/bin/plutil', ['-convert', 'json', '-o', '-', file],
  {timeout: 3000, maxBuffer: 65536})).stdout);

// Read only our application's native state; never inspect a wallet or change
// launchd, permissions, signatures or macOS background-activity settings.
export async function nativeSnapshot(app) {
  const bundle = path.resolve(path.dirname(app.getPath('exe')), '../..');
  const info = await plist(path.join(bundle, 'Contents/Info.plist'));
  const id = info.CFBundleIdentifier;
  if (!/^[A-Za-z0-9.-]+$/.test(id)) throw new Error('Invalid bundle identity');
  const cache = path.join(os.homedir(), 'Library/Caches', `${id}.ShipIt`);
  const result = {installedVersion: info.CFBundleShortVersionString,
    appWritable: writable(bundle), parentWritable: writable(path.dirname(bundle)), statePresent: false};
  try {
    const state = await plist(path.join(cache, 'ShipItState.plist'));
    result.statePresent = true;
    result.targetMatches = path.resolve(fileURLToPath(state.targetBundleURL)) === bundle;
    result.identityMatches = state.bundleIdentifier === id;
    result.launchAfterInstallation = state.launchAfterInstallation === true;
    const staged = fileURLToPath(state.updateBundleURL);
    const relative = path.relative(cache, staged);
    if (relative && !relative.startsWith('..') && !path.isAbsolute(relative)) {
      result.stagedVersion = (await plist(path.join(staged, 'Contents/Info.plist'))).CFBundleShortVersionString;
    }
  } catch (_) { /* A missing/still-being-written native state is diagnostic only. */ }
  try {
    result.helperDomain = result.appWritable && result.parentWritable ? `gui/${process.getuid()}` : 'system';
    const {stdout} = await run('/bin/launchctl', ['print', `${result.helperDomain}/${id}.ShipIt`],
      {timeout: 3000, maxBuffer: 65536});
    result.helperRegistered = true;
    for (const [field, expression] of Object.entries({helperState: /^\s*state = ([\w -]+)$/m,
      helperPid: /^\s*pid = (\d+)$/m, helperRuns: /^\s*runs = (\d+)$/m,
      helperExitCode: /^\s*last exit code = (\d+)$/m})) {
      result[field] = stdout.match(expression)?.[1] || null;
    }
  } catch (_) { result.helperRegistered = false; }
  return result;
}

export function createUpdateDiagnostics(app) {
  const directory = path.join(app.getPath('userData'), 'update-diagnostics');
  const pendingFile = path.join(directory, 'attempt.json');
  let runningCommit = null;
  try {
    const provenance = JSON.parse(fs.readFileSync(path.join(app.getAppPath(), 'dist/build-provenance.json'), 'utf8'));
    if (/^[a-f0-9]{40}$/.test(provenance.commit)) runningCommit = provenance.commit;
  } catch (_) { /* Unpackaged tests have no build provenance. */ }
  let attempt = null;
  const record = (event, details = {}) => {
    // Callers pass only controlled phase/version/counter fields, never IPC
    // arguments, native URLs/headers, error messages, wallet IDs or credentials.
    const entry = {at: new Date().toISOString(), event, pid: process.pid,
      version: app.getVersion(), runningCommit, attempt: attempt?.id || null, ...details};
    console.info(`[Bob updater] ${JSON.stringify(entry)}`);
    try {
      fs.mkdirSync(directory, {recursive: true, mode: 0o700});
      const log = path.join(directory, 'events.jsonl');
      if (fs.existsSync(log) && fs.statSync(log).size > 1024 * 1024) fs.renameSync(log, `${log}.previous`);
      fs.appendFileSync(log, JSON.stringify(entry) + '\n', {mode: 0o600});
    } catch (_) { /* stdout remains available if diagnostic storage is unwritable. */ }
  };
  try {
    const previous = JSON.parse(fs.readFileSync(pendingFile, 'utf8'));
    if (!/^[a-f0-9]{16}$/.test(previous.id) || !/^\d+\.\d+\.\d+$/.test(previous.target)) throw new Error('Invalid diagnostic attempt');
    attempt = {id: previous.id, target: previous.target};
    record('replacement-observed-on-launch', {target: attempt.target,
      versionMatched: app.getVersion() === attempt.target});
  } catch (_) { /* No previous attempt. */ }
  record('updater-started');
  return {
    record,
    begin(target) {
      attempt = {id: randomBytes(8).toString('hex'), from: app.getVersion(), target};
      record('install-requested', {target});
      try { fs.writeFileSync(pendingFile, JSON.stringify(attempt), {mode: 0o600}); } catch (_) { /* stdout */ }
    },
    snapshot(reason) {
      if (process.platform !== 'darwin') return;
      nativeSnapshot(app).then(value => record('native-snapshot', {reason, ...value}),
        () => record('native-snapshot-unavailable', {reason}));
    },
  };
}
