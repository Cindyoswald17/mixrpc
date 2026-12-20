// Offline checks for MixRPC v2: whitelist scope, preset integrity,
// error taxonomy strings, bundle-part integrity, and no-signing guarantee.
// Run: npm test   (no network, no tunnel)
import { readFileSync, existsSync } from 'node:fs';

const root = new URL('../', import.meta.url);
const read = (p) => readFileSync(new URL(p, root), 'utf8');
const main = read('app/main.js');
const index = read('index.html');
let pass = 0, fail = 0;
const check = (name, cond) => { cond ? pass++ : fail++; console.log((cond ? 'PASS' : 'FAIL') + ' ' + name); };

// 1. No signing / sending surface anywhere in app code.
for (const bad of ['eth_sendTransaction', 'eth_sendRawTransaction', 'personal_sign',
  'eth_sign', 'signTypedData', 'requestAccounts', 'wallet_switchEthereumChain']) {
  check('no ' + bad, !main.includes(bad) && !index.includes(bad));
}
// 2. Whitelist contains exactly the seven read methods.
const wl = main.match(/const READ_METHODS = \{([\s\S]*?)\};/)[1];
const methods = [...wl.matchAll(/^\s{2}(eth_\w+):/gm)].map((m) => m[1]);
check('whitelist = 7 read methods', methods.length === 7 &&
  methods.every((m) => ['eth_blockNumber','eth_chainId','eth_gasPrice','eth_getBalance',
    'eth_getTransactionCount','eth_getCode','eth_getBlockByNumber'].includes(m)));
// 3. Every preset method is whitelisted; presets are mixnet-only.
const presetMethods = [...main.matchAll(/method: '(eth_\w+)'/g)].map((m) => m[1]);
check('all preset methods whitelisted', presetMethods.length >= 7 &&
  presetMethods.every((m) => methods.includes(m)));
check('presets run via mixnet only', main.includes("rpcCall('mixnet', preset.method"));
// 4. Required v2 features present.
for (const [name, needle] of [
  ['query history', 'recordHistory'], ['history limit', 'HISTORY_LIMIT'],
  ['latency comparison', 'renderLatency'], ['direct latency baseline', "rpcCall('direct', 'eth_blockNumber'"],
  ['proof export download', 'exportProof'], ['connection status', 'renderConn'],
  ['tunnel setup timing', 'tunnelSetupMs'], ['error taxonomy', 'classifyError'],
  ['offline handling', "addEventListener('offline'"], ['non-JSON = failure', 'non-JSON'],
  ['result-less = failure', 'no result field'], ['address validation', 'validAddress'],
  ['history clear', 'clearHistory'], ['HTML escaping', 'const esc'],
]) check('feature: ' + name, main.includes(needle));
// 5. Index exposes every element main.js wires up.
for (const id of ['run','addr','method','presets','exportProof','exportProof2','copy',
  'netSelect','netMethod','netAddr','netRun','netError','netResult','routingBody','proofMainnet',
  'historyBody','clearHistory','connTunnel','connSetup','connExit','connCalls',
  'latDirect','latMix','latDirectBar','latMixBar','latNote','coachList','score',
  'direct','exit','block','bal','verdict','errorBox','result','log','proof',
  'statusDot','statusText','meterFill','scoreNote']) {
  check('index has #' + id, index.includes('id="' + id + '"'));
}
// 6. Bundle parts reassemble to the manifest size.
if (existsSync(new URL('bundle/parts.json', root))) {
  const manifest = JSON.parse(read('bundle/parts.json'));
  let total = 0;
  for (let i = 1; i <= manifest.parts; i++) {
    total += read(`bundle/part-${String(i).padStart(2, '0')}.txt`).length;
  }
  check(`bundle parts integrity (${manifest.parts} parts)`, total === manifest.chars);
} else check('bundle parts exist', false);
// 7. Docs present.
check('ARCHITECTURE.md present', existsSync(new URL('ARCHITECTURE.md', root)));
check('README mentions v2 features', /history/i.test(read('README.md')) && /latency/i.test(read('README.md')));

// 8. Mainnet via mixnet, fail-closed, routing report (v3).
check('mainnet endpoint defined', main.includes('https://bsc-rpc.publicnode.com'));
check('fail-closed guard present', main.includes('FAIL-CLOSED'));
check('mixnet query without tunnel refused', main.includes("transport === 'mixnet' && !state.ready"));
check('direct mainnet rejected in code', main.includes("transport === 'direct' && networkKey === 'mainnet'"));
check('panel queries via mixnet only', main.includes("rpcCall('mixnet', method, addr, networkKey)"));
check('routing report recorded + rendered', main.includes('recordRouting') && main.includes('renderRouting'));
check('index has routing report section', index.includes('Routing report'));
check('index inline stub is fail-closed refusal', index.includes('FAIL-CLOSED: the mixnet app bundle has not loaded'));
check('index has no direct mainnet fetch', !/fetch\(net\.rpc/.test(index) && !index.includes('direct public RPC (not mixnet)'));
check('recorded mainnet proof present', existsSync(new URL('proof-mainnet.json', root)));
if (existsSync(new URL('proof-mainnet.json', root))) {
  const pm = JSON.parse(read('proof-mainnet.json'));
  check('mainnet proof: IPs differ', pm.directIp && pm.mixExitIp && pm.directIp !== pm.mixExitIp);
  check('mainnet proof: chain 56 + real block', pm.mainnetChainIdMeasured === 56 && pm.mainnetBlockNumber > 100000000);
  check('mainnet proof: fail-closed refused x2, 0 direct', pm.failClosedBeforeTunnel.refused &&
    pm.failClosedSimulatedTunnelFailure.refused &&
    pm.failClosedBeforeTunnel.directFetchesDuringRefusal === 0 &&
    pm.failClosedSimulatedTunnelFailure.directFetchesDuringRefusal === 0 &&
    pm.mainnetRpcContactedDirectly === false);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
