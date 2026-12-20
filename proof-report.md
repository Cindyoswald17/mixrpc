# MixRPC — evidence report (Nym track)

> Generated from recorded proof runs (proof.json, proof-mainnet.json). Values were measured live when those scripts ran; they are not a live measurement for later readers. Reproduce with npm run proof / npm run proof:mainnet / npm test.

- Generated: 2026-12-20T00:44:11.496Z
- Track: Nym track, BNB Chain Privacy Hackathon — judged on mixnet coverage + routing evidence
- Scope: Read-only BSC testnet (chain 97) and BSC mainnet (chain 56) RPC through the Nym mixnet (@nymproject/mix-fetch), fail-closed. No wallet, no signing, no transaction, no funds.
- Whitelist (exactly 7, both networks): eth_blockNumber, eth_chainId, eth_gasPrice, eth_getBalance, eth_getTransactionCount, eth_getCode, eth_getBlockByNumber

## A · Mixnet coverage

| Flow | Transport | Notes |
|---|---|---|
| BSC mainnet read-only RPC (chain 56), 7 whitelisted methods | mixnet | Mixnet-only by construction; no direct-fetch code path to the mainnet endpoint. Tunnel failure = refusal. |
| BSC testnet read-only RPC (chain 97), 7 whitelisted methods + presets | mixnet | Same whitelist, same fail-closed guard. |
| Mixnet exit-IP measurement (IP echo via mixFetch) | mixnet | Proves what the RPC provider sees. |
| Nym tunnel setup (gateways / mix nodes) | mixnet | Hosts chosen by the mix-fetch SDK at runtime; not exposed to page code. |
| Static page + bundle + recorded proof files (GitHub Pages) | direct | Same origin, before any tunnel exists. Bundle loads on demand. |
| Direct-IP comparison (IP echo, plain fetch) | direct | Intentional, labelled. Reveals your IP to the echo service only. |
| Direct testnet latency baseline (eth_blockNumber, plain fetch) | direct | Intentional, labelled, testnet only. No direct mainnet baseline exists. |
| Wallet connection, signing, sending transactions, write methods | not supported | No code path exists. |
| eth_call / eth_estimateGas / subscriptions / arbitrary RPC | not supported | Outside the whitelist; refused before sending. |
| Fallback to direct RPC when the tunnel fails | not supported | Fail-closed by design. |

## B · Routing evidence (recorded)

### BSC mainnet via mixnet (2026-12-20T00:26:10.763Z)

| Check | Result |
|---|---|
| Direct IP | 104.29.192.132 |
| Mixnet exit IP | 128.127.180.85 (different — provider saw this one) |
| Mainnet chain / block / gas | chain 56 (0x38), block 140352837, gas 0.05 gwei |
| Tunnel setup | 23503 ms |
| Mainnet queries total | 10864 ms via mixnet only |
| Mainnet RPC contacted directly | false |

### BSC testnet via mixnet (2026-12-17T12:35:04.572Z)

| Check | Result |
|---|---|
| Direct IP | 104.29.194.34 |
| Mixnet exit IP | 156.244.31.202 (different) |
| Testnet block via mixnet | 149003391 (HTTP 200) |

## C · Fail-closed bypass tests

| Test | Expected | Result |
|---|---|---|
| Mainnet query before tunnel setup | Refused, endpoint not contacted | {"refused":true,"message":"FAIL-CLOSED: mixnet tunnel unavailable — query refused. No direct fallback was attempted; the RPC endpoint was not contacted.","directFetchesDuringRefusal":0} |
| Mainnet query with simulated tunnel failure after a working tunnel | Refused, no silent direct retry | {"refused":true,"message":"FAIL-CLOSED: mixnet tunnel unavailable — query refused. No direct fallback was attempted; the RPC endpoint was not contacted.","directFetchesDuringRefusal":0} |
| Direct mainnet call attempted in code | Rejected before sending | {"guard":"rpcCall rejects transport=direct + network=mainnet; covered by npm test","mainnetRpcContactedDirectly":false} |
| Panel query before bundle loads / bundle load failure | Refused by inline stub | {"guard":"index.html inline handler refuses FAIL-CLOSED; covered by npm test"} |
| Non-whitelisted method | Refused before sending | {"guard":"Whitelist check is first in every query path; covered by npm test"} |

## Bundle load — measured and trimmed

- Bundle: 18,471,707 raw chars in 12 parts; measured wire size 6,578,930 gzip bytes, 6.31 s wall in parallel (build VM against https://cindyoswald17.github.io/mixrpc/ (curl, Accept-Encoding: gzip, 12 parts in parallel)).
- Before: Bundle downloaded eagerly on every page view: ~6.58 MB gzip before the app was usable.
- After: Bundle loads on demand only (click Run / network panel / export, or scroll the console into view). Initial load is index.html + loader.js only; the recorded proof is static HTML and needs no bundle. Initial load ≈ 13,512 gzip bytes.
- Rejected: gzip+base64 re-encoding of the bundle was measured at ~8.66 MB on the wire vs ~6.50 MB for plain gzip of the parts — it would increase transfer, so it was not adopted. The bundle is dominated by the inlined Nym WASM and cannot shrink much without dropping the mixnet.

## D · What is NOT hidden

- Query content: the RPC endpoint sees which address and method you asked about. Only your IP is hidden.
- Timing: the endpoint sees when queries arrive.
- Address reuse: repeated queries for one address are linkable by content.
- Browser fingerprinting is not addressed; the labelled direct-IP check reveals your IP to the IP echo service by design.
- On-chain addresses, amounts and transactions are public as always.

## E · Reproduce

- `npm run proof`
- `npm run proof:mainnet`
- `npm test`
- `npm run proof:assets`
