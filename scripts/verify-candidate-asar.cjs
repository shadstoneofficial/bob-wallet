// Read-only identity check for an installed CI candidate, using only Node built-ins.
const fs = require('node:fs');
const assert = require('node:assert/strict');
const [file, platform] = process.argv.slice(2);
const fd = fs.openSync(file, 'r');
try {
  const prefix = Buffer.alloc(16);
  assert.equal(fs.readSync(fd, prefix, 0, 16, 0), 16);
  const headerSize = prefix.readUInt32LE(4), jsonSize = prefix.readUInt32LE(12);
  assert.ok(headerSize < 32 * 1024 * 1024 && jsonSize <= headerSize - 8);
  const header = Buffer.alloc(jsonSize);
  assert.equal(fs.readSync(fd, header, 0, jsonSize, 16), jsonSize);
  const entry = JSON.parse(header.toString()).files.dist.files['build-provenance.json'];
  const offset = 8 + headerSize + Number(entry.offset);
  assert.ok(!entry.unpacked && !entry.link && entry.size < 8192 && entry.size > 0);
  assert.ok(Number.isSafeInteger(offset) && offset >= 8 + headerSize && offset + entry.size <= fs.fstatSync(fd).size);
  const data = Buffer.alloc(entry.size);
  assert.equal(fs.readSync(fd, data, 0, entry.size, offset), entry.size);
  const provenance = JSON.parse(data.toString());
  assert.equal(provenance.version, '2.3.27');
  assert.equal(provenance.commit, 'b61bba3b96d1baa96297646a64eb7cdd82a8bbbc');
  assert.equal(provenance.dirty, false);
  assert.equal(provenance.architecture, 'x64');
  assert.equal(provenance.platform, platform);
  assert.equal(provenance.workflowRun, '49003155326');
  console.log(JSON.stringify(provenance));
} finally { fs.closeSync(fd); }
