// Used only by the packaged smoke test. A loaded HTML document does not mean
// its asynchronous node/wallet startup has completed, especially after reopen.
function createSmokeLifecycle() {
  let active = 0;
  let closing = false;
  const completed = new Map();
  return {
    enter() {
      if (closing) throw Object.assign(new Error('Packaged smoke test is closing.'), {code: 'UPDATE_CLOSING'});
      active++;
      let released = false;
      return () => {
        if (!released) { released = true; active--; }
      };
    },
    track(name, operation) {
      return async (...args) => {
        const result = await operation(...args);
        completed.set(name, (completed.get(name) || 0) + 1);
        return result;
      };
    },
    startupCompleted(generation) {
      return (completed.get('node') || 0) >= generation
        && (completed.get('wallet') || 0) >= generation;
    },
    close() { closing = true; },
    isDrained() { return closing && active === 0; },
  };
}

module.exports = {createSmokeLifecycle};
