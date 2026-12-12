// One backend scheduler, independent of window and wallet lifetime. No signing,
// download or native staging is reachable from automatic discovery.
export class UpdateDiscovery {
  constructor({controller, read, write, closing = () => false,
    schedule = setTimeout, cancel = clearTimeout, delay = 30000, interval = 6 * 60 * 60 * 1000}) {
    Object.assign(this, {controller, read, write, closing, schedule, cancel, delay, interval});
    this.automatic = false;
    this.stopped = false;
    this.ready = this.load();
    this.writes = this.ready;
  }
  async load() {
    if (!this.controller.enabled) return;
    try {
      this.automatic = (await this.read()) !== false;
      this.arm(this.delay);
    } catch (_) { this.preferenceError = 'Unable to read automatic update preference.'; }
  }
  arm(delay) {
    this.cancel(this.timer);
    if (this.stopped || !this.automatic || !this.controller.enabled || this.closing()) return;
    this.timer = this.schedule(async () => {
      if (this.stopped || !this.automatic || this.closing()) return;
      try { await this.controller.check(); } catch (_) { /* Manual check remains available. */ }
      this.arm(this.interval);
    }, delay);
    this.timer?.unref?.();
  }
  setAutomatic(value) {
    if (typeof value !== 'boolean') return Promise.reject(new Error('Expected a boolean update preference.'));
    const operation = this.writes.then(async () => {
      if (this.stopped || this.closing() || !this.controller.enabled) throw new Error('Update preferences are unavailable.');
      await this.write(value);
      this.automatic = value;
      this.preferenceError = null;
      this.arm(this.delay);
      return this.getState();
    });
    this.writes = operation.catch(() => {});
    return operation;
  }
  async getState() {
    await this.ready;
    return {...await this.controller.getState(), automatic: this.automatic, preferenceError: this.preferenceError};
  }
  stop() { this.stopped = true; this.cancel(this.timer); }
}
