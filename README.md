# MixRPC — BNB Chain RPC through the Nym mixnet

**Your wallet queries. Not your IP address.**

Every RPC call normally tells the provider your IP address, the wallet address
you asked about, and when you asked. MixRPC routes **read-only BNB Smart Chain
testnet RPC** through the [Nym mixnet](https://nym.com) using
[`@nymproject/mix-fetch`](https://www.npmjs.com/package/@nymproject/mix-fetch),
so the RPC provider sees a mixnet exit IP instead of yours.

Built for the **Nym track of the BNB Chain Privacy Hackathon**.
No wallet connection, no signing, no funds — by design there is no
code path that can send a transaction. The demo page also carries a static
recorded-proof snapshot (from `proof.json`, 17 Dec 2026) and a **BSC mainnet
read-only public query panel** (chain 56; testnet chain 97 selectable):
whitelisted public reads only — read-only, no wallet, no transaction. That
panel queries the public RPC endpoint directly from the browser, not through
the mixnet, and is labelled as such on the page; the mixnet privacy path
remains BSC testnet.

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
6. **Proof export** — one click downloads a self-contained proof JSON:
   direct/exit IPs, IP-proof verdict, tunnel setup time, latency comparison,
   call counts, last run, and full session history. Also copyable.
7. **Privacy Coach** — scores what the session still reveals (query content,
   timing, address reuse, browser fingerprint) and only raises the score on
   measured evidence.

Full design rationale: [ARCHITECTURE.md](ARCHITECTURE.md).

## Architecture

```
Browser (index.html + loader.js)
  └─ reassembles bundle/part-*.txt → app bundle (app/main.js, esbuild IIFE)
       ├─ fetch()     → IP echo            (direct IP, for comparison)
       └─ mixFetch()  → Nym mixnet tunnel → exit gateway
                          ├─ IP echo       (exit IP)
                          └─ BSC testnet RPC (read-only JSON-RPC)
```

- `app/main.js` — all app logic: tunnel lifecycle, timeout wrapper, read-only
  method whitelist, Privacy Coach, loading/error/success states.
- `loader.js` — fetches the bundle parts, verifies total size against
  `bundle/parts.json`, then runs the reassembled bundle. The single-file
  bundle inlines the Nym WASM and is too large for one GitHub push through
  the connector (HTTP 413), hence the split.
- `scripts/proof.mjs` — headless Node proof (same calls, no browser).
- `scripts/split-bundle.mjs` — splits `bundle.js` into ~1.6M-char parts.
- `proof.json` — recorded output of a real proof run (see below).

## Run it

Static demo (after the repo is pushed and GitHub Pages enabled):
`https://cindyoswald17.github.io/mixrpc/`

Locally:

```bash
npm install
npm run proof        # headless proof → writes proof.json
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

## Honest limitations

- **Network metadata only.** MixRPC hides your IP from the RPC provider. It
  does not hide on-chain addresses or amounts, and the RPC endpoint still
  sees the query content (which address) and its timing.
- **Address reuse still links you.** Querying the same address repeatedly is
  linkable by content even with the IP hidden.
- **No browser-fingerprint protection**, and the direct-IP comparison call
  intentionally reveals your IP to the IP echo service so you can verify the
  difference yourself.
- **Read-only everywhere.** Mixnet path: BSC testnet (chain 97) via a public
  endpoint. Mainnet panel: BSC mainnet (chain 56) public reads only, direct
  public RPC (not mixnet), labelled on the page. Whitelisted read methods
  only. No wallet, no signing, no transaction, no spend on any network.
- **Latency is real.** Mixnet routing is slower than direct RPC, especially
  tunnel setup on first run. Timeouts are explicit in the UI.
- **Timeouts stop waiting, not the request.** `mixFetch` exposes no reliable
  abort signal, so a timed-out call may still complete in the background; the
  UI reports the timeout honestly either way.

## License

MIT
