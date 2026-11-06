import {execFile} from 'child_process';

function run(file, args, input, encoding = 'utf8', maxBuffer = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const child = execFile(file, args, {encoding, maxBuffer, timeout: 15000}, (error, stdout) => {
      if (error) reject(new Error('Could not inspect the downloaded Mac application.'));
      else resolve(stdout);
    });
    child.stdin.on('error', () => {}); // A rejected/terminated subprocess may close stdin early.
    child.stdin.end(input);
  });
}

export function machArchitectures(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 8) throw new Error('Invalid Mac executable.');
  const cpu = type => ({[0x01000007]: 'x64', [0x0100000c]: 'arm64'}[type]);
  const magic = bytes.readUInt32BE(0);
  if (magic === 0xcffaedfe || magic === 0xcefaedfe) return [cpu(bytes.readUInt32LE(4))];
  if (magic === 0xfeedfacf || magic === 0xfeedface) return [cpu(bytes.readUInt32BE(4))];
  if (magic === 0xcafebabe || magic === 0xcafebabf) {
    const count = bytes.readUInt32BE(4);
    const stride = magic === 0xcafebabe ? 20 : 32;
    if (count < 1 || count > 8 || bytes.length < 8 + count * stride) throw new Error('Invalid universal Mac executable.');
    return Array.from({length: count}, (_, index) => cpu(bytes.readUInt32BE(8 + index * stride)));
  }
  throw new Error('Invalid Mac executable.');
}

export async function readMacBundleInfo(plistPath) {
  return JSON.parse(await run('/usr/bin/plutil', ['-convert', 'json', '-o', '-', plistPath]));
}

// SHA-512 authenticates bytes against the manifest, but does not establish what
// those bytes contain. Squirrel accepts a signed app even when its version is
// different from the manifest. Inspect without extracting an untrusted archive.
// Native publisher/signature verification still happens after wallet shutdown.
export async function validateMacPayload(zipPath, {version, arch, bundleId}) {
  if (!zipPath || !['arm64', 'x64'].includes(arch) || !bundleId) throw new Error('Missing Mac payload identity.');
  const entries = (await run('/usr/bin/unzip', ['-Z1', zipPath], undefined, 'utf8', 4 * 1024 * 1024)).trim().split('\n');
  if (entries.some(name => name.startsWith('/') || name.includes('\\') || name.split('/').includes('..'))) {
    throw new Error('Unsafe Mac update archive paths.');
  }
  const plists = entries.filter(name => /^[^/]+\.app\/Contents\/Info\.plist$/.test(name));
  if (plists.length !== 1 || !/^[- A-Za-z0-9_.]+\.app\/Contents\/Info\.plist$/.test(plists[0])) {
    throw new Error('Mac update must contain exactly one application.');
  }
  const plist = await run('/usr/bin/unzip', ['-p', zipPath, plists[0]], undefined, null);
  const info = JSON.parse(await run('/usr/bin/plutil', ['-convert', 'json', '-o', '-', '-'], plist));
  if (info.CFBundleShortVersionString !== version || info.CFBundleIdentifier !== bundleId) {
    throw new Error('Downloaded Mac application version or identity does not match the selected release.');
  }
  if (!/^[- A-Za-z0-9_.]+$/.test(info.CFBundleExecutable || '')) throw new Error('Invalid Mac update executable name.');
  const executable = plists[0].replace(/Info\.plist$/, `MacOS/${info.CFBundleExecutable}`);
  if (entries.filter(name => name === executable).length !== 1) throw new Error('Missing or duplicate Mac update executable.');
  const bytes = await run('/usr/bin/unzip', ['-p', zipPath, executable], undefined, null, 4 * 1024 * 1024);
  if (!machArchitectures(bytes).includes(arch)) {
    throw new Error('Downloaded Mac application architecture does not match this Mac.');
  }
}
