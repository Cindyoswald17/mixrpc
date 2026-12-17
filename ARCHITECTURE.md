# MixRPC architecture

MixRPC routes **read-only BNB Smart Chain testnet RPC** through the
[Nym mixnet](https://nym.com) so the RPC provider sees a mixnet exit IP
instead of the user's IP. It is a static browser app: no backend, no wallet,
no signing, no mainnet, no funds.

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
                                  BSC testnet RPC (chain 97)
                                  public endpoint, read-only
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
6. **Presets never fall back.** One-click presets run through the mixnet
   only. A preset failure is reported as a failure; it is never silently
   retried over the direct connection, which would leak the user's IP.
7. **Split-bundle delivery.** The esbuild bundle inlines the Nym WASM
   (~18 MB), too large for a single GitHub connector push (HTTP 413).
   `scripts/split-bundle.mjs` splits it into ~1.6M-char text parts;
   `loader.js` fetches the parts, verifies total size against
   `bundle/parts.json`, and only then executes the reassembled bundle.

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
- Does not connect a wallet, sign, transact, touch mainnet, or spend funds.
- Address reuse remains linkable by query content even with the IP hidden;
  the Privacy Coach says so in the UI.
