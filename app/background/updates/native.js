// One observer owns the native event lifecycle, including asynchronous errors
// after staging. Serving the ZIP is not native validation or installation.
export class NativeUpdateSession {
  constructor({native, app, record = () => {}}) {
    Object.assign(this, {native, app, record});
    this.phase = 'download';
    this.listeners = [];
    const observe = (emitter, event, handler) => {
      emitter.on(event, handler);
      this.listeners.push(() => emitter.removeListener(event, handler));
    };
    observe(native, 'error', error => this.fail(error));
    for (const event of ['checking-for-update', 'update-available', 'before-quit-for-update']) {
      observe(native, event, () => record(`native-${event}`, {phase: this.phase}));
    }
    observe(native, 'update-not-available', () => {
      record('native-update-not-available', {phase: this.phase});
      if (this.phase === 'staging') this.fail(new Error('macOS did not accept an update for staging.'));
    });
    observe(native, 'update-downloaded', () => {
      record('native-update-downloaded', {phase: this.phase});
      if (this.phase !== 'staging') return; // A late event cannot authorize install.
      clearTimeout(this.slowTimer);
      this.phase = 'staged';
      this.stageResolve();
    });
    observe(app, 'before-quit', () => record('app-before-quit', {phase: this.phase}));
    observe(app, 'will-quit', () => {
      record('app-will-quit', {phase: this.phase});
      if (this.phase === 'installing') {
        this.phase = 'handed-off';
        this.installResolve(); // Handoff only. Replacement is checked on next launch.
      }
    });
  }

  fail(error) {
    this.error = error instanceof Error ? error : new Error('macOS updater failed.');
    const safe = value => /^[A-Za-z0-9_.-]{1,120}$/.test(String(value)) ? value : undefined;
    this.record('native-error', {phase: this.phase, code: safe(this.error.code), domain: safe(this.error.domain)});
    clearTimeout(this.slowTimer);
    const phase = this.phase;
    this.phase = 'failed';
    if (phase === 'staging') this.stageReject(this.error);
    if (phase === 'installing') this.installReject(this.error);
  }

  assertHealthy() { if (this.error) throw this.error; }

  stage() {
    this.assertHealthy();
    if (this.phase !== 'download') throw new Error('Native staging has already been attempted.');
    return new Promise((resolve, reject) => {
      this.stageResolve = resolve;
      this.stageReject = reject;
      this.phase = 'staging';
      this.record('native-stage-start', {completionListeners: this.native.listenerCount('update-downloaded'),
        errorListeners: this.native.listenerCount('error')});
      this.slowTimer = setTimeout(() => this.record('native-stage-pending'), 15000);
      this.slowTimer.unref?.();
      try { this.native.checkForUpdates(); } catch (error) { this.fail(error); }
    });
  }

  install() {
    this.assertHealthy();
    if (this.phase !== 'staged') throw new Error('Native validation has not completed.');
    return new Promise((resolve, reject) => {
      this.installResolve = resolve;
      this.installReject = reject;
      this.phase = 'installing';
      this.record('native-install-invoked');
      try { this.native.quitAndInstall(); } catch (error) { this.fail(error); }
    });
  }

  abandon() {
    clearTimeout(this.slowTimer);
    // Keep the error observer alive until quit. Never retry the native operation
    // or synthesize completion from ShipItState.plist / a successful ZIP response.
    const phase = this.phase;
    this.phase = 'abandoned';
    const error = new Error('Native update attempt was abandoned.');
    if (phase === 'staging') this.stageReject(error);
    if (phase === 'installing') this.installReject(error);
    this.record('native-attempt-abandoned', {phase});
  }

  dispose() {
    this.abandon();
    for (const remove of this.listeners) remove();
    this.listeners = [];
  }
}
