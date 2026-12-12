// Read only this installed fixture and its ShipIt cache. No manifests, wallet
// DBs, environment dumps, tokens, process arguments or normal Bob data.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
const {installedApp, readPlist, BUNDLE_ID} = require('./arthur-installed-app.cjs');
const app = '/Applications/Bob LearnHNS Upgrade Test.app';
const cache = path.join(os.homedir(),'Library/Caches',`${BUNDLE_ID}.ShipIt`);
const execute = (command,args,options={}) => execFileSync(command,args,{encoding:'utf8',timeout:8000,maxBuffer:2*1024*1024,...options});
const result = {at:new Date().toISOString(),installed:installedApp(app)};
const writable = file => {try {fs.accessSync(file,fs.constants.W_OK);return true;}catch (_) {return false;}};
result.appWritable=writable(app); result.parentWritable=writable(path.dirname(app));
try {
  const state=readPlist(path.join(cache,'ShipItState.plist'));
  result.shipItState={bundleId:state.bundleIdentifier,targetMatches:decodeURI(state.targetBundleURL)===`file://${app}/`,launchAfterInstallation:state.launchAfterInstallation};
} catch (_) {result.shipItState=null;}
try {
  result.helperDomain=result.appWritable && result.parentWritable ? `gui/${process.getuid()}` : 'system';
  const text=execute('/bin/launchctl',['print',`${result.helperDomain}/${BUNDLE_ID}.ShipIt`]);
  result.helper={};
  for (const key of ['state','pid','runs','last exit code','exit timeout','pended nondemand spawn']) {
    result.helper[key]=text.match(new RegExp('^\\s*'+key+' = ([^\\n]+)$','m'))?.[1] || null;
  }
} catch (_) {result.helper=null;}
for (const name of ['ShipIt_stdout.log','ShipIt_stderr.log']) {
  try {
    const text=fs.readFileSync(path.join(cache,name),'utf8');
    result[name]=text.split('\n').filter(line=>/Beginning installation|Installation completed successfully|Installation error|Installation cancelled|Could not remove previous ShipIt/.test(line)).slice(-20).map(line=>line.replaceAll(os.homedir(),'<HOME>'));
  } catch (_) {result[name]=[];}
}
try {
  const executable=path.join(app,'Contents/MacOS/Bob LearnHNS Upgrade Test');
  const pids=execute('/usr/bin/pgrep',['-f','^'+executable.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'$']).trim().split('\n');
  if (pids.length!==1 || !/^\d+$/.test(pids[0])) throw new Error('No unique fixture process');
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'bob-native-sample-'));
  try {
    const output=path.join(directory,'sample.txt');
    execute('/usr/bin/sample',[pids[0],'1','-file',output],{timeout:10000});
    result.nativeFrames=fs.readFileSync(output,'utf8').split('\n').filter(line=>/SQRL|SMJob|Authorization|SecStaticCode|ServiceManagement|RACSignal|mach_msg/.test(line)).slice(0,120).map(line=>line.replaceAll(os.homedir(),'<HOME>'));
  } finally {fs.rmSync(directory,{recursive:true,force:true});}
} catch (_) {result.nativeFrames=[];}
console.log(JSON.stringify(result,null,2));
