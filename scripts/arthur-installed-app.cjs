const fs = require('node:fs');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
const BUNDLE_ID = 'com.learnhns.BobArthurUpdater20261206';
function readPlist(file) {
  return JSON.parse(execFileSync('/usr/bin/plutil', ['-convert','json','-o','-',file], {encoding:'utf8',timeout:5000,maxBuffer:65536}));
}
function installedApp(app) {
  const info = readPlist(path.join(app,'Contents/Info.plist'));
  if (info.CFBundleIdentifier !== BUNDLE_ID) throw new Error('Refusing a non-Arthur application.');
  const fd = fs.openSync(path.join(app,'Contents/Resources/app.asar'),'r');
  try {
    const size = fs.fstatSync(fd).size;
    const first = Buffer.alloc(16);
    if (fs.readSync(fd,first,0,16,0)!==16) throw new Error('Truncated ASAR');
    const headerSize = first.readUInt32LE(4), jsonSize = first.readUInt32LE(12);
    if (headerSize > 32*1024*1024 || jsonSize > headerSize-8 || headerSize+8 > size) throw new Error('Invalid ASAR header');
    const header = Buffer.alloc(jsonSize);
    if (fs.readSync(fd,header,0,jsonSize,16)!==jsonSize) throw new Error('Truncated ASAR header');
    const entry = JSON.parse(header.toString()).files.dist.files['build-provenance.json'];
    const offset = 8+headerSize+Number(entry.offset);
    if (entry.unpacked || entry.link || !Number.isSafeInteger(offset) || offset<8+headerSize || entry.size>8192 || entry.size<1 || offset+entry.size>size) throw new Error('Invalid provenance entry');
    const bytes = Buffer.alloc(entry.size);
    if (fs.readSync(fd,bytes,0,entry.size,offset)!==entry.size) throw new Error('Truncated provenance');
    const provenance = JSON.parse(bytes.toString());
    if (!/^[a-f0-9]{40}$/.test(provenance.commit) || provenance.version!==info.CFBundleShortVersionString) throw new Error('Invalid installed provenance');
    return {bundleId: info.CFBundleIdentifier, version: info.CFBundleShortVersionString,
      commit: provenance.commit, dirty: provenance.dirty, architecture: provenance.architecture};
  } finally { fs.closeSync(fd); }
}
module.exports = {installedApp, readPlist, BUNDLE_ID};
if (require.main === module) console.log(JSON.stringify(installedApp(process.argv[2]),null,2));
