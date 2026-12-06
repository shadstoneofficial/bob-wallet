import {UpdateDiscovery} from './discovery';
import {get, put} from '../db/service';
import {UpdateController} from './controller';
import {fetchLatestRelease} from './releases';
import {UpdateGate, walletIsBusy} from './gate';
import {readMacBundleInfo, validateMacPayload} from './payload';
import {NativeUpdateSession} from './native';
import {createUpdateDiagnostics} from './diagnostics';

export function start(server, {app, testMode, wallet, shutdown, onInstallFailure}) {
  const diagnostics = createUpdateDiagnostics(app);
  const gate = new UpdateGate();
  server.setAdmissionGate(gate);
  const controller = new UpdateController({
    version: app.getVersion(), arch: process.arch,
    enabled: app.isPackaged && !testMode,
    installable: process.platform === 'darwin' && app.isInApplicationsFolder(),
    fetchRelease: fetchLatestRelease, gate, isBusy: () => walletIsBusy(wallet), shutdown, quit: () => app.quit(),
    diagnostics, onInstallFailure,
    makeUpdater: (release, progress) => {
      const {MacUpdater} = require('electron-updater');
      const {CancellationToken} = require('builder-util-runtime');
      const updater = new MacUpdater();
      const session = new NativeUpdateSession({native: require('electron').autoUpdater, app,
        record: (event, details) => {
          diagnostics.record(event, details);
          if (['native-stage-start', 'native-stage-pending', 'native-error'].includes(event)) diagnostics.snapshot(event);
        },
      });
      updater.updateConfigPath = require('path').join(process.resourcesPath, 'manual-update.yml');
      updater.autoDownload = false;
      updater.autoInstallOnAppQuit = false;
      updater.allowPrerelease = false;
      updater.allowDowngrade = false;
      updater.disableDifferentialDownload = true;
      updater.setFeedURL({provider: 'generic', url: release.base, channel: `latest-${process.arch}`});
      updater.on('error', () => {}); // Native errors also stay observed through install handoff.
      updater.on('download-progress', info => progress(info.percent));
      const token = new CancellationToken();
      let cancelled = false;
      let downloadedFile;
      updater.on('update-downloaded', info => {
        downloadedFile = info.downloadedFile;
        if (cancelled) updater.closeServerIfExists();
      });
      return {
        check: async () => (await updater.checkForUpdates()).updateInfo,
        download: async () => {
          await updater.downloadUpdate(token);
          const path = require('path');
          const current = await readMacBundleInfo(path.join(path.dirname(app.getPath('exe')), '..', 'Info.plist'));
          await validateMacPayload(downloadedFile, {
            version: release.version, arch: process.arch, bundleId: current.CFBundleIdentifier,
          });
          session.assertHealthy();
          diagnostics.record('payload-validated', {target: release.version});
        },
        cancel: () => { cancelled = true; session.abandon(); token.cancel(); updater.closeServerIfExists(); },
        stage: () => session.stage(),
        install: () => session.install(),
        abandon: () => session.abandon(),
      };
    },
  });
  const discovery = new UpdateDiscovery({controller,
    read: () => get('setting/automaticUpdates'), write: value => put('setting/automaticUpdates', value),
    closing: () => gate.closing,
  });
  app.once('before-quit', () => discovery.stop());
  server.withService('Updates', {
    getState: () => discovery.getState(), setAutomatic: async value => {
      const release = gate.enter('UpdatePreference.write');
      try { return await discovery.setAutomatic(value); } finally { release(); }
    },
    check: () => controller.check(),
    download: () => controller.download(), install: () => controller.install(), close: () => controller.close(),
  });
  return controller;
}
