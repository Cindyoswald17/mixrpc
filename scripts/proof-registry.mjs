// Recorded proof: MixRPCRegistry attestation on BSC TESTNET (chain 97).
//
// Deploys contracts/MixRPCRegistry.sol from a single-purpose burner key and
// records one attestation: keccak256 hash of the recorded proof files, the
// hash of the earlier testnet tx broadcast through the mixnet
// (proof-tx.json), and the mixnet exit IPv4 from that run. The attestation
// digest is signed locally with the burner key; the contract ecrecovers it
// and requires signer == msg.sender.
//
// Transports, labelled honestly:
//   - Funding the burner: direct RPC (not part of the mixnet claim).
//   - Contract deploy + attest broadcast: eth_sendRawTransaction via
//     mixFetch ONLY, fail-closed with bounded tunnel retry. If the tunnel
//     cannot be established, this script fails; it never falls back direct.
//   - Verification reads: direct, on two independent testnet RPCs.
// Mainnet is never touched: txcore refuses to sign any chain except 97.
//
// What the registry proves: this proof bundle hash + broadcast tx hash +
// exit IP were committed on testnet by this attester at this timestamp and
// cannot be quietly rewritten. What it does NOT prove: that the proof
// contents are true — anyone can attest any hash. Re-running the proof is
// the verification; the registry anchors it in time.
//
// Bytecode below was compiled from contracts/MixRPCRegistry.sol with
// solc 0.8.26, optimizer 200 runs. Recompile to verify it matches.
import { setupMixTunnel, mixFetch, disconnectMixTunnel } from '@nymproject/mix-fetch';
import fs from 'node:fs';
import {
  generateBurnerKey, addressFromPrivateKey, signTestnetTx, signDigest,
  keccak256, hexToBytes, bytesToHex,
} from '../app/txcore.js';
import { withRetry, TUNNEL_RETRY } from '../app/retry.js';

const TESTNET_RPC = 'https://bsc-testnet-rpc.publicnode.com';
const TESTNET_RPC_2 = 'https://data-seed-prebsc-1-s1.bnbchain.org:8545';
const IP_ECHO = 'https://api.ipify.org?format=json';
const FUND_WEI = 10000000000000000n; // 0.01 tBNB: deploy + attest gas
const BYTECODE = '0x6080604052348015600e575f80fd5b506104e18061001c5f395ff3fe608060405234801561000f575f80fd5b506004361061003f575f3560e01c806301daf26b1461004357806306661abd1461009d5780636a6b09d0146100ae575b5f80fd5b61005661005136600461042f565b6100c1565b604080516001600160a01b03909616865260208601949094529284019190915263ffffffff16606083015267ffffffffffffffff16608082015260a0015b60405180910390f35b5f545b604051908152602001610094565b6100a06100bc366004610446565b61011c565b5f81815481106100cf575f80fd5b5f91825260209091206004909102018054600182015460028301546003909301546001600160a01b039092169350919063ffffffff811690640100000000900467ffffffffffffffff1685565b5f808787873360405160200161016a9493929190938452602084019290925260e01b6001600160e01b031916604083015260601b6bffffffffffffffffffffffff1916604482015260580190565b6040516020818303038152906040528051906020012090505f816040516020016101c091907f19457468657265756d205369676e6564204d6573736167653a0a3332000000008152601c810191909152603c0190565b60408051601f1981840301815282825280516020918201205f845290830180835281905260ff89169183019190915260608201879052608082018690529150339060019060a0016020604051602081039080840390855afa158015610227573d5f803e3d5ffd5b505050602060405103516001600160a01b03161461028b5760405162461bcd60e51b815260206004820152601960248201527f626164206174746573746174696f6e207369676e617475726500000000000000604482015260640160405180910390fd5b5f80546040805160a08101825233808252602082018e81528284018e815263ffffffff808f166060860190815267ffffffffffffffff428181166080890190815260018b018c559a8052965160048a027f290decd9548b62a8d60345a988386fc84ba6bc95484008f6362f93160ef3e563810180546001600160a01b03939093166001600160a01b03199093169290921790915594517f290decd9548b62a8d60345a988386fc84ba6bc95484008f6362f93160ef3e56486015592517f290decd9548b62a8d60345a988386fc84ba6bc95484008f6362f93160ef3e565850155517f290decd9548b62a8d60345a988386fc84ba6bc95484008f6362f93160ef3e56690930180549851909216640100000000026bffffffffffffffffffffffff1990981692169190911795909517909455905191955085917f729b9f29189cffad1ccaa13c0189f87ea9d7a32a4aa488d68fb7419d7ae33cda9161041b918e918e918e9190938452602084019290925263ffffffff16604083015267ffffffffffffffff16606082015260800190565b60405180910390a350509695505050505050565b5f6020828403121561043f575f80fd5b5035919050565b5f805f805f8060c0878903121561045b575f80fd5b8635955060208701359450604087013563ffffffff8116811461047c575f80fd5b9350606087013560ff81168114610491575f80fd5b9598949750929560808101359460a090910135935091505056fea26469706673582212201b17e3ea8a1f2d0a3a0b3b8fad046c1f5cd2052380616c8e721b5352b9cb043264736f6c634300081a0033';

const selector = (sig) => bytesToHex(keccak256(new TextEncoder().encode(sig))).slice(0, 10);
const word = (hex) => hex.replace(/^0x/, '').padStart(64, '0');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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
const ipv4ToUint32 = (ip) => ip.split('.').reduce((n, o) => ((n << 8) + Number(o)) >>> 0, 0);
const uint32ToIpv4 = (n) => [24, 16, 8, 0].map((s) => (n >>> s) & 255).join('.');

const root = new URL('../', import.meta.url);
const proofFiles = ['proof-tx.json', 'proof-mainnet.json', 'proof-transports.json', 'proof-egress.json'];
const proofBytes = Buffer.concat(proofFiles.map((f) => fs.readFileSync(new URL(f, root))));
const proofHash = bytesToHex(keccak256(new Uint8Array(proofBytes)));
const proofTx = JSON.parse(fs.readFileSync(new URL('proof-tx.json', root), 'utf8'));
const broadcastTxHash = proofTx.txHash;
const exitIpv4 = ipv4ToUint32(proofTx.mixExitIp);

const out = {
  kind: 'recorded-static-proof',
  note: 'Measured live when this script ran, then recorded. The burner key was generated in memory for this run only and discarded; it is not in this file.',
  startedAt: new Date().toISOString(),
  testnetRpc: TESTNET_RPC, testnetChainId: 97,
  contractSource: 'contracts/MixRPCRegistry.sol (solc 0.8.26, optimizer 200 runs)',
  proofFilesHashed: proofFiles,
  proofHash,
  broadcastTxHash,
  exitIp: proofTx.mixExitIp,
  exitIpv4,
  proves: 'This proof bundle hash, broadcast tx hash and mixnet exit IP were committed on BSC testnet by this attester at the recorded timestamp and cannot be quietly rewritten afterwards.',
  doesNotProve: 'That the proof contents are true. Anyone can attest any hash; verification is re-running the proof. The registry anchors it in time.',
};

try {
  const d = await fetch(IP_ECHO);
  out.directIp = (await d.json()).ip;

  const burnerKey = generateBurnerKey();
  out.attesterAddress = addressFromPrivateKey(burnerKey);
  console.log('Attester burner:', out.attesterAddress);

  // Funding step (direct, labelled).
  const fundingKey = loadFundingKey();
  out.fundingAddress = addressFromPrivateKey(fundingKey);
  const fundNonce = parseInt(await rpc(fetch, TESTNET_RPC, 'eth_getTransactionCount', [out.fundingAddress, 'latest']), 16);
  const gasPrice = BigInt(await rpc(fetch, TESTNET_RPC, 'eth_gasPrice', []));
  const fundTx = signTestnetTx({
    chainId: 97, nonce: fundNonce, gasPrice, gasLimit: 21000,
    to: out.attesterAddress, value: FUND_WEI,
  }, fundingKey);
  out.fundingTxHash = await rpc(fetch, TESTNET_RPC, 'eth_sendRawTransaction', [fundTx.rawTx]);
  out.fundingTransport = 'direct (funding step only — not part of the mixnet claim)';
  const fundReceipt = await waitReceipt(fetch, TESTNET_RPC, out.fundingTxHash);
  out.fundingBlock = parseInt(fundReceipt.blockNumber, 16);
  console.log('Funded in block', out.fundingBlock);

  // Tunnel with bounded retry, fail-closed.
  const t0 = Date.now();
  const { attemptsUsed } = await withRetry(() => setupMixTunnel(), {
    ...TUNNEL_RETRY,
    onRetry: ({ attempt, attempts, delayMs, error }) =>
      console.log(`Tunnel attempt ${attempt}/${attempts} failed (${error.message}); retrying in ${delayMs}ms, still fail-closed.`),
  });
  out.tunnelSetupMs = Date.now() - t0;
  out.tunnelAttempts = attemptsUsed;
  const m = await mixFetch(IP_ECHO);
  out.mixExitIpNow = (await m.json()).ip;
  out.ipProofHoldsNow = out.directIp !== out.mixExitIpNow;
  console.log('Direct', out.directIp, 'exit', out.mixExitIpNow, 'attempts', attemptsUsed);

  const mixGasPrice = BigInt(await rpc(mixFetch, TESTNET_RPC, 'eth_gasPrice', []));
  let nonce = parseInt(await rpc(mixFetch, TESTNET_RPC, 'eth_getTransactionCount', [out.attesterAddress, 'latest']), 16);

  // Deploy via mixnet broadcast only.
  const deploy = signTestnetTx({
    chainId: 97, nonce: nonce++, gasPrice: mixGasPrice, gasLimit: 600000,
    to: null, value: 0n, data: BYTECODE,
  }, burnerKey);
  out.deployTxHash = await rpc(mixFetch, TESTNET_RPC, 'eth_sendRawTransaction', [deploy.rawTx]);
  if (out.deployTxHash.toLowerCase() !== deploy.txHash.toLowerCase()) throw new Error('Deploy hash mismatch');
  out.deployTransport = 'Nym mixnet (mixFetch) only — endpoint saw the mixnet exit IP, not the direct IP';
  const deployReceipt = await waitReceipt(mixFetch, TESTNET_RPC, deploy.txHash);
  if (deployReceipt.status !== '0x1') throw new Error('Deploy reverted');
  out.contractAddress = deployReceipt.contractAddress;
  out.deployBlock = parseInt(deployReceipt.blockNumber, 16);
  out.deployGasUsed = parseInt(deployReceipt.gasUsed, 16);
  out.contractBscscanUrl = 'https://testnet.bscscan.com/address/' + out.contractAddress;
  out.deployBscscanUrl = 'https://testnet.bscscan.com/tx/' + deploy.txHash;
  console.log('Registry deployed via mixnet:', out.contractAddress, 'block', out.deployBlock);

  // Sign attestation digest locally: EIP-191 over
  // keccak256(proofHash || broadcastTxHash || exitIpv4(uint32) || attester)
  const packed = new Uint8Array([
    ...hexToBytes(proofHash), ...hexToBytes(broadcastTxHash),
    ...hexToBytes('0x' + exitIpv4.toString(16).padStart(8, '0')),
    ...hexToBytes(out.attesterAddress),
  ]);
  const inner = keccak256(packed);
  const digest = keccak256(new Uint8Array([
    ...new TextEncoder().encode('\x19Ethereum Signed Message:\n32'), ...inner,
  ]));
  const sig = signDigest(digest, burnerKey);
  out.attestationDigest = bytesToHex(digest);
  out.attestationSignature = sig;

  const attestData = selector('attest(bytes32,bytes32,uint32,uint8,bytes32,bytes32)')
    + word(proofHash) + word(broadcastTxHash)
    + word('0x' + exitIpv4.toString(16)) + word('0x' + sig.v.toString(16))
    + word(sig.r) + word(sig.s);
  const attest = signTestnetTx({
    chainId: 97, nonce: nonce++, gasPrice: mixGasPrice, gasLimit: 200000,
    to: out.contractAddress, value: 0n, data: attestData,
  }, burnerKey);
  out.attestTxHash = await rpc(mixFetch, TESTNET_RPC, 'eth_sendRawTransaction', [attest.rawTx]);
  if (out.attestTxHash.toLowerCase() !== attest.txHash.toLowerCase()) throw new Error('Attest hash mismatch');
  out.attestTransport = 'Nym mixnet (mixFetch) only — endpoint saw the mixnet exit IP, not the direct IP';
  const attestReceipt = await waitReceipt(mixFetch, TESTNET_RPC, attest.txHash);
  if (attestReceipt.status !== '0x1') throw new Error('Attest reverted (signature check failed?)');
  out.attestBlock = parseInt(attestReceipt.blockNumber, 16);
  out.attestGasUsed = parseInt(attestReceipt.gasUsed, 16);
  out.attestBscscanUrl = 'https://testnet.bscscan.com/tx/' + attest.txHash;
  console.log('Attested via mixnet:', attest.txHash, 'block', out.attestBlock);

  // Independent verification on two RPCs (direct reads).
  for (const [name, url] of [['rpc1', TESTNET_RPC], ['rpc2', TESTNET_RPC_2]]) {
    const code = await rpc(fetch, url, 'eth_getCode', [out.contractAddress, 'latest']);
    const countHex = await rpc(fetch, url, 'eth_call',
      [{ to: out.contractAddress, data: selector('count()') }, 'latest']);
    const entryHex = await rpc(fetch, url, 'eth_call',
      [{ to: out.contractAddress, data: selector('attestations(uint256)') + word('0x0') }, 'latest']);
    const words = entryHex.replace(/^0x/, '').match(/.{64}/g) || [];
    const entry = {
      attester: '0x' + (words[0] || '').slice(24),
      proofHash: '0x' + (words[1] || ''),
      broadcastTxHash: '0x' + (words[2] || ''),
      exitIp: uint32ToIpv4(parseInt(words[3] || '0', 16)),
      timestamp: parseInt(words[4] || '0', 16),
    };
    const receipt = await rpc(fetch, url, 'eth_getTransactionReceipt', [attest.txHash]);
    out['verify_' + name] = {
      codePresent: code !== '0x' && code.length > 100,
      count: parseInt(countHex, 16),
      entry,
      entryMatches: entry.attester.toLowerCase() === out.attesterAddress.toLowerCase() &&
        entry.proofHash === proofHash && entry.broadcastTxHash === broadcastTxHash &&
        entry.exitIp === proofTx.mixExitIp,
      attestReceiptOk: !!receipt && receipt.status === '0x1' &&
        parseInt(receipt.blockNumber, 16) === out.attestBlock,
    };
    console.log(name, JSON.stringify(out['verify_' + name]));
  }
  out.routingReport = [
    { destination: IP_ECHO, transport: 'direct', purpose: 'direct-IP comparison (intentional, labelled)' },
    { destination: TESTNET_RPC, transport: 'direct', purpose: 'funding transfer to burner (labelled, not part of mixnet claim)' },
    { destination: IP_ECHO, transport: 'mixnet', purpose: 'mixnet exit-IP measurement' },
    { destination: TESTNET_RPC, transport: 'mixnet', purpose: 'registry deploy + attest eth_sendRawTransaction broadcast, receipt polling (chain 97)' },
    { destination: TESTNET_RPC + ' + ' + TESTNET_RPC_2, transport: 'direct', purpose: 'independent verification reads (eth_getCode, count, attestations[0], receipt) on two RPCs' },
  ];
  out.mainnetTouched = false;
} catch (e) {
  out.error = String((e && e.stack) || e);
  console.error(out.error);
  process.exitCode = 1;
}
out.finishedAt = new Date().toISOString();
fs.writeFileSync(new URL('../proof-registry.json', import.meta.url), JSON.stringify(out, null, 2) + '\n');
console.log(JSON.stringify(out, null, 2));
// disconnect can hang in some environments; proof is already written.
await Promise.race([disconnectMixTunnel().catch(() => {}), sleep(5000)]);
process.exit(process.exitCode || 0);
