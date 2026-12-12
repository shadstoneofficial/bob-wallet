const REQUIRED = ['wallet-shutdown-start', 'wallet-shutdown-complete',
  'native-stage-start', 'native-update-downloaded', 'native-stage-complete',
  'native-install-invoked', 'app-will-quit'];
function verifyHandoff(events, {pid, source, target}) {
  const current = events.filter(e => e.pid === pid && e.version === source.version
    && e.runningCommit === source.commit);
  const requested = current.filter(e => e.event === 'install-requested' && e.target === target).at(-1);
  if (!requested || !/^[a-f0-9]{16}$/.test(requested.attempt || '')) {
    throw new Error('No current-process install request matches the expected target.');
  }
  const attempt = current.filter(e => e.attempt === requested.attempt);
  if (attempt.some(e => ['native-error', 'install-failed', 'native-attempt-abandoned'].includes(e.event))) {
    throw new Error('Native installation recorded a failure or abandoned attempt.');
  }
  let index = -1;
  for (const event of REQUIRED) {
    const next = attempt.findIndex((e, i) => i > index && e.event === event
      && (event !== 'native-update-downloaded' || e.phase === 'staging'));
    if (next < 0) throw new Error(`Missing ordered native handoff evidence: ${event}`);
    index = next;
  }
  return {attempt: requested.attempt, target, phases: REQUIRED};
}
module.exports = {verifyHandoff, REQUIRED};
