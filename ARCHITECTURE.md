# MixRPC architecture

MixRPC routes **read-only BNB Smart Chain RPC — testnet (chain 97) and
mainnet (chain 56)** — through the [Nym mixnet](https://nym.com) so the RPC
provider sees a mixnet exit IP instead of the user's IP. It is a static
browser app: no backend, testnet-only wallet/burner signing, and **fail-closed**:
tunnel failure refuses the query instead of falling back to a direct
connection.

## Layers

```
┌────────────────────────────────────────────────────────────────┐
│ Browser tab (index.html)                                       │
│                                                                │
│  UI panels ── IP proof · connection status · latency chart     │
│               RPC console + presets · history · Privacy Coach  │
│                                                                │
│  app/main.js                                                   │
│   ├─ measurement   direct IP / exit IP / latencies (timed)     │
│   ├─ rpcCall()     whitelist → JSON-RPC 2.0 → classify errors  │
│   ├─ history       session-only, in-memory, max 50, clearable  │
│   └─ proof export  self-contained JSON download                │
│                                                                │
│  transports                                                    │
│   ├─ fetch()       direct (IP echo + direct latency baseline)  │
│   └─ mixFetch()    Nym tunnel (@nymproject/mix-fetch 3.1.2)   │
└──────────────┬──────────────────────────┬──────────────────────┘
               │                          │
        IP echo service          Nym mixnet → exit gateway
        (comparison only)                  │
                                  BSC testnet (97) + mainnet (56) RPC
                                  public endpoints, read-only, mixnet-only
```

## Design decisions

1. **Whitelist is the security boundary.** Seven read methods
   (`eth_blockNumber`, `eth_chainId`, `eth_gasPrice`, `eth_getBalance`,
   `eth_getTransactionCount`, `eth_getCode`, `eth_getBlockByNumber`) are the
   entire callable surface. There is no code path that can sign or send a
   transaction, so the worst case of any bug is a failed read.
2. **Measure, never claim.** The IP verdict, latency ratio, tunnel setup
   time, and Privacy Coach score are computed only from values measured in
   the current session. If the exit IP ever equals the direct IP, the UI
   warns instead of claiming privacy.
3. **Latency honesty.** The same `eth_blockNumber` call is timed directly
   and through the mixnet in the same run; tunnel setup is reported
   separately so it cannot be hidden inside (or blamed on) query latency.
4. **Error taxonomy.** Every failure is classified — `validation`,
   `timeout`, `http`, `rpc`, `network`, `offline`, `unknown` — shown with
   its exact message and a recovery hint. Non-JSON bodies and responses
   without a `result` field are failures, never successes. Timeouts mean
   "we stopped waiting and say so": `mixFetch` exposes no reliable abort
   signal, so a timed-out request may still complete in the background.
5. **History without persistence.** Query history lives only in tab memory
   (max 50 entries), is never uploaded or written to storage, and leaves
   the device only inside a proof JSON the user explicitly exports.
6. **Fail-closed, no fallback anywhere.** Presets and the mainnet/testnet
   panel run through the mixnet only. Tunnel-setup failure or a mixnet query
   without a live tunnel is refused with a clear message; direct mainnet
   calls are rejected in code as defence in depth, and the inline panel stub
   refuses queries until the bundle loads. A failure is never silently
   retried over the direct connection, which would leak the user's IP.
   Every destination contacted — and every refusal — is listed in the live
   routing report (direct vs mixnet, with purpose).
7. **Split-bundle delivery, loaded on demand.** The esbuild bundle inlines
   the Nym WASM (~18.5 MB raw, ~6.58 MB gzip on the wire measured
   20 Dec 2026), too large for a single GitHub connector push (HTTP 413).
   `scripts/split-bundle.mjs` splits it into ~1.6M-char text parts;
   `loader.js` fetches the parts only on user intent (click or console
   scrolled into view), verifies total size against `bundle/parts.json`,
   and only then executes the reassembled bundle. Initial load is the
   static page + loader (~13.5 KB gzip); the recorded proof, coverage table,
   fail-closed results and downloads are static HTML/files needing no
   bundle and no tunnel. gzip+base64 re-encoding was measured larger on
   the wire and rejected.
8. **Evidence structured by track criteria.** The page and
   `proof-report.json`/`.md` follow the Nym track judging focus: mixnet
   coverage (flow table: mixnet / direct / not supported), routing
   evidence (recorded testnet + mainnet proofs, `proof.svg` snapshot),
   fail-closed bypass tests, plain not-hidden list, reproduce/download.

## Data flow of a proof run

1. Direct IP via plain `fetch` to the IP echo service.
2. Direct `eth_blockNumber` latency baseline via plain `fetch`.
3. Nym tunnel setup (`setupMixTunnel`), timed.
4. Exit IP via `mixFetch` to the same echo service; verdict = IPs differ.
5. `eth_blockNumber` + `eth_getBalance` via `mixFetch`; mixnet latency and
   direct-vs-mixnet ratio computed.
6. Optional extra whitelisted method; result JSON rendered, history updated,
   proof exportable.

## What MixRPC does not do

- Does not hide on-chain addresses, amounts, query content, or timing from
  the RPC endpoint — only the client IP.
- Does not address browser fingerprinting; the direct-IP comparison call
  intentionally reveals the IP to the echo service for verification.
- Does not connect a wallet, sign, transact, or spend funds. Mainnet contact
  is RPC/DNS/websocket through the mixnet only, fail-closed; the only write path is a locally signed BSC testnet (97) transaction broadcast via mixnet, mainnet signing refused in app/txcore.js and direct mainnet connections blocked by CSP connect-src.
- Address reuse remains linkable by query content even with the IP hidden;
  the Privacy Coach says so in the UI.

## v5 additions (20 Dec 2026)

- **Egress self-test recorded in Chromium** (`proof-egress.json`): direct
  mainnet fetch blocked by CSP before network contact, 0 requests, console
  CSP violation, refusal in routing report.
- **Attestation registry** (`contracts/MixRPCRegistry.sol`,
  `proof-registry.json`): deploy + attest broadcast via mixnet on BSC
  testnet; ecrecover-checked signature; anchors proof hash in time, does
  not prove proof contents.
- **Tunnel retry** (`app/retry.js`): bounded backoff (3 attempts, 2 s/5 s),
  live UI status, fail-closed; retry helper has no direct code path.
- **Bundle cache** (`loader.js`): Cache Storage keyed by bundle SHA-256,
  integrity verified before execution; repeat load measured at 0 bundle
  bytes downloaded. Bundle is 99.8% shared mix-tunnel WASM, so panel code
  splitting was measured (~0.1% saving) and rejected.
