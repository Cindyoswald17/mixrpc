// Offline checks for MixRPC v2: whitelist scope, preset integrity,
// error taxonomy strings, bundle-part integrity, and no-signing guarantee.
// Run: npm test   (no network, no tunnel)
import { readFileSync, existsSync } from 'node:fs';

const root = new URL('../', import.meta.url);
const read = (p) => readFileSync(new URL(p, root), 'utf8');
const main = read('app/main.js');
const loader = read('loader.js');
const index = read('index.html');
let pass = 0, fail = 0;
const check = (name, cond) => { cond ? pass++ : fail++; console.log((cond ? 'PASS' : 'FAIL') + ' ' + name); };

// 1. Wallet is never asked to send/sign; broadcast is raw-tx via mixnet only.
for (const bad of ['eth_sendTransaction', 'personal_sign', 'eth_signTypedData', 'signTypedData']) {
  // Mentions in explanatory comments are fine; invocation is not.
  check('no invocation of ' + bad,
    !new RegExp("method:\\s*['\"]" + bad).test(main) && !main.includes("request({ method: '" + bad));
}
check('raw broadcast via mixnet helper', main.includes("mixnetRpcRaw('eth_sendRawTransaction'"));
check('wallet connect testnet-only guard', main.includes('chainId !== 97') && main.includes("'0x61'"));
// 2. Whitelist contains exactly the seven read methods.
const wl = main.match(/const READ_METHODS = \{([\s\S]*?)\};/)[1];
const methods = [...wl.matchAll(/^\s{2}(eth_\w+):/gm)].map((m) => m[1]);
check('whitelist = 7 read methods', methods.length === 7 &&
  methods.every((m) => ['eth_blockNumber','eth_chainId','eth_gasPrice','eth_getBalance',
    'eth_getTransactionCount','eth_getCode','eth_getBlockByNumber'].includes(m)));
// 3. Every preset method is whitelisted; presets are mixnet-only.
const presetBlock = main.match(/const PRESETS = \[([\s\S]*?)\];/)[1];
const presetMethods = [...presetBlock.matchAll(/method: '(eth_\w+)'/g)].map((m) => m[1]);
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
  'historyBody','clearHistory','exportProofMd','connTunnel','connSetup','connExit','connCalls',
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
check('index inline stub is fail-closed refusal', index.includes('FAIL-CLOSED: the mixnet app bundle could not be loaded'));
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


// 9. Evidence page: coverage table, static proof image/downloads, fail-closed
//    table, honest limits, Nym-track structure (v3.1).
for (const [name, needle] of [
  ['coverage table', 'Mixnet coverage — flow by flow'],
  ['routing evidence section', 'Routing evidence'],
  ['fail-closed test table', 'Fail-closed bypass tests'],
  ['not-hidden section', 'does NOT hide'],
  ['static proof image', 'src="proof.svg"'],
  ['download json', 'href="proof-report.json"'],
  ['download md', 'href="proof-report.md"'],
  ['bundle measurement note', '6,504,558'],
  ['panel has all 7 methods', null],
]) {
  if (needle) check('evidence: ' + name, index.includes(needle));
}
const panelOpts = [...index.matchAll(/<option value="(eth_\w+)">/g)].map((m) => m[1]);
check('panel options cover 7-method whitelist', methods.every((m) => panelOpts.includes(m)));
check('panel methods derive from whitelist', main.includes('Object.keys(READ_METHODS)'));
check('markdown export present', main.includes('buildProofMarkdown') && main.includes('exportProofMarkdown'));
check('lazy bundle loader', loader.includes('__loadMixrpcBundle') && loader.includes('IntersectionObserver'));
check('loader does not auto-fetch bundle eagerly', !/^ {0,2}window\.__loadMixrpcBundle\(\)/m.test(loader));
for (const f of ['proof.svg', 'proof-report.json', 'proof-report.md', 'scripts/make-proof-assets.mjs']) {
  check('asset present: ' + f, existsSync(new URL(f, root)));
}
if (existsSync(new URL('proof-report.json', root))) {
  const rep = JSON.parse(read('proof-report.json'));
  check('report: coverage rows mixnet+direct+unsupported',
    rep.mixnetCoverage.some((c) => c.transport === 'mixnet') &&
    rep.mixnetCoverage.some((c) => c.transport === 'direct') &&
    rep.mixnetCoverage.some((c) => c.transport === 'not supported'));
  check('report: fail-closed tests recorded', rep.failClosedTests.length >= 5);
  check('report: bundle before/after numbers', rep.bundleLoad.bundleGzipWireBytesMeasured > 0 &&
    rep.bundleLoad.initialLoadGzipBytesAfter < 100000);
  check('report: not-hidden stated', rep.notHidden.length >= 4);
}
check('README embeds proof.svg', read('README.md').includes('proof.svg'));
check('no direct fetch to mainnet anywhere except egress self-test',
  ![index, loader].some((t) => /fetch\([^)]*bsc-rpc\.publicnode/.test(t)) &&
  (main.match(/fetch\('https:\/\/bsc-rpc\.publicnode\.com\/'/g) || []).length === 1 &&
  main.includes('Egress self-test'));

// 10. Wallet/tx/DNS/websocket/CSP (v4).
const txcore = read('app/txcore.js');
check('txcore refuses non-97 signing', txcore.includes('chainId !== TESTNET_CHAIN_ID'));
check('mix-dns wired', main.includes("from '@nymproject/mix-dns'") && main.includes('mixDNS(host)'));
check('mix-websocket wired', main.includes("from '@nymproject/mix-websocket'") && main.includes('new MixWebSocket'));
check('newHeads subscribe', main.includes("'eth_subscribe'") && main.includes("'newHeads'"));
const csp = (index.match(/Content-Security-Policy" content="([^"]+)"/) || [])[1] || '';
check('CSP present with connect-src', csp.includes('connect-src'));
check('CSP excludes mainnet RPC host', !csp.includes('bsc-rpc.publicnode.com'));
check('CSP allows wss gateways + validator', csp.includes('wss:') && csp.includes('validator.nymtech.net'));
for (const id of ['walletConnect','walletAddr','walletBal','burnerNew','burnerAddr','burnerBal',
  'burnerCheck','burnerSend','txError','txResult','dnsHost','dnsRun','dnsError','dnsResult',
  'wsRun','wsStop','wsError','wsResult','egressRun','egressResult','proofTx']) {
  check('index has #' + id, index.includes('id="' + id + '"'));
}
if (existsSync(new URL('proof-tx.json', root))) {
  const pt = JSON.parse(read('proof-tx.json'));
  check('tx proof: receipt ok + verified 2 RPC', pt.receipt && pt.receipt.status === '0x1' &&
    pt.verify_rpc1 === true && pt.verify_rpc2 === true);
  check('tx proof: chain 97 + bscscan link', pt.tx && pt.tx.chainId === 97 &&
    pt.bscscanUrl === 'https://testnet.bscscan.com/tx/' + pt.txHash);
  check('tx proof: IPs differ, mainnet untouched', pt.directIp !== pt.mixExitIp && pt.mainnetTouched === false);
} else check('proof-tx.json present', false);

// 11. txcore known-answer vectors (keccak, address, mainnet refusal).
const core = await import(new URL('app/txcore.js', root));
check('keccak256 empty vector', core.bytesToHex(core.keccak256(new Uint8Array(0))) ===
  '0xc5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470');
const one = new Uint8Array(32); one[31] = 1;
check('address from privkey 1', core.addressFromPrivateKey(one) ===
  '0x7e5f4552091a69125d5dfcb7b8c2659029395bdf');
let refused56 = false;
try {
  core.signTestnetTx({ chainId: 56, nonce: 0, gasPrice: 1n, gasLimit: 21000,
    to: '0x7e5f4552091a69125d5dfcb7b8c2659029395bdf', value: 0n }, one);
} catch { refused56 = true; }
check('signing chain 56 refused', refused56);
const signed97 = core.signTestnetTx({ chainId: 97, nonce: 0, gasPrice: 1000000000n,
  gasLimit: 21000, to: '0x7e5f4552091a69125d5dfcb7b8c2659029395bdf', value: 0n }, one);
check('signing chain 97 v=229/230', signed97.v === 229 || signed97.v === 230);


// 12. Egress browser proof, registry attestation, tunnel retry, bundle cache (v5).
check('retry module wired', main.includes("from './retry.js'") && main.includes('withRetry('));
check('retry status shown in UI', main.includes('retrying in') && main.includes('no direct fallback'));
check('loader caches bundle parts', loader.includes('caches.open') && loader.includes('mixrpc-bundle-'));
check('loader verifies bundle sha256', loader.includes('SHA-256') && loader.includes('manifest.sha256'));
check('split-bundle writes sha256 manifest', read('scripts/split-bundle.mjs').includes('createHash'));
if (existsSync(new URL('bundle/parts.json', root))) {
  const manifest = JSON.parse(read('bundle/parts.json'));
  check('bundle manifest has sha256', /^[0-9a-f]{64}$/.test(manifest.sha256 || ''));
}
const retry = await import(new URL('app/retry.js', root));
{
  let calls = 0; const delays = []; const seen = [];
  const { value, attemptsUsed } = await retry.withRetry(
    async () => { calls++; if (calls < 3) throw new Error('gateway failed'); return 'tunnel'; },
    { attempts: 3, backoffMs: [2000, 5000], sleep: async (ms) => { delays.push(ms); },
      onRetry: (r) => seen.push(r.attempt) });
  check('retry: succeeds on 3rd attempt', value === 'tunnel' && attemptsUsed === 3 && calls === 3);
  check('retry: backoff 2s then 5s', delays.join(',') === '2000,5000' && seen.join(',') === '1,2');
  let calls2 = 0; let threw = false;
  try {
    await retry.withRetry(async () => { calls2++; throw new Error('gateway down'); },
      { attempts: 3, backoffMs: [1, 1], sleep: async () => {} });
  } catch (e) { threw = e.attemptsUsed === 3; }
  check('retry: exhausts attempts then throws (fail-closed)', threw && calls2 === 3);
  const retrySrc = read('app/retry.js');
  check('retry: no direct fallback code path', !/fetch\(/.test(retrySrc) && !retrySrc.includes('publicnode'));
}
if (existsSync(new URL('proof-egress.json', root))) {
  const pe = JSON.parse(read('proof-egress.json'));
  check('egress proof: blocked in real browser', pe.blocked === true && /Chromium/.test(pe.browser));
  check('egress proof: zero mainnet requests', pe.mainnetRequestsMade === 0);
  check('egress proof: CSP violation in console', pe.consoleCspViolations.length >= 1 &&
    pe.consoleCspViolations[0].text.includes('Content Security Policy'));
  check('egress proof: routing recorded refusal', pe.routingReportRows.some((r) => r.includes('blocked by CSP')));
} else check('proof-egress.json present', false);
check('registry contract source present', existsSync(new URL('contracts/MixRPCRegistry.sol', root)));
check('registry script present', existsSync(new URL('scripts/proof-registry.mjs', root)));
check('txcore contract creation guard', txcore.includes('isCreate'));
check('txcore signDigest present', txcore.includes('export function signDigest'));
{
  const digest = core.keccak256(new TextEncoder().encode('mixrpc-attestation-test'));
  const sig = core.signDigest(digest, one);
  check('signDigest v=27/28, r/s 32 bytes', (sig.v === 27 || sig.v === 28) &&
    sig.r.length === 66 && sig.s.length === 66);
  let createRefused = false;
  try { core.signTestnetTx({ chainId: 56, nonce: 0, gasPrice: 1n, gasLimit: 100000, to: null, value: 0n, data: '0x6000' }, one); }
  catch { createRefused = true; }
  check('contract creation on chain 56 refused', createRefused);
  const created = core.signTestnetTx({ chainId: 97, nonce: 0, gasPrice: 1n, gasLimit: 100000, to: null, value: 0n, data: '0x6000' }, one);
  check('contract creation on chain 97 signs', created.rawTx.startsWith('0x') && created.v === 229 || created.v === 230);
}
if (existsSync(new URL('proof-registry.json', root))) {
  const pr = JSON.parse(read('proof-registry.json'));
  check('registry proof: contract + attest tx', /^0x[0-9a-fA-F]{40}$/.test(pr.contractAddress || '') &&
    /^0x[0-9a-f]{64}$/.test(pr.attestTxHash || ''));
  check('registry proof: verified on 2 RPCs', pr.verify_rpc1 && pr.verify_rpc2 &&
    pr.verify_rpc1.entryMatches && pr.verify_rpc2.entryMatches &&
    pr.verify_rpc1.codePresent && pr.verify_rpc2.codePresent &&
    pr.verify_rpc1.count >= 1 && pr.verify_rpc2.count >= 1);
  check('registry proof: broadcast via mixnet, mainnet untouched',
    /mixnet/.test(pr.attestTransport || '') && pr.mainnetTouched === false);
  check('registry proof: honest limits stated', /anyone can attest any hash/i.test(pr.doesNotProve || ''));
} else check('proof-registry.json present', false);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
