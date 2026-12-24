const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const https = require('node:https');
const path = require('node:path');
const readline = require('node:readline');
const {spawn, execFileSync} = require('node:child_process');
const {createRegtestListing} = require('./market-regtest-listing.cjs');

async function createPendingDesktopMarket({userData, mode, source, python}) {
  assert(mode === 'pending');
  const fixture = await createRegtestListing({pending: true});
  const token = crypto.randomBytes(32).toString('hex');
  const certificate = path.join(userData, 'market-certificate.pem');
  const key = path.join(userData, 'market-tls-key.pem');
  const opensslConfig = path.join(userData, 'market-tls.cnf');
  fs.writeFileSync(opensslConfig, '[req]\ndistinguished_name=dn\nx509_extensions=ext\nprompt=no\n[dn]\nCN=127.0.0.1\n[ext]\nsubjectAltName=IP:127.0.0.1\nbasicConstraints=critical,CA:TRUE\n');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2',
    '-keyout', key, '-out', certificate, '-config', opensslConfig], {stdio: 'ignore'});
  fs.chmodSync(key, 0o600);
  const bridge = spawn(python, [path.join(__dirname, '../tests/fixtures/market-renewal-bridge.py')], {
    cwd: source, env: {PATH: process.env.PATH, NODE_BACKEND: 'js', PYTHON_DOTENV_DISABLED: '1', BOB_MARKET_SOURCE: source},
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const pending = [];
  let bridgeErrors = '';
  bridge.stderr.on('data', data => {bridgeErrors += data.toString();});
  readline.createInterface({input: bridge.stdout}).on('line', line => {
    const next = pending.shift();
    if (next) {try {next.resolve(JSON.parse(line));} catch (error) {next.reject(error);}}
  });
  bridge.on('exit', code => {
    for (const item of pending.splice(0)) item.reject(Error(`Market bridge exited (${code}): ${bridgeErrors.slice(-1000)}`));
  });
  async function rpc(data) {
    const snapshot = {chain: await fixture.snapshot(), coin: await fixture.coin(), nameInfo: await fixture.nameInfo()};
    const result = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {bridge.kill(); reject(Error('Isolated Market bridge timed out.'));}, 20000);
      pending.push({resolve: value => {clearTimeout(timer); resolve(value);}, reject: error => {clearTimeout(timer); reject(error);}});
      bridge.stdin.write(JSON.stringify({...data, snapshot}) + '\n');
    });
    assert(!result.failure, result.failure);
    return result;
  }
  const name = fixture.nameLock.name;
  const txRoute = `/api/v2/tx/${fixture.transferTxHash}/status`;
  const routes = new Set(['/api/v2/pending-listings', '/api/v2/hsd/status', txRoute,
    `/api/v2/coin/${fixture.transferTxHash}/${fixture.nameLock.transferOutputIdx}`,
    `/api/v2/names/${name}/status`]);
  const requests = []; const postTimes = [];
  let pins = 0; let pendingRows = 0; let reads = 0; let replayed = false;
  const server = https.createServer({key: fs.readFileSync(key), cert: fs.readFileSync(certificate)}, async (req, res) => {
    const reply = (status, body) => {res.writeHead(status, {'Content-Type': 'application/json'}); res.end(JSON.stringify(body));};
    try {
      if (req.headers.authorization !== `Bearer ${token}` || !routes.has(req.url)) return reply(403, {error: 'Fixed fixture route required.'});
      const renewing = req.url === '/api/v2/pending-listings';
      if (req.method !== (renewing ? 'POST' : 'GET')) return reply(405, {error: 'Method refused.'});
      let body = '';
      for await (const part of req) {
        body += part;
        if (body.length > 100000) throw Error('Fixture request is too large.');
      }
      if (!renewing) reads++;
      if (req.url === txRoute) return reply(200, {tx: await fixture.transfer()});
      if (renewing) {requests.push(body); postTimes.push(Date.now());}
      const result = await rpc({route: req.url, ...(renewing ? {body: JSON.parse(body)} : {})});
      pins = result.pins; pendingRows = result.pendingRows;
      if (renewing && requests.length > 1) replayed = result.body.replayed === true;
      if (renewing && requests.length === 1 && mode === 'pending' && [200, 201].includes(result.status)) {
        return reply(503, {error: 'Controlled response loss after market commit. Restart Bob to reconcile.'});
      }
      reply(result.status, result.body);
    } catch (error) {reply(500, {error: error.message});}
  });
  await new Promise((resolve, reject) => {server.once('error', reject); server.listen(0, '127.0.0.1', resolve);});
  fs.writeFileSync(path.join(userData, 'market-fixture.json'), JSON.stringify({
    network: 'regtest', host: `127.0.0.1:${server.address().port}`, token,
    certificate: fs.readFileSync(certificate, 'utf8'), nameLock: fixture.nameLock,
    transferTxHash: fixture.transferTxHash,
    privateKey: fixture.privateKey.toString('hex'),
  }), {mode: 0o600});
  return {
    nameLock: fixture.nameLock,
    confirm: fixture.confirm,
    evidence: () => ({posts: requests.length, pins, pendingRows, reads, replayed, syntheticTransfers: fixture.minedTransfers, postTimes,
      identicalRetries: requests.length === 2 && requests[0] === requests[1],
      requestDigests: requests.map(body => crypto.createHash('sha256').update(body).digest('hex'))}),
    async close() {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
      bridge.stdin.end(); bridge.kill();
      await fixture.close();
    },
  };
}
module.exports = {createPendingDesktopMarket};
