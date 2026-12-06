const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const directory = process.argv[2];
const version = process.argv[3];
if (!directory || !path.isAbsolute(directory) || !/^\d+\.\d+\.\d+$/.test(version)) {
  throw new Error('Use an absolute fixture asset directory and a numeric version.');
}
const base = 'http://127.0.0.1:18766/releases';
const files = ['arm64', 'x64'].flatMap(arch => [
  `Bob.LearnHNS-${version}-${arch}.zip`, `latest-${arch}-mac.yml`,
]).filter(name => fs.existsSync(path.join(directory, name)));
if (!['arm64', 'x64'].some(arch =>
  files.includes(`Bob.LearnHNS-${version}-${arch}.zip`)
    && files.includes(`latest-${arch}-mac.yml`))) {
  throw new Error('A signed fixture ZIP and matching architecture manifest are required.');
}
const assets = files.map(name => {
  const file = path.join(directory, name);
  if (!fs.statSync(file).isFile() || fs.lstatSync(file).isSymbolicLink()) {
    throw new Error(`Not a regular fixture asset: ${name}`);
  }
  return {name, size: fs.statSync(file).size, state: 'uploaded',
    browser_download_url: `${base}/download/v${version}/${name}`};
});
const release = {tag_name: `v${version}`, draft: false, prerelease: false,
  html_url: `${base}/tag/v${version}`, body: 'Private signed updater acceptance fixture.', assets};

http.createServer((request, response) => {
  if (request.method !== 'GET') { response.writeHead(405).end(); return; }
  const pathname = new URL(request.url, base).pathname;
  console.log(JSON.stringify({at: new Date().toISOString(), method: request.method, pathname}));
  if (pathname === '/api/releases/latest') {
    response.writeHead(200, {'Content-Type': 'application/json'}).end(JSON.stringify(release));
    return;
  }
  const prefix = `/releases/download/v${version}/`;
  const name = pathname.startsWith(prefix) ? pathname.slice(prefix.length) : '';
  if (!files.includes(name)) { response.writeHead(404).end(); return; }
  response.writeHead(200, {'Content-Type': name.endsWith('.zip') ? 'application/zip' : 'text/yaml',
    'Content-Length': fs.statSync(path.join(directory, name)).size});
  fs.createReadStream(path.join(directory, name)).pipe(response);
}).listen(18766, '127.0.0.1', () => {
  console.log(`Private updater fixture feed ready for v${version} on loopback only.`);
});
