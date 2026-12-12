const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {execFileSync} = require('node:child_process');
require('@babel/register')({configFile: false, babelrc: false,
  presets: [['@babel/preset-env', {targets: {node: 'current'}}]]});
const {machArchitectures, validateMacPayload} = require('../../app/background/updates/payload');
const thin = cpu => {const buffer = Buffer.alloc(64); buffer.writeUInt32LE(0xfeedfacf); buffer.writeUInt32LE(cpu, 4); return buffer;};
test('recognizes thin and universal architectures; rejects malformed headers', () => {
  assert.deepEqual(machArchitectures(thin(0x0100000c)), ['arm64']);
  assert.deepEqual(machArchitectures(thin(0x01000007)), ['x64']);
  const fat = Buffer.alloc(48); fat.writeUInt32BE(0xcafebabe); fat.writeUInt32BE(2, 4);
  fat.writeUInt32BE(0x01000007, 8); fat.writeUInt32BE(0x0100000c, 28);
  assert.deepEqual(machArchitectures(fat), ['x64', 'arm64']);
  assert.throws(() => machArchitectures(Buffer.alloc(3)), /Invalid/);
  assert.throws(() => machArchitectures(Buffer.alloc(64)), /Invalid/);
  fat.writeUInt32BE(9, 4); assert.throws(() => machArchitectures(fat), /Invalid/);
});

test('inspects real ZIP/plist bytes before accepting version, identity and architecture', {skip: process.platform !== 'darwin'}, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bob-payload-test-'));
  const expected = {version: '2.3.21', bundleId: 'com.example.fixture', arch: 'arm64'};
  let number = 0;
  async function archive(change = {}, cpu = 0x0100000c, extraApp = false) {
    const folder = path.join(dir, String(++number));
    const contents = path.join(folder, 'Fixture.app/Contents');
    fs.mkdirSync(path.join(contents, 'MacOS'), {recursive: true});
    fs.writeFileSync(path.join(contents, 'Info.plist'), JSON.stringify({
      CFBundleShortVersionString: expected.version, CFBundleIdentifier: expected.bundleId,
      CFBundleExecutable: 'Fixture', ...change,
    }));
    execFileSync('/usr/bin/plutil', ['-convert', 'xml1', path.join(contents, 'Info.plist')]);
    fs.writeFileSync(path.join(contents, 'MacOS/Fixture'), thin(cpu));
    if (extraApp) fs.cpSync(path.join(folder, 'Fixture.app'), path.join(folder, 'Second.app'), {recursive: true});
    const zip = path.join(dir, `${number}.zip`);
    execFileSync('/usr/bin/zip', ['-qr', zip, '.'], {cwd: folder});
    return zip;
  }
  try {
    await validateMacPayload(await archive(), expected);
    await assert.rejects(validateMacPayload(await archive({CFBundleShortVersionString: '2.3.20'}), expected), /version or identity/);
    await assert.rejects(validateMacPayload(await archive({CFBundleIdentifier: 'com.other.publisher'}), expected), /version or identity/);
    await assert.rejects(validateMacPayload(await archive({}, 0x01000007), expected), /architecture/);
    await assert.rejects(validateMacPayload(await archive({CFBundleExecutable: '../escape'}), expected), /executable name/);
    await assert.rejects(validateMacPayload(await archive({}, 0x0100000c, true), expected), /exactly one/);
    await assert.rejects(validateMacPayload(await archive({CFBundleExecutable: 'Missing'}), expected), /Missing or duplicate/);
    await assert.rejects(validateMacPayload('/does-not-exist.zip', expected), /Could not inspect/);
  } finally {fs.rmSync(dir, {recursive: true, force: true});}
});
