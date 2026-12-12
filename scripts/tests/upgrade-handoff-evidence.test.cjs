const test = require('node:test');
const assert = require('node:assert/strict');
const {verifyHandoff, REQUIRED} = require('../upgrade-handoff-evidence.cjs');
const source = {version: '2.3.26', commit: 'a'.repeat(40)};
const context = {pid: 123, source, target: '2.3.27'};
const base = {pid: 123, version: source.version, runningCommit: source.commit, attempt: 'b'.repeat(16)};
const good = () => [{...base, event: 'install-requested', target: '2.3.27'},
  ...REQUIRED.map(event => ({...base, event, phase: event === 'native-update-downloaded' ? 'staging' : undefined}))];
test('accepts ordered current-process native handoff without claiming replacement', () => {
  assert.deepEqual(verifyHandoff(good(), context).phases, REQUIRED);
});
test('rejects stale process, source commit and target evidence', () => {
  for (const change of [{pid: 124}, {runningCommit: 'c'.repeat(40)}, {target: '2.3.28'}]) {
    assert.throws(() => verifyHandoff(good().map(e => ({...e, ...change})), context));
  }
});
test('requires every ordered shutdown, stage and installation phase', () => {
  for (const event of REQUIRED) assert.throws(() => verifyHandoff(good().filter(e => e.event !== event), context));
  const reversed = good(); [reversed[1], reversed[2]] = [reversed[2], reversed[1]];
  assert.throws(() => verifyHandoff(reversed, context));
  assert.throws(() => verifyHandoff(good().map(e => e.event === 'native-update-downloaded' ? {...e, phase: 'abandoned'} : e), context));
});
test('native failure or abandonment cannot be relabeled successful after late completion', () => {
  for (const event of ['native-error', 'install-failed', 'native-attempt-abandoned']) {
    assert.throws(() => verifyHandoff([...good(), {...base, event}], context));
  }
});
