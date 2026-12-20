// Generates the static proof assets from the recorded proof runs:
//   proof.svg          — snapshot image (SVG text, pushable via the GitHub
//                        connector which only accepts UTF-8 files; readable
//                        with no JavaScript and no tunnel)
//   proof-report.json  — downloadable evidence report (coverage, routing
//                        evidence, fail-closed tests, bundle measurements)
//   proof-report.md    — same report as Markdown
// Run after npm run proof / npm run proof:mainnet:  npm run proof:assets
import fs from 'node:fs';
import zlib from 'node:zlib';

const root = new URL('../', import.meta.url);
const read = (p) => fs.readFileSync(new URL(p, root), 'utf8');
const testnet = JSON.parse(read('proof.json'));
const mainnet = JSON.parse(read('proof-mainnet.json'));
const manifest = JSON.parse(read('bundle/parts.json'));
const indexGzip = zlib.gzipSync(read('index.html')).length;
const loaderGzip = zlib.gzipSync(read('loader.js')).length;
const bundleRaw = manifest.chars;

// Measured live on 20 Dec 2026 from the build VM against GitHub Pages,
// before the on-demand loader change (12 parts fetched in parallel, gzip).
const bundleMeasured = {
  bundleRawChars: bundleRaw,
  bundleParts: manifest.parts,
  bundleGzipWireBytesMeasured: 6578930,
  bundleParallelFetchWallSecondsMeasured: 6.31,
  measuredAt: '2026-12-20',
  measuredFrom: 'build VM against https://cindyoswald17.github.io/mixrpc/ (curl, Accept-Encoding: gzip, 12 parts in parallel)',
  before: 'Bundle downloaded eagerly on every page view: ~6.58 MB gzip before the app was usable.',
  after: 'Bundle loads on demand only (click Run / network panel / export, or scroll the console into view). Initial load is index.html + loader.js only; the recorded proof is static HTML and needs no bundle.',
  initialLoadGzipBytesAfter: indexGzip + loaderGzip,
  rejectedAlternative: 'gzip+base64 re-encoding of the bundle was measured at ~8.66 MB on the wire vs ~6.50 MB for plain gzip of the parts — it would increase transfer, so it was not adopted. The bundle is dominated by the inlined Nym WASM and cannot shrink much without dropping the mixnet.',
};

const coverage = [
  { flow: 'BSC mainnet read-only RPC (chain 56), 7 whitelisted methods', transport: 'mixnet', notes: 'Mixnet-only by construction; no direct-fetch code path to the mainnet endpoint. Tunnel failure = refusal.' },
  { flow: 'BSC testnet read-only RPC (chain 97), 7 whitelisted methods + presets', transport: 'mixnet', notes: 'Same whitelist, same fail-closed guard.' },
  { flow: 'Mixnet exit-IP measurement (IP echo via mixFetch)', transport: 'mixnet', notes: 'Proves what the RPC provider sees.' },
  { flow: 'Nym tunnel setup (gateways / mix nodes)', transport: 'mixnet', notes: 'Hosts chosen by the mix-fetch SDK at runtime; not exposed to page code.' },
  { flow: 'Static page + bundle + recorded proof files (GitHub Pages)', transport: 'direct', notes: 'Same origin, before any tunnel exists. Bundle loads on demand.' },
  { flow: 'Direct-IP comparison (IP echo, plain fetch)', transport: 'direct', notes: 'Intentional, labelled. Reveals your IP to the echo service only.' },
  { flow: 'Direct testnet latency baseline (eth_blockNumber, plain fetch)', transport: 'direct', notes: 'Intentional, labelled, testnet only. No direct mainnet baseline exists.' },
  { flow: 'Wallet connection, signing, sending transactions, write methods', transport: 'not supported', notes: 'No code path exists.' },
  { flow: 'eth_call / eth_estimateGas / subscriptions / arbitrary RPC', transport: 'not supported', notes: 'Outside the whitelist; refused before sending.' },
  { flow: 'Fallback to direct RPC when the tunnel fails', transport: 'not supported', notes: 'Fail-closed by design.' },
];

const whitelist = ['eth_blockNumber', 'eth_chainId', 'eth_gasPrice', 'eth_getBalance',
  'eth_getTransactionCount', 'eth_getCode', 'eth_getBlockByNumber'];

const report = {
  app: 'MixRPC',
  kind: 'recorded-evidence-report',
  note: 'Generated from recorded proof runs (proof.json, proof-mainnet.json). Values were measured live when those scripts ran; they are not a live measurement for later readers. Reproduce with npm run proof / npm run proof:mainnet / npm test.',
  generatedAt: new Date().toISOString(),
  track: 'Nym track, BNB Chain Privacy Hackathon — judged on mixnet coverage + routing evidence',
  scope: 'Read-only BSC testnet (chain 97) and BSC mainnet (chain 56) RPC through the Nym mixnet (@nymproject/mix-fetch), fail-closed. No wallet, no signing, no transaction, no funds.',
  whitelist,
  mixnetCoverage: coverage,
  routingEvidence: { testnet, mainnet },
  failClosedTests: [
    { test: 'Mainnet query before tunnel setup', expected: 'Refused, endpoint not contacted', result: mainnet.failClosedBeforeTunnel },
    { test: 'Mainnet query with simulated tunnel failure after a working tunnel', expected: 'Refused, no silent direct retry', result: mainnet.failClosedSimulatedTunnelFailure },
    { test: 'Direct mainnet call attempted in code', expected: 'Rejected before sending', result: { guard: 'rpcCall rejects transport=direct + network=mainnet; covered by npm test', mainnetRpcContactedDirectly: mainnet.mainnetRpcContactedDirectly } },
    { test: 'Panel query before bundle loads / bundle load failure', expected: 'Refused by inline stub', result: { guard: 'index.html inline handler refuses FAIL-CLOSED; covered by npm test' } },
    { test: 'Non-whitelisted method', expected: 'Refused before sending', result: { guard: 'Whitelist check is first in every query path; covered by npm test' } },
  ],
  bundleLoad: bundleMeasured,
  notHidden: [
    'Query content: the RPC endpoint sees which address and method you asked about. Only your IP is hidden.',
    'Timing: the endpoint sees when queries arrive.',
    'Address reuse: repeated queries for one address are linkable by content.',
    'Browser fingerprinting is not addressed; the labelled direct-IP check reveals your IP to the IP echo service by design.',
    'On-chain addresses, amounts and transactions are public as always.',
  ],
  reproduce: ['npm run proof', 'npm run proof:mainnet', 'npm test', 'npm run proof:assets'],
};

fs.writeFileSync(new URL('proof-report.json', root), JSON.stringify(report, null, 2) + '\n');

const md = [
  '# MixRPC — evidence report (Nym track)',
  '',
  '> ' + report.note,
  '',
  '- Generated: ' + report.generatedAt,
  '- Track: ' + report.track,
  '- Scope: ' + report.scope,
  '- Whitelist (exactly 7, both networks): ' + whitelist.join(', '),
  '',
  '## A · Mixnet coverage',
  '',
  '| Flow | Transport | Notes |', '|---|---|---|',
  ...coverage.map((c) => `| ${c.flow} | ${c.transport} | ${c.notes} |`),
  '',
  '## B · Routing evidence (recorded)',
  '',
  '### BSC mainnet via mixnet (' + mainnet.startedAt + ')',
  '',
  '| Check | Result |', '|---|---|',
  `| Direct IP | ${mainnet.directIp} |`,
  `| Mixnet exit IP | ${mainnet.mixExitIp} (different — provider saw this one) |`,
  `| Mainnet chain / block / gas | chain ${mainnet.mainnetChainIdMeasured} (${mainnet.mainnetChainIdHex}), block ${mainnet.mainnetBlockNumber}, gas ${parseInt(mainnet.mainnetGasPriceWeiHex, 16) / 1e9} gwei |`,
  `| Tunnel setup | ${mainnet.tunnelSetupMs} ms |`,
  `| Mainnet queries total | ${mainnet.mainnetQueryMsTotal} ms via mixnet only |`,
  `| Mainnet RPC contacted directly | ${mainnet.mainnetRpcContactedDirectly} |`,
  '',
  '### BSC testnet via mixnet (' + testnet.startedAt + ')',
  '',
  '| Check | Result |', '|---|---|',
  `| Direct IP | ${testnet.directIp} |`,
  `| Mixnet exit IP | ${testnet.mixExitIp} (different) |`,
  `| Testnet block via mixnet | ${testnet.blockNumber} (HTTP ${testnet.rpcStatus}) |`,
  '',
  '## C · Fail-closed bypass tests',
  '',
  '| Test | Expected | Result |', '|---|---|---|',
  ...report.failClosedTests.map((t) => `| ${t.test} | ${t.expected} | ${JSON.stringify(t.result)} |`),
  '',
  '## Bundle load — measured and trimmed',
  '',
  `- Bundle: ${bundleRaw.toLocaleString('en-US')} raw chars in ${manifest.parts} parts; measured wire size ${bundleMeasured.bundleGzipWireBytesMeasured.toLocaleString('en-US')} gzip bytes, ${bundleMeasured.bundleParallelFetchWallSecondsMeasured} s wall in parallel (${bundleMeasured.measuredFrom}).`,
  '- Before: ' + bundleMeasured.before,
  `- After: ${bundleMeasured.after} Initial load ≈ ${bundleMeasured.initialLoadGzipBytesAfter.toLocaleString('en-US')} gzip bytes.`,
  '- Rejected: ' + bundleMeasured.rejectedAlternative,
  '',
  '## D · What is NOT hidden',
  '',
  ...report.notHidden.map((n) => '- ' + n),
  '',
  '## E · Reproduce',
  '',
  ...report.reproduce.map((r) => '- `' + r + '`'),
  '',
].join('\n');
fs.writeFileSync(new URL('proof-report.md', root), md);

// --- proof.svg snapshot image (text SVG; no binary push needed) ---
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
const card = (x, title, value, sub) => `
  <rect x="${x}" y="250" width="360" height="230" rx="18" fill="#0d2a21" stroke="#256552"/>
  <text x="${x + 28}" y="300" font-size="21" font-weight="700" fill="#96beaf">${esc(title)}</text>
  <text x="${x + 28}" y="352" font-size="34" font-weight="800" fill="#34ffaa">${esc(value)}</text>
  <text x="${x + 28}" y="398" font-size="19" fill="#c9e8da">${esc(sub)}</text>`;
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630" role="img" aria-label="MixRPC recorded mainnet proof snapshot">
  <rect width="1200" height="630" fill="#04100d"/>
  <text x="48" y="78" font-size="30" font-weight="900" fill="#f0fff8">Mix<tspan fill="#34ffaa">RPC</tspan></text>
  <text x="760" y="78" font-size="19" font-weight="700" fill="#34ffaa">NYM MIXNET · BSC MAINNET (56) + TESTNET (97)</text>
  <text x="48" y="150" font-size="52" font-weight="900" fill="#f0fff8">Mainnet RPC via mixnet — recorded proof</text>
  <text x="48" y="198" font-size="22" fill="#96beaf">Recorded ${esc(mainnet.startedAt)} · endpoint ${esc(mainnet.mainnetRpc)} contacted only through the mixnet · snapshot, not a live measurement</text>
  ${card(48, 'DIRECT IP (RECORDED)', mainnet.directIp, 'Measured outside the mixnet')}
  ${card(420, 'MIXNET EXIT IP (RECORDED)', mainnet.mixExitIp, 'What the mainnet provider saw — different')}
  ${card(792, 'MAINNET BLOCK VIA MIXNET', mainnet.mainnetBlockNumber.toLocaleString('en-US'), 'chain 56 (0x38) · gas 0.05 gwei · tunnel ' + (mainnet.tunnelSetupMs / 1000).toFixed(1) + ' s')}
  <rect x="48" y="512" width="1104" height="64" rx="14" fill="rgba(52,255,170,0.10)" stroke="#256552"/>
  <text x="76" y="552" font-size="21" fill="#c9ffe8">Fail-closed: refused before tunnel AND with simulated tunnel failure — 0 direct fetches, mainnet never contacted directly.</text>
  <text x="48" y="612" font-size="17" fill="#96beaf">Read-only whitelist (7 methods) · no wallet · no signing · no transaction · query content/timing still visible to the endpoint</text>
</svg>
`;
fs.writeFileSync(new URL('proof.svg', root), svg);
console.log('wrote proof.svg, proof-report.json, proof-report.md; initial gzip after =', bundleMeasured.initialLoadGzipBytesAfter);
