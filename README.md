# MixRPC — BNB Chain RPC through the Nym mixnet

**Your wallet queries. Not your IP address.**

Every RPC call normally tells the provider your IP address, the wallet address
you asked about, and when you asked. MixRPC routes **read-only BNB Smart Chain
RPC — testnet (chain 97) and mainnet (chain 56)** — through the
[Nym mixnet](https://nym.com) using
[`@nymproject/mix-fetch`](https://www.npmjs.com/package/@nymproject/mix-fetch),
so the RPC provider sees a mixnet exit IP instead of yours. It is
**fail-closed**: if the mixnet tunnel cannot be established, queries are
refused with a clear message and are never retried over a direct connection.

Built for the **Nym track of the BNB Chain Privacy Hackathon** (judged on
mixnet coverage + routing evidence — the demo page and
[`proof-report.md`](proof-report.md) are structured exactly that way:
A coverage, B routing evidence, C fail-closed tests, D what is not hidden,
E reproduce/download).

![Recorded mainnet proof snapshot](proof.svg)

*Static proof snapshot (`proof.svg`, generated from `proof-mainnet.json`) —
readable with no JavaScript and no tunnel. Recorded values, not a live
measurement. Downloadable evidence: [`proof-report.json`](proof-report.json),
[`proof-report.md`](proof-report.md), [`proof-mainnet.json`](proof-mainnet.json),
[`proof.json`](proof.json), [`proof-tx.json`](proof-tx.json), [`proof-transports.json`](proof-transports.json),
[`proof-egress.json`](proof-egress.json),
[`proof-registry.json`](proof-registry.json)).*
Wallet connect and transaction broadcast exist on **BSC testnet only**:
injected wallets cannot sign without broadcasting over their own direct
RPC, so MixRPC generates a burner testnet key in tab memory, signs locally
(`app/txcore.js`, dependency-free keccak/secp256k1/RLP, refuses every chain
except 97), and broadcasts `eth_sendRawTransaction` through the mixnet.
Mainnet stays read-only, and the page CSP blocks direct connections to the
mainnet RPC host. DNS resolution (`@nymproject/mix-dns`) and a live
`newHeads` websocket (`@nymproject/mix-websocket`) run through the same
tunnel. The demo page carries static
recorded-proof snapshots (`proof.json`, testnet, 17 Dec 2026;
`proof-mainnet.json`, mainnet via mixnet + fail-closed demonstration,
20 Dec 2026) and a **BSC mainnet read-only query panel** (chain 56; testnet
chain 97 selectable) whose queries travel **through the mixnet only**:
whitelisted public reads, read-only, no wallet, no transaction, and no
direct fallback if the tunnel fails — the query is refused instead. There
is no direct-fetch code path to the mainnet endpoint in the app.

## What it does

1. **IP proof panel** — measures your public IP directly, then again through
   the mixnet, and shows both side by side with a plain verdict. If they ever
   match, the UI warns instead of claiming privacy.
2. **Mixnet connection status** — live tunnel state, one-off tunnel setup
   time, exit IP, and per-session call outcomes (ok / failed, last success).
3. **Measured latency comparison** — the same `eth_blockNumber` call timed
   directly and through the mixnet in the same run, charted with the real
   overhead ratio. Tunnel setup is counted separately, never hidden inside
   query latency.
4. **Read-only RPC console + presets** — seven whitelisted read methods
   (`eth_blockNumber`, `eth_chainId`, `eth_gasPrice`, `eth_getBalance`,
   `eth_getTransactionCount`, `eth_getCode`, `eth_getBlockByNumber`) through
   `mixFetch`, plus one-click BSC testnet presets (block height, chain ID,
   gas price, balance, nonce, contract code, latest block). Presets run
   through the mixnet only and never fall back to a direct call silently.
   Address validation, per-step timeouts (15s direct IP / 20s direct RPC /
   180s tunnel setup / 120s mixnet calls), and a classified error taxonomy
   (validation / timeout / HTTP / JSON-RPC / network / offline) with the
   exact message and a recovery hint. Non-JSON or result-less responses are
   failures, never successes.
5. **Session query history** — every call (direct and mixnet, success and
   failure) with measured latency, in a table. History is session-only
   in-memory (max 50, clearable), never uploaded or persisted.
6. **Proof export** — one click downloads a self-contained proof JSON **or
   Markdown** report: direct/exit IPs, IP-proof verdict, tunnel setup time,
   bundle load time, latency comparison, call counts, last run, routing
   report, and full session history. JSON also copyable. Static recorded
   reports (`proof-report.json` / `proof-report.md`) download with no
   JavaScript at all.
7. **Routing report** — every destination the page/session contacts, each
   labelled direct or mixnet with its purpose, updated live; fail-closed
   refusals are recorded too. Static page load and the labelled direct-IP /
   direct-latency comparisons are direct and shown as such; mainnet RPC only
   ever appears as mixnet. Exact Nym gateway hosts are chosen by the SDK at
   runtime and are not exposed to page code, reported as one SDK-managed
   entry rather than invented hostnames.
8. **Flow coverage table** — every flow labelled mixnet / direct /
   not supported, statically on the page and in the proof report. Wallet,
   signing, transactions, `eth_call`, subscriptions and direct fallback are
   explicitly not supported.
9. **Privacy Coach** — scores what the session still reveals (query content,
   timing, address reuse, browser fingerprint) and only raises the score on
   measured evidence.

Full design rationale: [ARCHITECTURE.md](ARCHITECTURE.md).

## Architecture

```
Browser (index.html + loader.js)
  └─ reassembles bundle/part-*.txt → app bundle (app/main.js, esbuild IIFE)
       ├─ fetch()     → IP echo + testnet latency baseline (direct, labelled)
       └─ mixFetch()  → Nym mixnet tunnel → exit gateway
                          ├─ IP echo       (exit IP)
                          ├─ BSC testnet RPC (chain 97, read-only)
                          └─ BSC mainnet RPC (chain 56, read-only, mixnet-only)
```

- `app/main.js` — all app logic: tunnel lifecycle (bounded retry with
  backoff, fail-closed), timeout wrapper, read-only method whitelist,
  wallet/tx/DNS/websocket panels, Privacy Coach, loading/error states.
- `app/retry.js` — bounded tunnel-setup retry (3 attempts, 2 s/5 s backoff).
  Only ever re-invokes tunnel setup; no direct fallback exists in it.
- `app/txcore.js` — dependency-free keccak/secp256k1/RLP testnet signing;
  refuses every chain except 97, including contract creation.
- `contracts/MixRPCRegistry.sol` — attestation registry (see below).
- `loader.js` — loads the bundle parts **on demand** (click Run / network
  panel / export, or scroll the console into view), caches them in Cache
  Storage keyed by bundle SHA-256, verifies size + SHA-256 against
  `bundle/parts.json`, then runs the reassembled bundle. The
  single-file bundle inlines the Nym WASM and is too large for one GitHub
  push through the connector (HTTP 413), hence the split.
- `scripts/make-proof-assets.mjs` — regenerates `proof.svg`,
  `proof-report.json` and `proof-report.md` from the recorded proofs.
- `scripts/proof.mjs` — headless Node testnet proof (same calls, no browser).
- `scripts/proof-tx.mjs` — burner testnet tx broadcast via mixnet → `proof-tx.json`.
- `scripts/proof-transports.mjs` — DNS + websocket via mixnet → `proof-transports.json`.
- `scripts/proof-registry.mjs` — deploy + attest MixRPCRegistry via mixnet
  broadcast → `proof-registry.json` (bytecode compiled from
  `contracts/MixRPCRegistry.sol`, solc 0.8.26, optimizer 200).
- `scripts/proof-mainnet.mjs` — headless Node mainnet-via-mixnet proof +
  fail-closed demonstration → `proof-mainnet.json`.
- `scripts/split-bundle.mjs` — splits `bundle.js` into ~1.6M-char parts.
- `proof.json` — recorded output of a real proof run (see below).

## Run it

Static demo (after the repo is pushed and GitHub Pages enabled):
`https://cindyoswald17.github.io/mixrpc/`

Locally:

```bash
npm install
npm run proof        # headless testnet proof → writes proof.json
npm run proof:mainnet  # headless mainnet-via-mixnet + fail-closed proof
npm run proof:tx       # burner testnet tx broadcast via mixnet
npm run proof:transports # DNS + websocket via mixnet
npm run proof:registry # deploy + attest registry via mixnet broadcast
npm run proof:assets   # regenerate proof.svg + proof-report.json/.md
npm test               # offline checks (whitelist, fail-closed guards, assets)
npm run build        # esbuild bundle + split into bundle/part-*.txt
python3 -m http.server 8000   # then open http://localhost:8000
```

First run builds the Nym tunnel and can take a minute or more. That delay is
the mixnet, not a hang; the UI says so and times out loudly if it exceeds
180 seconds.

## Proof

Recorded run in [`proof.json`](proof.json) (2026-12-17, `@nymproject/mix-fetch` 3.1.2):

| Check | Result |
|---|---|
| Direct IP | `104.29.194.34` |
| Mixnet exit IP | `156.244.31.202` (different — provider sees this one) |
| BSC testnet RPC via mixnet | HTTP 200, block `149003391` (`0x8e19c7f`) |
| `eth_getBalance` via mixnet | `0x162e4f5ba57aa00` wei |

Reproduce with `npm run proof`; IPs and block height will differ on your run.
That is expected — the claim is *different IP + successful RPC through the
tunnel*, not those specific values.

Recorded mainnet run in [`proof-mainnet.json`](proof-mainnet.json)
(2026-12-20, `@nymproject/mix-fetch` 3.1.2):

| Check | Result |
|---|---|
| Direct IP | `104.29.192.132` |
| Mixnet exit IP | `128.127.180.85` (different — mainnet provider saw this one) |
| BSC mainnet RPC via mixnet | chain `56` (`0x38`), block `140352837` (`0x85d9d45`), gas `0.05` gwei |
| Fail-closed demo | refused before tunnel setup AND with simulated tunnel failure; 0 direct fetches during each refusal; mainnet RPC never contacted directly |

Reproduce with `npm run proof:mainnet`.

### Bundle load — measured and trimmed (20 Dec 2026)

| | Before | After |
|---|---|---|
| Initial page load | index + loader + full bundle eagerly | index + loader only (~13.5 KB gzip); static proof readable immediately |
| Bundle | 18,486,119 raw chars, 12 parts, 6,503,997 gzip bytes | 18,487,889 raw, 6,504,558 gzip (retry module added); loaded on demand |
| Repeat load | Full bundle re-downloaded (Pages cache is 600 s) | Cache Storage keyed by bundle SHA-256: measured in Chromium, repeat load downloaded **0 bundle bytes** (12 part responses → 0), bundle load 3.96 s → 1.89 s locally |

Composition (esbuild metafile): `@nymproject/mix-tunnel` (base64-inlined
WASM worker) is 18,457,180 bytes — 99.8% of the bundle. All app code plus
mix-fetch/mix-dns/mix-websocket wrappers are under 65 KB combined, so
splitting panels into lazy chunks could save at most ~0.1% of wire size
while risking a second tunnel copy; measured and rejected. gzip+base64
re-encoding was also measured (~8.66 MB wire) and rejected. On-demand load
plus verified local caching, not pretending the WASM is small, is the
honest win.

### Egress firewall — recorded in a real browser (20 Dec 2026)

[`proof-egress.json`](proof-egress.json): the self-test button was clicked
in Chromium (Playwright headless); the direct fetch to the mainnet RPC host
was **blocked by CSP before any network contact** — 0 requests to the
mainnet host, CSP violation in the browser console, refusal recorded in
the routing report. Served from a local static server with files
byte-identical to the live site (SHA-256 in the proof file), because the
build environment proxy refuses Chromium connections to github.io; CSP
behaviour depends only on the document.

### Attestation registry (20 Dec 2026)

[`proof-registry.json`](proof-registry.json): MixRPCRegistry deployed at
[`0x35e66783b331a35c60073543c2b7e11588dad543`](https://testnet.bscscan.com/address/0x35e66783b331a35c60073543c2b7e11588dad543)
(block 149,528,357) and one attestation recorded
([tx](https://testnet.bscscan.com/tx/0x2f5a447aaee789e491d961898b61c115e2657e2d80c2a6c0fab30291c38dc39d),
block 149,528,362), both broadcast through the mixnet; entry verified
identical on two RPCs. It anchors the proof bundle hash
`0x0566fbaf…a8c21d`, the broadcast tx hash and the mixnet exit IP in time.
It does **not** prove the proof contents are true — anyone can attest any
hash; re-running the proof is the verification.

## Honest limitations

- **Network metadata only.** MixRPC hides your IP from the RPC provider. It
  does not hide on-chain addresses or amounts, and the RPC endpoint still
  sees the query content (which address) and its timing.
- **Address reuse still links you.** Querying the same address repeatedly is
  linkable by content even with the IP hidden.
- **No browser-fingerprint protection**, and the direct-IP comparison call
  intentionally reveals your IP to the IP echo service so you can verify the
  difference yourself.
- **Mainnet read-only, testnet write via mixnet, fail-closed.** BSC testnet (chain 97) and BSC
  mainnet (chain 56) public reads only, both through the mixnet. If the
  tunnel fails, queries are refused — never silently retried direct.
  Whitelisted read methods on both networks; wallet connect and locally
  signed transaction broadcast on testnet only, through the mixnet.
  Mainnet signing is refused in code. No real funds anywhere. Direct contacts that do exist (static page load,
  direct-IP comparison, testnet direct latency baseline) are labelled in the
  routing report.
- **Fail-closed tests prove this app's code paths refuse** — they cannot
  prove a modified copy of the page would. Recorded proof values are a
  snapshot from the run date, not a live measurement for later visitors.
- **Tunnel setup can fail and retry.** Gateway setup occasionally fails
  (observed in recorded runs); MixRPC retries tunnel setup up to 3 times
  with backoff and shows the attempt live. Exhausted retries refuse the
  query — there is never a direct fallback.
- **Latency is real.** Mixnet routing is slower than direct RPC, especially
  tunnel setup on first run. Timeouts are explicit in the UI.
- **Timeouts stop waiting, not the request.** `mixFetch` exposes no reliable
  abort signal, so a timed-out call may still complete in the background; the
  UI reports the timeout honestly either way.

## License

MIT
