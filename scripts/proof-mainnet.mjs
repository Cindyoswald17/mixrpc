// Recorded proof: BSC mainnet (chain 56) READ-ONLY query VIA the Nym mixnet,
// plus a fail-closed demonstration. No wallet, no signing, no transaction.
// The mainnet RPC endpoint is only ever contacted through mixFetch; there is
// no direct-fetch code path to it in this script (direct fetch is used only
// for the IP-echo comparison, and that is counted and reported).
import { setupMixTunnel, mixFetch, disconnectMixTunnel } from '@nymproject/mix-fetch';
import fs from 'node:fs';

const MAINNET_RPC = 'https://bsc-rpc.publicnode.com';
const TESTNET_RPC = 'https://bsc-testnet-rpc.publicnode.com';
const IP_ECHO = 'https://api.ipify.org?format=json';
const DEMO_ADDR = '0xa63f99C11D3ADfF1158a1ADd86C83c9BF24fB6a2';
const READ_METHODS = new Set(['eth_blockNumber', 'eth_chainId', 'eth_gasPrice',
  'eth_getBalance', 'eth_getTransactionCount', 'eth_getCode', 'eth_getBlockByNumber']);

let tunnelReady = false;
let directFetches = []; // every direct (non-mixnet) destination, for the routing report

async function directFetch(url, opts) {
  directFetches.push(url);
  return fetch(url, opts);
}

// Fail-closed guard: if the tunnel is not up (or setup fails), the query is
// REFUSED. It never falls back to a direct connection.
async function queryViaMixnetOnly(rpc, method, params, { simulateTunnelFailure = false } = {}) {
  if (!READ_METHODS.has(method)) throw new Error(`FAIL-CLOSED: method ${method} not on read-only whitelist. Nothing was sent.`);
  if (simulateTunnelFailure || !tunnelReady) {
    throw new Error('FAIL-CLOSED: mixnet tunnel unavailable — query refused. No direct fallback was attempted; the RPC endpoint was not contacted.');
  }
  const res = await mixFetch(rpc, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: Date.now(), method, params }),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${rpc} via mixnet`);
  const json = await res.json();
  if (json.error) throw new Error(`RPC error ${json.error.code}: ${json.error.message}`);
  if (!('result' in json)) throw new Error('Response had no result field. Treated as failure.');
  return json.result;
}

const out = {
  kind: 'recorded-static-proof',
  note: 'Values below were measured live when this script ran, then recorded. They are not a live measurement for later page visitors; the page can re-run the same queries live through the mixnet.',
  startedAt: new Date().toISOString(),
  mainnetRpc: MAINNET_RPC, mainnetChainId: 56,
  testnetRpc: TESTNET_RPC, testnetChainId: 97,
  mode: 'read-only whitelist, no wallet, no signing, no transaction',
};

try {
  // 1) Fail-closed demo BEFORE tunnel setup: must refuse, must not contact RPC.
  const beforeDirect = directFetches.length;
  try {
    await queryViaMixnetOnly(MAINNET_RPC, 'eth_blockNumber', []);
    out.failClosedBeforeTunnel = { refused: false, error: 'UNEXPECTED: query succeeded without tunnel' };
  } catch (e) {
    out.failClosedBeforeTunnel = {
      refused: true, message: e.message,
      directFetchesDuringRefusal: directFetches.length - beforeDirect,
    };
  }

  // 2) Direct IP (comparison only, labelled direct).
  const d = await directFetch(IP_ECHO);
  out.directIp = (await d.json()).ip;

  // 3) Tunnel setup (timed).
  const t0 = Date.now();
  await setupMixTunnel();
  tunnelReady = true;
  out.tunnelSetupMs = Date.now() - t0;

  // 4) Exit IP via mixnet.
  const m = await mixFetch(IP_ECHO);
  out.mixExitIp = (await m.json()).ip;
  out.mixIpStatus = m.status;
  out.ipProofHolds = out.directIp !== out.mixExitIp;

  // 5) Mainnet read-only queries VIA mixnet only.
  const q0 = Date.now();
  out.mainnetChainIdHex = await queryViaMixnetOnly(MAINNET_RPC, 'eth_chainId', []);
  out.mainnetChainIdMeasured = parseInt(out.mainnetChainIdHex, 16);
  out.mainnetBlockHex = await queryViaMixnetOnly(MAINNET_RPC, 'eth_blockNumber', []);
  out.mainnetBlockNumber = parseInt(out.mainnetBlockHex, 16);
  out.mainnetGasPriceWeiHex = await queryViaMixnetOnly(MAINNET_RPC, 'eth_gasPrice', []);
  out.mainnetBalanceWeiHex = await queryViaMixnetOnly(MAINNET_RPC, 'eth_getBalance', [DEMO_ADDR, 'latest']);
  out.mainnetQueryMsTotal = Date.now() - q0;
  out.mainnetTransport = 'Nym mixnet (mixFetch) only — endpoint saw the mixnet exit IP above, not the direct IP';

  // 6) Fail-closed demo with simulated tunnel failure AFTER a working tunnel:
  //    still refuses, still zero direct fetches during the refusal.
  const before2 = directFetches.length;
  try {
    await queryViaMixnetOnly(MAINNET_RPC, 'eth_blockNumber', [], { simulateTunnelFailure: true });
    out.failClosedSimulatedTunnelFailure = { refused: false, error: 'UNEXPECTED: query succeeded' };
  } catch (e) {
    out.failClosedSimulatedTunnelFailure = {
      refused: true, message: e.message,
      directFetchesDuringRefusal: directFetches.length - before2,
    };
  }

  // 7) Routing report for this proof run.
  out.routingReport = [
    { destination: IP_ECHO, transport: 'direct', purpose: 'direct-IP comparison (intentional, labelled)' },
    { destination: IP_ECHO, transport: 'mixnet', purpose: 'mixnet exit-IP measurement' },
    { destination: MAINNET_RPC, transport: 'mixnet', purpose: 'BSC mainnet read-only queries (chain 56)' },
    { destination: 'Nym mixnet infrastructure (gateways/mix nodes chosen by @nymproject/mix-fetch SDK)', transport: 'mixnet tunnel setup', purpose: 'tunnel establishment; exact gateway hosts are chosen by the SDK at runtime and are not exposed to this script' },
  ];
  out.directDestinationsContacted = [...new Set(directFetches)];
  out.mainnetRpcContactedDirectly = directFetches.some((u) => u.includes('bsc-rpc.publicnode.com'));
} catch (e) {
  out.error = String((e && e.stack) || e);
}
out.finishedAt = new Date().toISOString();
fs.writeFileSync(new URL('../proof-mainnet.json', import.meta.url), JSON.stringify(out, null, 2) + '\n');
console.log(JSON.stringify(out, null, 2));
await disconnectMixTunnel().catch(() => {});
process.exit(out.error || !out.ipProofHolds || out.mainnetRpcContactedDirectly ? 1 : 0);
