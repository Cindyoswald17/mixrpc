// Recorded proof: a real BSC TESTNET (chain 97) transaction BROADCAST
// through the Nym mixnet. A single-purpose burner key is generated in
// memory, funded with a small amount of tBNB, signs a 0-value self-transfer
// locally (app/txcore.js), and the raw signed transaction is sent with
// eth_sendRawTransaction via mixFetch only — fail-closed, no direct fallback
// for the broadcast. Mainnet is never touched: txcore refuses to sign any
// chain except 97.
//
// Funding: set FUNDING_PRIVATE_KEY (testnet key with tBNB) or
// FUNDING_KEY_FILE (JSON with employer.privateKey). The funding transfer
// itself is a direct RPC call and is labelled as such in the proof; only
// the burner's transaction claims mixnet broadcast. No real funds anywhere.
import { setupMixTunnel, mixFetch, disconnectMixTunnel } from '@nymproject/mix-fetch';
import fs from 'node:fs';
import { generateBurnerKey, addressFromPrivateKey, signTestnetTx, hexToBytes } from '../app/txcore.js';

const TESTNET_RPC = 'https://bsc-testnet-rpc.publicnode.com';
const TESTNET_RPC_2 = 'https://data-seed-prebsc-1-s1.bnbchain.org:8545';
const IP_ECHO = 'https://api.ipify.org?format=json';
const FUND_WEI = 1000000000000000n; // 0.001 tBNB, gas for one 0-value tx

async function rpc(fetchFn, url, method, params) {
  const res = await fetchFn(url, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: Date.now(), method, params }),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${url}`);
  const json = await res.json();
  if (json.error) throw new Error(`RPC ${method} error ${json.error.code}: ${json.error.message}`);
  return json.result;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitReceipt(fetchFn, url, hash, tries = 40) {
  for (let i = 0; i < tries; i++) {
    const receipt = await rpc(fetchFn, url, 'eth_getTransactionReceipt', [hash]).catch(() => null);
    if (receipt) return receipt;
    await sleep(3000);
  }
  throw new Error('Receipt not seen for ' + hash);
}

function loadFundingKey() {
  if (process.env.FUNDING_PRIVATE_KEY) return hexToBytes(process.env.FUNDING_PRIVATE_KEY);
  const file = process.env.FUNDING_KEY_FILE ||
    new URL('../../hidden_files/sealedpayroll-testnet-wallet.json', import.meta.url).pathname;
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  const key = data.employer && (data.employer.privateKey || data.employer.key);
  if (!key) throw new Error('No funding key found. Set FUNDING_PRIVATE_KEY to a testnet key with tBNB.');
  return hexToBytes(key);
}

const out = {
  kind: 'recorded-static-proof',
  note: 'Measured live when this script ran, then recorded. The burner key was generated in memory for this run only and discarded; it is not in this file.',
  startedAt: new Date().toISOString(),
  testnetRpc: TESTNET_RPC, testnetChainId: 97,
  mode: 'testnet burner wallet, locally signed, broadcast via Nym mixnet (eth_sendRawTransaction via mixFetch), fail-closed. Mainnet read-only, never signed.',
};

try {
  const d = await fetch(IP_ECHO);
  out.directIp = (await d.json()).ip;

  const burnerKey = generateBurnerKey();
  out.burnerAddress = addressFromPrivateKey(burnerKey);
  console.log('Burner:', out.burnerAddress);

  // Funding step (direct, labelled): existing agent testnet wallet -> burner.
  const fundingKey = loadFundingKey();
  out.fundingAddress = addressFromPrivateKey(fundingKey);
  const fundNonce = parseInt(await rpc(fetch, TESTNET_RPC, 'eth_getTransactionCount', [out.fundingAddress, 'latest']), 16);
  const gasPrice = BigInt(await rpc(fetch, TESTNET_RPC, 'eth_gasPrice', []));
  const fundTx = signTestnetTx({
    chainId: 97, nonce: fundNonce, gasPrice, gasLimit: 21000,
    to: out.burnerAddress, value: FUND_WEI,
  }, fundingKey);
  out.fundingTxHash = await rpc(fetch, TESTNET_RPC, 'eth_sendRawTransaction', [fundTx.rawTx]);
  out.fundingTransport = 'direct (funding step only — not part of the mixnet claim)';
  const fundReceipt = await waitReceipt(fetch, TESTNET_RPC, out.fundingTxHash);
  out.fundingBlock = parseInt(fundReceipt.blockNumber, 16);
  console.log('Funded in block', out.fundingBlock, out.fundingTxHash);

  // Mixnet tunnel + exit IP.
  const t0 = Date.now();
  await setupMixTunnel();
  out.tunnelSetupMs = Date.now() - t0;
  const m = await mixFetch(IP_ECHO);
  out.mixExitIp = (await m.json()).ip;
  out.ipProofHolds = out.directIp !== out.mixExitIp;
  console.log('Direct', out.directIp, 'exit', out.mixExitIp);

  // Burner signs locally; nonce and gas price are read through the mixnet.
  const nonce = parseInt(await rpc(mixFetch, TESTNET_RPC, 'eth_getTransactionCount', [out.burnerAddress, 'latest']), 16);
  const mixGasPrice = BigInt(await rpc(mixFetch, TESTNET_RPC, 'eth_gasPrice', []));
  const signed = signTestnetTx({
    chainId: 97, nonce, gasPrice: mixGasPrice, gasLimit: 21000,
    to: out.burnerAddress, value: 0n,
  }, burnerKey);
  out.txHash = signed.txHash;
  out.tx = {
    from: out.burnerAddress, to: out.burnerAddress, valueWei: '0',
    nonce, gasPriceWei: mixGasPrice.toString(), gasLimit: 21000, chainId: 97,
  };
  // THE claim: broadcast only through the mixnet. If mixFetch fails, this
  // script fails — it never retries over a direct connection.
  const broadcastHash = await rpc(mixFetch, TESTNET_RPC, 'eth_sendRawTransaction', [signed.rawTx]);
  if (broadcastHash.toLowerCase() !== signed.txHash.toLowerCase()) {
    throw new Error('Broadcast hash mismatch: ' + broadcastHash + ' vs ' + signed.txHash);
  }
  out.broadcastTransport = 'Nym mixnet (mixFetch) only — endpoint saw the mixnet exit IP above, not the direct IP';
  out.bscscanUrl = 'https://testnet.bscscan.com/tx/' + signed.txHash;
  console.log('Broadcast via mixnet:', signed.txHash);

  const receipt = await waitReceipt(mixFetch, TESTNET_RPC, signed.txHash);
  out.receipt = {
    status: receipt.status, blockNumber: parseInt(receipt.blockNumber, 16),
    gasUsed: parseInt(receipt.gasUsed, 16), from: receipt.from, to: receipt.to,
  };
  // Independent verification on two RPCs (read-only direct reads).
  for (const [name, url] of [['rpc1', TESTNET_RPC], ['rpc2', TESTNET_RPC_2]]) {
    const r = await rpc(fetch, url, 'eth_getTransactionReceipt', [signed.txHash]);
    out['verify_' + name] = r && r.status === '0x1' &&
      parseInt(r.blockNumber, 16) === out.receipt.blockNumber;
  }
  out.routingReport = [
    { destination: IP_ECHO, transport: 'direct', purpose: 'direct-IP comparison (intentional, labelled)' },
    { destination: TESTNET_RPC, transport: 'direct', purpose: 'funding transfer to burner (labelled, not part of mixnet claim)' },
    { destination: IP_ECHO, transport: 'mixnet', purpose: 'mixnet exit-IP measurement' },
    { destination: TESTNET_RPC, transport: 'mixnet', purpose: 'burner nonce/gasPrice reads, eth_sendRawTransaction broadcast, receipt polling (chain 97)' },
    { destination: 'Nym mixnet infrastructure (gateways/mix nodes chosen by @nymproject/mix-fetch SDK)', transport: 'mixnet tunnel setup', purpose: 'tunnel establishment' },
  ];
  out.mainnetTouched = false;
  console.log('Receipt block', out.receipt.blockNumber, 'status', out.receipt.status,
    'verify', out.verify_rpc1, out.verify_rpc2);
} catch (e) {
  out.error = String(e && e.stack || e);
  console.error(out.error);
  process.exitCode = 1;
}
out.finishedAt = new Date().toISOString();
fs.writeFileSync(new URL('../proof-tx.json', import.meta.url), JSON.stringify(out, null, 2) + '\n');
console.log(JSON.stringify(out, null, 2));
await disconnectMixTunnel().catch(() => {});
