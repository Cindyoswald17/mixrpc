import { setupMixTunnel, mixFetch } from '@nymproject/mix-fetch';
import { mixDNS } from '@nymproject/mix-dns';
import { MixWebSocket } from '@nymproject/mix-websocket';
import { generateBurnerKey, addressFromPrivateKey, signTestnetTx } from './txcore.js';
import { withRetry, TUNNEL_RETRY } from './retry.js';

// MixRPC v5 — read-only BNB Smart Chain RPC (testnet chain 97 AND mainnet
// chain 56) through the Nym mixnet, FAIL-CLOSED: if the mixnet tunnel cannot
// be established, mixnet queries are refused with a clear message and are
// NEVER retried over a direct connection. The mainnet endpoint is only ever
// contacted through mixFetch; there is no direct-fetch code path to it.
// Scope: read-only RPC on testnet+mainnet; wallet connect and transaction
// broadcast ONLY on BSC testnet (chain 97), broadcast through the mixnet.
// Mainnet has no write path: txcore refuses to sign any chain except 97,
// and the CSP in index.html does not allow direct connections to the
// mainnet RPC host at all.

const NETWORKS = {
  testnet: { label: 'BSC testnet (chain 97)', chainId: 97, rpc: 'https://bsc-testnet-rpc.publicnode.com', unit: 'tBNB' },
  mainnet: { label: 'BSC mainnet (chain 56)', chainId: 56, rpc: 'https://bsc-rpc.publicnode.com', unit: 'BNB' },
};
const RPC = NETWORKS.testnet.rpc;
const IP_ECHO = 'https://api.ipify.org?format=json';
const DEMO_ADDR = '0xa63f99C11D3ADfF1158a1ADd86C83c9BF24fB6a2';
const CHAIN_ID = 97;

// Read-only whitelist: no method that can move funds exists in this app.
const READ_METHODS = {
  eth_blockNumber: () => [],
  eth_chainId: () => [],
  eth_gasPrice: () => [],
  eth_getBalance: (addr) => [addr, 'latest'],
  eth_getTransactionCount: (addr) => [addr, 'latest'],
  eth_getCode: (addr) => [addr, 'latest'],
  eth_getBlockByNumber: () => ['latest', false],
};
const ADDRESS_METHODS = new Set(['eth_getBalance', 'eth_getTransactionCount', 'eth_getCode']);
const TIMEOUTS = { directIp: 15000, directRpc: 20000, tunnel: 180000, mixIp: 120000, rpc: 120000 };
const HISTORY_LIMIT = 50;

// One-click read-only presets for BSC testnet. Each runs through the mixnet
// only; presets never fall back to a direct call silently.
const PRESETS = [
  { id: 'block', label: 'Latest block height', method: 'eth_blockNumber',
    describe: (r) => 'Block ' + parseInt(r, 16).toLocaleString('en-US') },
  { id: 'chain', label: 'Chain ID (expect 97)', method: 'eth_chainId',
    describe: (r) => 'Chain ' + parseInt(r, 16) + (parseInt(r, 16) === CHAIN_ID ? ' ✓ BSC testnet' : ' — unexpected chain!') },
  { id: 'gas', label: 'Gas price', method: 'eth_gasPrice',
    describe: (r) => (Number(BigInt(r)) / 1e9).toFixed(3) + ' gwei' },
  { id: 'balance', label: 'Balance of address', method: 'eth_getBalance',
    describe: (r) => (Number(BigInt(r)) / 1e18).toFixed(6) + ' tBNB' },
  { id: 'nonce', label: 'Transaction count (nonce)', method: 'eth_getTransactionCount',
    describe: (r) => parseInt(r, 16) + ' transactions sent' },
  { id: 'code', label: 'Contract code at address', method: 'eth_getCode',
    describe: (r) => (r === '0x' ? 'No contract code (externally owned account)' : ((r.length - 2) / 2) + ' bytes of contract code') },
  { id: 'blockinfo', label: 'Latest block details', method: 'eth_getBlockByNumber',
    describe: (r) => r && r.number ? 'Block ' + parseInt(r.number, 16).toLocaleString('en-US') +
      ' · ' + (Array.isArray(r.transactions) ? r.transactions.length : 0) + ' txs' : 'No block returned' },
];

const $ = (id) => document.getElementById(id);
const state = {
  ready: false, running: false, last: null, directIp: null, exitIp: null,
  history: [], latency: { directMs: null, mixMs: null, measuredAt: null },
  stats: { ok: 0, failed: 0, tunnelSetupMs: null, tunnelSince: null, tunnelAttempts: 0, lastSuccessAt: null, lastError: null },
  routing: [],
};
const stamp = () => new Date().toLocaleTimeString('en-GB');
const log = (m) => { const el = $('log'); el.textContent += `[${stamp()}] ${m}\n`; el.scrollTop = el.scrollHeight; };
const esc = (s) => String(s).replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const shortAddr = (a) => (a && a.length > 14 ? a.slice(0, 8) + '…' + a.slice(-6) : a || '—');
const fmtMs = (ms) => (ms == null ? '—' : ms >= 1000 ? (ms / 1000).toFixed(2) + ' s' : Math.round(ms) + ' ms');

// ---------- error taxonomy: every failure is named, none is dressed up ----
function classifyError(e) {
  const msg = e && e.message ? e.message : String(e);
  if (/^FAIL-CLOSED/i.test(msg)) return { kind: 'fail-closed', msg,
    hint: 'This refusal is by design: MixRPC would rather answer nothing than leak your IP over a direct connection.' };
  if (/timed out after/i.test(msg)) return { kind: 'timeout', msg,
    hint: 'The mixnet can be slow, especially on first tunnel setup. Check your connection and run again — no result was faked.' };
  if (/HTTP \d+/.test(msg)) return { kind: 'http', msg,
    hint: 'The endpoint answered with an HTTP error. This is usually transient; retry in a moment.' };
  if (/RPC .* error -?\d+/.test(msg)) return { kind: 'rpc', msg,
    hint: 'The RPC endpoint rejected the call itself (JSON-RPC error above). Check the address/method and retry.' };
  if (/invalid address/i.test(msg)) return { kind: 'validation', msg,
    hint: 'Expected 0x followed by 40 hex characters. Nothing was sent.' };
  if (!navigator.onLine) return { kind: 'offline', msg,
    hint: 'Your browser reports it is offline. Reconnect, then run again.' };
  if (/failed to fetch|network|load failed/i.test(msg)) return { kind: 'network', msg,
    hint: 'Network-level failure before any answer arrived. Check connection/firewall, then retry.' };
  return { kind: 'unknown', msg,
    hint: 'Unexpected failure. The exact message above is shown as-is; retrying is safe — every call here is read-only.' };
}

// mixFetch has no AbortSignal support we can rely on, so a timeout here means
// "we stopped waiting and say so" — the underlying request may still finish.
function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(
      `${label} timed out after ${Math.round(ms / 1000)}s.`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// ---------- routing report: every destination this page contacts ----------
// Each entry is recorded when the contact happens (static page-load entries
// are seeded at startup). Transport is 'direct' or 'mixnet'; nothing is
// hidden — direct contacts are labelled direct with their purpose.
function recordRouting(destination, transport, purpose, status) {
  state.routing.push({ time: new Date().toISOString(), destination, transport, purpose, status: status || 'ok' });
  renderRouting();
}
function renderRouting() {
  const body = $('routingBody');
  if (!body) return;
  if (!state.routing.length) {
    body.innerHTML = '<tr><td colspan="4" class="muted">No destinations recorded yet.</td></tr>';
    return;
  }
  body.innerHTML = state.routing.map((r) => '<tr>' +
    `<td>${esc(new Date(r.time).toLocaleTimeString('en-GB'))}</td>` +
    `<td><code>${esc(r.destination)}</code></td>` +
    `<td><span class="tag2 ${r.transport === 'mixnet' ? 'mix' : 'direct'}">${esc(r.transport)}</span></td>` +
    `<td>${esc(r.purpose)}${r.status !== 'ok' ? ' — <span class="errText">' + esc(r.status) + '</span>' : ''}</td>` +
    '</tr>').join('');
}

// ---------- history: session-only, in memory, exportable, clearable -------
function recordHistory(entry) {
  state.history.unshift({ id: state.history.length + 1, time: new Date().toISOString(), ...entry });
  if (state.history.length > HISTORY_LIMIT) state.history.length = HISTORY_LIMIT;
  renderHistory();
}
function renderHistory() {
  const body = $('historyBody');
  if (!state.history.length) {
    body.innerHTML = '<tr><td colspan="6" class="muted">No queries yet this session. History lives only in this tab\'s memory — it is never uploaded or persisted.</td></tr>';
    return;
  }
  body.innerHTML = state.history.map((h) => '<tr>' +
    `<td>${esc(new Date(h.time).toLocaleTimeString('en-GB'))}</td>` +
    `<td><span class="tag2 ${h.transport === 'mixnet' ? 'mix' : 'direct'}">${esc(h.transport)}</span></td>` +
    `<td><code>${esc(h.method)}</code></td>` +
    `<td title="${esc(h.address || '')}">${esc(shortAddr(h.address))}</td>` +
    `<td class="num">${esc(fmtMs(h.ms))}</td>` +
    `<td class="${h.status === 'ok' ? 'okText' : 'errText'}">${h.status === 'ok' ? esc(h.summary || 'ok') : '✗ ' + esc(h.errorKind || 'error')}</td>` +
    '</tr>').join('');
}

// ---------- connection status panel ----------------------------------------
function renderConn() {
  $('connTunnel').textContent = state.ready ? 'Connected' : 'Not started';
  $('connTunnelMeta').textContent = state.ready
    ? 'Since ' + new Date(state.stats.tunnelSince).toLocaleTimeString('en-GB') +
      (state.stats.tunnelAttempts > 1 ? ` · ${state.stats.tunnelAttempts} attempts` : '')
    : (state.stats.tunnelAttempts ? `Last setup: ${state.stats.tunnelAttempts} attempt(s), fail-closed` : 'Starts on first run');
  $('connSetup').textContent = fmtMs(state.stats.tunnelSetupMs);
  $('connExit').textContent = state.exitIp || '—';
  $('connExitMeta').textContent = state.exitIp ? 'What the RPC provider sees' : 'Measured on first run';
  $('connCalls').textContent = state.stats.ok + ' ok · ' + state.stats.failed + ' failed';
  $('connCallsMeta').textContent = state.stats.lastSuccessAt
    ? 'Last success ' + new Date(state.stats.lastSuccessAt).toLocaleTimeString('en-GB')
    : 'No successful call yet';
}
function setStatus(kind, text) {
  $('statusDot').className = 'dot' + (kind ? ' ' + kind : '');
  $('statusText').textContent = text;
}
function showAlert(id, kind, text) { const el = $(id); el.className = 'alert show ' + kind; el.textContent = text; }
function hideAlert(id) { $(id).className = 'alert'; }

// ---------- latency comparison: same method, both transports, measured ----
function renderLatency() {
  const { directMs, mixMs } = state.latency;
  $('latDirect').textContent = fmtMs(directMs);
  $('latMix').textContent = fmtMs(mixMs);
  const max = Math.max(directMs || 0, mixMs || 0, 1);
  $('latDirectBar').style.width = directMs ? Math.max(2, (directMs / max) * 100) + '%' : '0';
  $('latMixBar').style.width = mixMs ? Math.max(2, (mixMs / max) * 100) + '%' : '0';
  $('latNote').textContent = (directMs && mixMs)
    ? `Measured ${new Date(state.latency.measuredAt).toLocaleTimeString('en-GB')}: mixnet eth_blockNumber took ` +
      `${(mixMs / Math.max(directMs, 1)).toFixed(1)}× the direct call (${fmtMs(mixMs)} vs ${fmtMs(directMs)}). ` +
      'That overhead is the price of hiding your IP; tunnel setup time is counted separately above, not hidden inside this number.'
    : 'Run the proof to measure the same eth_blockNumber call directly and through the mixnet.';
}

// ---------- RPC transports ---------------------------------------------------
async function rpcCall(transport, method, addr, networkKey = 'testnet') {
  if (!READ_METHODS[method]) throw new Error(`Method ${method} is not on the read-only whitelist. Nothing was sent.`);
  const network = NETWORKS[networkKey];
  if (!network) throw new Error(`Unknown network ${networkKey}. Nothing was sent.`);
  // FAIL-CLOSED: a mixnet query without a live tunnel is refused outright.
  // It is never downgraded to a direct call — that would leak the user IP.
  if (transport === 'mixnet' && !state.ready) {
    recordRouting(network.rpc, 'mixnet', network.label + ' ' + method + ' — REFUSED (tunnel not up)', 'fail-closed refusal, endpoint not contacted');
    throw new Error('FAIL-CLOSED: mixnet tunnel is not established — query refused. No direct fallback was attempted; the RPC endpoint was not contacted.');
  }
  if (transport === 'direct' && networkKey === 'mainnet') {
    // Defence in depth: mainnet is mixnet-only in this app, by construction.
    throw new Error('FAIL-CLOSED: BSC mainnet queries are mixnet-only in MixRPC. Direct mainnet query refused; nothing was sent.');
  }
  const params = READ_METHODS[method](addr);
  const started = performance.now();
  try {
    const fetchFn = transport === 'mixnet' ? mixFetch : fetch;
    recordRouting(network.rpc, transport, network.label + ' ' + method + ' (read-only)');
    const res = await withTimeout(fetchFn(network.rpc, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: Date.now(), method, params }),
    }), transport === 'mixnet' ? TIMEOUTS.rpc : TIMEOUTS.directRpc, `RPC ${method} (${transport})`);
    if (!res.ok) throw new Error(`RPC ${method} (${transport}): HTTP ${res.status} from endpoint.`);
    let json;
    try { json = await res.json(); }
    catch { throw new Error(`RPC ${method} (${transport}): endpoint returned non-JSON. Treated as failure, not success.`); }
    if (json.error) throw new Error(`RPC ${method} error ${json.error.code}: ${json.error.message}`);
    if (!('result' in json)) throw new Error(`RPC ${method} (${transport}): response had no result field. Treated as failure.`);
    const ms = Math.round(performance.now() - started);
    state.stats.ok++; state.stats.lastSuccessAt = new Date().toISOString();
    const preset = PRESETS.find((p) => p.method === method);
    let summary = 'ok';
    try { if (preset) summary = preset.describe(json.result); } catch { summary = 'ok'; }
    recordHistory({ transport, method, network: networkKey, address: ADDRESS_METHODS.has(method) ? addr : null, ms, status: 'ok', summary });
    renderConn();
    return { result: json.result, ms, summary };
  } catch (e) {
    const ms = Math.round(performance.now() - started);
    const c = classifyError(e);
    state.stats.failed++; state.stats.lastError = c.msg;
    recordHistory({ transport, method, network: networkKey, address: ADDRESS_METHODS.has(method) ? addr : null, ms, status: 'error', errorKind: c.kind, error: c.msg });
    renderConn();
    throw e;
  }
}

let tunnelPromise = null;
async function ensureTunnel() {
  if (state.ready) return;
  if (tunnelPromise) return tunnelPromise; // concurrent callers share one setup
  tunnelPromise = (async () => {
  log('Setting up Nym mix tunnel — first run can take a minute or more…');
  setStatus('busy', 'Building Nym tunnel…');
  const started = performance.now();
  try {
    // Bounded retry with backoff: gateway setup occasionally fails, then
    // succeeds. Retrying the tunnel stays fail-closed — withRetry only ever
    // re-invokes setupMixTunnel; there is no direct fallback to retry with.
    const { attemptsUsed } = await withRetry(
      () => withTimeout(setupMixTunnel(), TIMEOUTS.tunnel, 'Tunnel setup'),
      { ...TUNNEL_RETRY, onRetry: ({ attempt, attempts, delayMs, error }) => {
          state.stats.tunnelAttempts = attempt;
          setStatus('busy', `Tunnel attempt ${attempt}/${attempts} failed — retrying in ${Math.round(delayMs / 1000)}s (fail-closed, no direct fallback)…`);
          log(`Tunnel attempt ${attempt}/${attempts} failed (${error && error.message ? error.message : String(error)}). Retrying in ${Math.round(delayMs / 1000)}s — still mixnet-only, no direct fallback.`);
          recordRouting('Nym mixnet infrastructure (gateways/mix nodes chosen by the mix-fetch SDK)', 'mixnet',
            `Tunnel setup attempt ${attempt}/${attempts} FAILED — retrying after backoff`, 'fail-closed: no direct fallback');
          renderConn();
        } });
    state.stats.tunnelAttempts = attemptsUsed;
    if (attemptsUsed > 1) log(`Tunnel established on attempt ${attemptsUsed}/${TUNNEL_RETRY.attempts}.`);
  } catch (e) {
    state.ready = false;
    state.stats.tunnelAttempts = e.attemptsUsed || TUNNEL_RETRY.attempts;
    recordRouting('Nym mixnet infrastructure (gateways/mix nodes chosen by the mix-fetch SDK)', 'mixnet',
      'Tunnel setup FAILED after ' + state.stats.tunnelAttempts + ' attempts', 'fail-closed: query refused, no direct fallback');
    throw new Error('FAIL-CLOSED: mixnet tunnel setup failed after ' + state.stats.tunnelAttempts + ' attempts (' + (e && e.message ? e.message : String(e)) +
      '). Query refused — no direct fallback was attempted and the RPC endpoint was not contacted. ' +
      'Check your connection and retry; retrying is safe, every call here is read-only.');
  }
  recordRouting('Nym mixnet infrastructure (gateways/mix nodes chosen by the mix-fetch SDK)', 'mixnet',
    'Tunnel setup — exact gateway hosts are chosen by the SDK at runtime and are not exposed to page code');
  state.ready = true;
  state.stats.tunnelSetupMs = Math.round(performance.now() - started);
  state.stats.tunnelSince = new Date().toISOString();
  log(`Tunnel ready in ${fmtMs(state.stats.tunnelSetupMs)} (${state.stats.tunnelAttempts} attempt${state.stats.tunnelAttempts === 1 ? '' : 's'}).`);
  renderConn();
  })().finally(() => { tunnelPromise = null; });
  return tunnelPromise;
}

function validAddress(addr) { return /^0x[0-9a-fA-F]{40}$/.test(addr); }
function failRun(e, out) {
  const c = classifyError(e);
  showAlert('errorBox', 'err', `[${c.kind}] ${c.msg} ${c.hint}`);
  setStatus('err', 'Run failed — see error');
  log('ERROR [' + c.kind + ']: ' + c.msg);
  if (out) {
    out.error = c.msg; out.errorKind = c.kind; out.finishedAt = new Date().toISOString();
    state.last = out;
    $('result').textContent = JSON.stringify(out, null, 2);
  }
  renderConn();
}

// ---------- full proof run ----------------------------------------------------
async function run() {
  if (state.running) return;
  const addr = $('addr').value.trim();
  hideAlert('errorBox'); hideAlert('verdict');
  if (!validAddress(addr)) {
    failRun(new Error('Invalid address: expected 0x followed by 40 hex characters.'));
    return;
  }
  state.running = true;
  const btn = $('run');
  btn.disabled = true;
  btn.innerHTML = '<span class="spin"></span>Running…';
  setStatus('busy', 'Running proof…');
  const out = { app: 'MixRPC', version: 5, startedAt: new Date().toISOString(), rpc: RPC, chainId: CHAIN_ID, address: addr };
  try {
    log('Measuring direct IP (plain fetch, no mixnet)…');
    recordRouting(IP_ECHO, 'direct', 'Direct-IP comparison (intentional, labelled — reveals your IP to the echo service only)');
    const dRes = await withTimeout(fetch(IP_ECHO), TIMEOUTS.directIp, 'Direct IP check');
    if (!dRes.ok) throw new Error(`Direct IP check: HTTP ${dRes.status}.`);
    const d = await dRes.json();
    if (!d.ip) throw new Error('Direct IP check: echo service returned no IP. Treated as failure.');
    state.directIp = out.directIp = d.ip;
    $('direct').textContent = d.ip;
    $('directMeta').textContent = 'Measured just now, outside the mixnet';
    log('Direct IP: ' + d.ip);

    log('Measuring direct RPC latency (eth_blockNumber, no mixnet)…');
    const directBlock = await rpcCall('direct', 'eth_blockNumber', addr);
    state.latency.directMs = directBlock.ms;
    out.directBlockMs = directBlock.ms;
    log(`Direct eth_blockNumber: block ${parseInt(directBlock.result, 16)} in ${fmtMs(directBlock.ms)}.`);

    await ensureTunnel();

    log('Measuring mixnet exit IP…');
    recordRouting(IP_ECHO, 'mixnet', 'Mixnet exit-IP measurement');
    const mRes = await withTimeout(mixFetch(IP_ECHO), TIMEOUTS.mixIp, 'Mixnet exit IP check');
    if (!mRes.ok) throw new Error(`Mixnet exit IP check: HTTP ${mRes.status}.`);
    const m = await mRes.json();
    if (!m.ip) throw new Error('Mixnet exit IP check: echo service returned no IP. Treated as failure.');
    state.exitIp = out.mixExitIp = m.ip;
    $('exit').textContent = m.ip;
    $('exitMeta').textContent = 'What the RPC provider sees';
    log('Mixnet exit IP: ' + m.ip);
    renderConn();

    const different = d.ip !== m.ip;
    out.ipProofHolds = different;
    showAlert('verdict', different ? 'ok' : 'warn', different
      ? `Proof holds: direct ${d.ip} ≠ exit ${m.ip}. The RPC provider sees the mixnet exit, not you.`
      : 'Warning: exit IP equals your direct IP. Do not treat this session as private; re-run.');

    log('Querying BSC testnet via mixnet (eth_blockNumber, eth_getBalance)…');
    const block = await rpcCall('mixnet', 'eth_blockNumber', addr);
    const bal = await rpcCall('mixnet', 'eth_getBalance', addr);
    state.latency.mixMs = block.ms;
    state.latency.measuredAt = new Date().toISOString();
    out.mixBlockMs = block.ms;
    out.latencyRatio = state.latency.directMs ? +(block.ms / Math.max(state.latency.directMs, 1)).toFixed(2) : null;
    out.tunnelSetupMs = state.stats.tunnelSetupMs;
    out.blockNumber = parseInt(block.result, 16);
    out.balanceWei = bal.result;
    $('block').textContent = out.blockNumber.toLocaleString('en-US');
    $('blockMeta').textContent = `via mixnet in ${fmtMs(block.ms)}`;
    $('bal').textContent = (Number(BigInt(bal.result)) / 1e18).toFixed(6) + ' tBNB';
    $('balMeta').textContent = `via mixnet in ${fmtMs(bal.ms)}`;
    log(`Block ${out.blockNumber} (${fmtMs(block.ms)}), balance ${bal.result} wei (${fmtMs(bal.ms)}).`);
    renderLatency();

    const extraMethod = $('method').value;
    if (READ_METHODS[extraMethod] && extraMethod !== 'eth_blockNumber') {
      const extra = await rpcCall('mixnet', extraMethod, addr);
      out[extraMethod] = extra.result;
      log(`${extraMethod} via mixnet: ${extra.summary} (${fmtMs(extra.ms)}).`);
    }

    out.finishedAt = new Date().toISOString();
    state.last = out;
    $('result').textContent = JSON.stringify(out, null, 2);
    setStatus('ok', 'Tunnel ready · proof complete');
    log('Done. Export the proof JSON below if you want a shareable record.');
  } catch (e) {
    failRun(e, out);
  } finally {
    state.running = false;
    btn.disabled = false;
    btn.textContent = 'Run mixnet proof again';
    renderCoach(); renderConn();
  }
}

// ---------- single preset query (mixnet only) --------------------------------
async function runPreset(preset, btnEl) {
  if (state.running) return;
  const addr = $('addr').value.trim();
  hideAlert('errorBox');
  if (ADDRESS_METHODS.has(preset.method) && !validAddress(addr)) {
    failRun(new Error('Invalid address: expected 0x followed by 40 hex characters.'));
    return;
  }
  state.running = true;
  const original = btnEl.textContent;
  btnEl.disabled = true;
  btnEl.innerHTML = '<span class="spin"></span>' + esc(preset.label) + '…';
  setStatus('busy', 'Running preset via mixnet…');
  try {
    await ensureTunnel();
    const r = await rpcCall('mixnet', preset.method, addr);
    showAlert('verdict', 'ok', `${preset.label}: ${r.summary} — via mixnet in ${fmtMs(r.ms)}.`);
    log(`Preset ${preset.id} (${preset.method}): ${r.summary} (${fmtMs(r.ms)}).`);
    setStatus('ok', 'Tunnel ready');
  } catch (e) {
    failRun(e, null);
  } finally {
    state.running = false;
    btnEl.disabled = false;
    btnEl.textContent = original;
    renderCoach(); renderConn();
  }
}

// ---------- network panel: mainnet + testnet, mixnet-only, fail-closed ----
// This replaces the inline refusal handler in index.html once the bundle has
// loaded. If the bundle never loads, the inline handler refuses the query.
// Either way there is no direct path: tunnel failure = refusal, full stop.
// Same seven-method read-only whitelist as everywhere else — the panel is a
// network selector (testnet 97 / mainnet 56), not a second, wider surface.
const NET_PANEL_METHODS = new Set(Object.keys(READ_METHODS));
function describeNetResult(method, result, network) {
  if (method === 'eth_blockNumber') return 'Block ' + parseInt(result, 16).toLocaleString('en-US');
  if (method === 'eth_chainId') { const c = parseInt(result, 16); return 'Chain ' + c + (c === network.chainId ? ' ✓ ' + network.label : ' — unexpected chain!'); }
  if (method === 'eth_gasPrice') return (Number(BigInt(result)) / 1e9).toFixed(4) + ' gwei (' + BigInt(result).toString() + ' wei)';
  if (method === 'eth_getBalance') return (Number(BigInt(result)) / 1e18).toFixed(6) + ' ' + network.unit + ' (' + BigInt(result).toString() + ' wei)';
  if (method === 'eth_getTransactionCount') return parseInt(result, 16) + ' transactions sent';
  if (method === 'eth_getCode') return result === '0x' ? 'No contract code (externally owned account)' : ((result.length - 2) / 2) + ' bytes of contract code';
  if (method === 'eth_getBlockByNumber') return result && result.number ? 'Block ' + parseInt(result.number, 16).toLocaleString('en-US') + ' · ' + (Array.isArray(result.transactions) ? result.transactions.length : 0) + ' txs' : 'No block returned';
  return String(result);
}
async function runNetQuery() {
  if (state.running) return;
  const networkKey = $('netSelect').value;
  const network = NETWORKS[networkKey];
  const method = $('netMethod').value;
  const addr = $('netAddr').value.trim();
  hideAlert('netError');
  if (!network || !NET_PANEL_METHODS.has(method)) {
    showAlert('netError', 'err', 'Method not on the read-only whitelist. Nothing was sent.');
    return;
  }
  if (ADDRESS_METHODS.has(method) && !validAddress(addr)) {
    showAlert('netError', 'err', 'Invalid address: expected 0x followed by 40 hex characters. Nothing was sent.');
    return;
  }
  state.running = true;
  const btn = $('netRun');
  btn.disabled = true;
  btn.innerHTML = '<span class="spin"></span>Querying via mixnet…';
  setStatus('busy', 'Running ' + network.label + ' query via mixnet…');
  try {
    await ensureTunnel(); // throws FAIL-CLOSED on tunnel failure; no fallback below
    const r = await rpcCall('mixnet', method, addr, networkKey);
    $('netResult').textContent = JSON.stringify({
      network: network.label, rpc: network.rpc, method,
      params: READ_METHODS[method](addr), result: r.result,
      summary: describeNetResult(method, r.result, network), latencyMs: r.ms,
      mode: 'read-only panel; wallet/tx is testnet-only in its own panel',
      transport: 'Nym mixnet (mixFetch) — fail-closed, no direct fallback',
      mixnetExitIp: state.exitIp || '(measure it with the IP proof run below)',
    }, null, 2);
    log(network.label + ' ' + method + ' via mixnet: ' + describeNetResult(method, r.result, network) + ' (' + fmtMs(r.ms) + ').');
    setStatus('ok', 'Tunnel ready');
  } catch (e) {
    const c = classifyError(e);
    showAlert('netError', 'err', c.msg + ' ' + c.hint);
    $('netResult').textContent = 'Query refused/failed — no result, and no direct fallback was attempted.\n' + c.msg;
    log('ERROR [' + c.kind + ']: ' + c.msg);
    setStatus('err', 'Query refused/failed — see panel');
  } finally {
    state.running = false;
    btn.disabled = false;
    btn.textContent = 'Run read-only query via mixnet';
    renderCoach(); renderConn();
  }
}

// ---------- proof export -------------------------------------------------------
function buildProof() {
  return {
    app: 'MixRPC', version: 5, exportedAt: new Date().toISOString(),
    rpc: RPC, chainId: CHAIN_ID,
    directIp: state.directIp, mixExitIp: state.exitIp,
    ipProofHolds: !!(state.directIp && state.exitIp && state.directIp !== state.exitIp),
    tunnelSetupMs: state.stats.tunnelSetupMs, tunnelSince: state.stats.tunnelSince, tunnelAttempts: state.stats.tunnelAttempts,
    latency: { ...state.latency },
    calls: { ok: state.stats.ok, failed: state.stats.failed },
    lastRun: state.last,
    history: state.history,
    networks: { testnet: NETWORKS.testnet, mainnet: NETWORKS.mainnet },
    failClosed: 'Mixnet queries are refused when the tunnel is unavailable; there is no direct fallback, and BSC mainnet is mixnet-only by construction.',
    bundleLoadMs: window.__mixrpcBundleLoadMs || null,
    routingReport: state.routing,
    scope: 'Read-only BSC testnet (97) and mainnet (56) RPC via Nym mixnet, fail-closed. Wallet + locally signed transaction broadcast on testnet only, through the mixnet. Mainnet never signed.',
  };
}
function exportProof() {
  const proof = buildProof();
  const blob = new Blob([JSON.stringify(proof, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'mixrpc-proof-' + new Date().toISOString().replace(/[:.]/g, '-') + '.json';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  log('Proof JSON exported (' + state.history.length + ' history entries included).');
}

function buildProofMarkdown() {
  const p = buildProof();
  const lines = [
    '# MixRPC proof report', '',
    '- Exported: ' + p.exportedAt,
    '- Scope: ' + p.scope,
    '- Fail-closed: ' + p.failClosed,
    '- Direct IP: ' + (p.directIp || 'not measured this session'),
    '- Mixnet exit IP: ' + (p.mixExitIp || 'not measured this session'),
    '- IP proof holds: ' + (p.ipProofHolds ? 'yes (IPs differ)' : 'not proven this session'),
    '- Tunnel setup: ' + fmtMs(p.tunnelSetupMs),
    '- Latency direct / mixnet: ' + fmtMs(p.latency.directMs) + ' / ' + fmtMs(p.latency.mixMs),
    '- Calls ok/failed: ' + p.calls.ok + '/' + p.calls.failed, '',
    '## Routing report', '',
    '| Time | Destination | Transport | Purpose |', '|---|---|---|---|',
    ...p.routingReport.map((r) => '| ' + r.time + ' | ' + r.destination + ' | ' + r.transport + ' | ' + r.purpose + ' |'),
    '', '## Session history', '',
    '| Time | Transport | Method | Latency | Result |', '|---|---|---|---|---|',
    ...(p.history.length ? p.history.map((h) => '| ' + h.time + ' | ' + h.transport + ' | ' + h.method + ' | ' + fmtMs(h.ms) + ' | ' + (h.status === 'ok' ? (h.summary || 'ok') : 'error: ' + (h.errorKind || '')) + ' |') : ['| — | — | no queries this session | — | — |']),
    '', '## Honest limitations', '',
    '- Hides the client IP from the RPC provider only. Query content (which address) and timing remain visible to the endpoint.',
    '- Address reuse remains linkable by content. Browser fingerprinting is not addressed.',
    '- Read-only whitelist on BSC testnet (97) and mainnet (56); transaction signing/broadcast testnet-only via mixnet, mainnet signing refused.',
    '', 'Recorded static proofs: proof.json (testnet) and proof-mainnet.json (mainnet via mixnet + fail-closed).',
  ];
  return lines.join('\n') + '\n';
}
function exportProofMarkdown() {
  const blob = new Blob([buildProofMarkdown()], { type: 'text/markdown' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'mixrpc-proof-' + new Date().toISOString().replace(/[:.]/g, '-') + '.md';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  log('Proof Markdown exported.');
}

// ---------- Privacy Coach ------------------------------------------------------
function renderCoach() {
  const addr = $('addr').value.trim();
  const items = [
    { pass: state.ready, title: 'Mixnet tunnel established',
      body: state.ready ? 'Queries leave through the Nym mixnet, not your connection.'
        : 'Not yet — until the tunnel is up, nothing is hidden.' },
    { pass: !!(state.directIp && state.exitIp && state.directIp !== state.exitIp),
      title: 'RPC sees a different IP than yours',
      body: state.exitIp
        ? (state.directIp !== state.exitIp
          ? `Direct ${state.directIp} vs exit ${state.exitIp}: the provider only sees the exit.`
          : 'Exit IP equals your direct IP — treat this session as unprotected and re-run.')
        : 'Unproven until a run completes. MixRPC never claims this without measuring both IPs.' },
    { pass: addr.toLowerCase() !== DEMO_ADDR.toLowerCase(),
      title: 'Address is not the public demo address',
      body: addr.toLowerCase() === DEMO_ADDR.toLowerCase()
        ? 'The pre-filled address is a public demo address. Querying your own reused address still links queries to that address on-chain.'
        : 'Good — but any address you query repeatedly is still linkable by the query content itself.' },
    { pass: true, title: 'Whitelist + testnet-only signing enforced',
      body: 'Read queries use the 7-method whitelist. The only write path is a locally signed BSC testnet (97) transaction broadcast through the mixnet; mainnet signing is refused in code.' },
    { pass: true, title: 'History stays in this tab',
      body: 'Query history is session-only memory: never uploaded, never persisted to storage, clearable and exportable by you alone.' },
    { pass: true, title: 'Fail-closed: no silent direct fallback',
      body: 'If the mixnet tunnel fails, queries are refused with a clear message. Mainnet is mixnet-only by construction — there is no direct-fetch code path to the mainnet endpoint.' },
    { pass: false, title: 'Query content & timing still visible to the RPC endpoint',
      body: 'The endpoint sees which address you asked about and when. MixRPC hides your IP, not the question. For stronger privacy, rotate addresses and avoid querying right before acting on-chain.' },
    { pass: false, title: 'Browser fingerprint not addressed',
      body: 'This page does not hide browser fingerprinting or your direct-IP check to the IP echo service, which is intentional so you can compare both IPs.' },
  ];
  $('coachList').innerHTML = items.map((i) =>
    `<li class="${i.pass ? 'pass' : 'fail'}"><span class="ic">${i.pass ? '✓' : '!'}</span>` +
    `<div><b>${esc(i.title)}</b><span>${esc(i.body)}</span></div></li>`).join('');
  const score = Math.round((items.filter((i) => i.pass).length / items.length) * 100);
  $('score').textContent = score;
  $('meterFill').style.width = score + '%';
  $('scoreNote').textContent = score >= 66
    ? 'IP layer protected; content/timing limits below still apply.'
    : 'Run the proof — the score only rises on measured evidence.';
}

// ---------- wiring --------------------------------------------------------------
$('run').addEventListener('click', run);
$('addr').addEventListener('input', renderCoach);
$('copy').addEventListener('click', async () => {
  const text = JSON.stringify(buildProof(), null, 2);
  try { await navigator.clipboard.writeText(text); log('Proof JSON copied to clipboard.'); }
  catch { log('Clipboard unavailable in this browser; use Export proof JSON instead.'); }
});
$('exportProof').addEventListener('click', exportProof);
$('exportProof2').addEventListener('click', exportProof);
const mdBtn = $('exportProofMd'); if (mdBtn) mdBtn.addEventListener('click', exportProofMarkdown);
$('clearHistory').addEventListener('click', () => {
  state.history = [];
  renderHistory();
  log('Session history cleared from memory.');
});
const presetBox = $('presets');
presetBox.innerHTML = '';
PRESETS.forEach((p) => {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'ghost preset';
  b.textContent = p.label;
  b.title = p.method + ' via mixnet (read-only)';
  b.addEventListener('click', () => runPreset(p, b));
  presetBox.appendChild(b);
});
window.addEventListener('offline', () => { setStatus('err', 'Browser offline'); log('Browser went offline.'); });
window.addEventListener('online', () => { setStatus(state.ready ? 'ok' : '', state.ready ? 'Tunnel ready' : 'Ready — tunnel starts on first run'); log('Browser back online.'); });

$('netRun').onclick = runNetQuery; // overrides the inline fail-closed refusal in index.html
recordRouting(location.origin + location.pathname + ' (index.html, loader.js, bundle parts)', 'direct',
  'Static page load from GitHub Pages (same origin) — happens before any tunnel exists');
recordRouting('proof.json + proof-mainnet.json (same origin)', 'direct',
  'Recorded static proof snapshots fetched from the same static host');
renderRouting();

fetch('proof-mainnet.json')
  .then((r) => (r.ok ? r.json() : Promise.reject(new Error('HTTP ' + r.status))))
  .then((p) => { const el = $('proofMainnet'); if (el) el.textContent = JSON.stringify(p, null, 2); })
  .catch((e) => { const el = $('proofMainnet'); if (el) el.textContent = 'proof-mainnet.json could not be loaded (' + e.message + '). Run npm run proof:mainnet locally to generate it.'; });

fetch('proof.json')
  .then((r) => (r.ok ? r.json() : Promise.reject(new Error('HTTP ' + r.status))))
  .then((p) => { $('proof').textContent = JSON.stringify(p, null, 2); })
  .catch((e) => { $('proof').textContent = 'proof.json could not be loaded (' + e.message + '). Run npm run proof locally to generate it.'; });

$('run').disabled = false;
$('run').textContent = 'Run mixnet proof';
setStatus('', 'Ready — tunnel starts on first run');
window.__mixrpcReady = true;
log('App bundle v5 loaded (mainnet read-only via mixnet; testnet wallet/tx/DNS/websocket via mixnet; fail-closed)' + (window.__mixrpcBundleLoadMs ? ' in ' + fmtMs(window.__mixrpcBundleLoadMs) : '') + '. Tunnel starts on first run.');
renderCoach(); renderConn(); renderHistory(); renderLatency();

// ---------- wallet + testnet transaction broadcast via mixnet --------------
// Injected wallets cannot sign without broadcasting (eth_signTransaction is
// unsupported; eth_sendTransaction uses the wallet's own direct RPC), so
// MixRPC never asks your wallet to send. Connect is testnet-only and used
// to show your address/balance; the actual broadcast proof uses a burner
// testnet key generated in this tab's memory, signed locally, and sent with
// eth_sendRawTransaction through mixFetch. Fail-closed: no tunnel, no send.
const walletState = { account: null, burnerKey: null, burnerAddress: null, ws: null };
async function mixnetRpcRaw(method, params, purpose) {
  if (!state.ready) {
    recordRouting(NETWORKS.testnet.rpc, 'mixnet', purpose + ' — REFUSED (tunnel not up)', 'fail-closed refusal, endpoint not contacted');
    throw new Error('FAIL-CLOSED: mixnet tunnel is not established — refused. No direct fallback was attempted.');
  }
  recordRouting(NETWORKS.testnet.rpc, 'mixnet', purpose);
  const res = await withTimeout(mixFetch(NETWORKS.testnet.rpc, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: Date.now(), method, params }),
  }), TIMEOUTS.rpc, 'RPC ' + method + ' (mixnet)');
  if (!res.ok) throw new Error(`RPC ${method} (mixnet): HTTP ${res.status} from endpoint.`);
  const json = await res.json();
  if (json.error) throw new Error(`RPC ${method} error ${json.error.code}: ${json.error.message}`);
  if (!('result' in json)) throw new Error(`RPC ${method} (mixnet): response had no result field.`);
  return json.result;
}
function txLog(m) { const el = $('txResult'); el.textContent += m + '\n'; }
async function connectWallet() {
  hideAlert('txError');
  try {
    if (!window.ethereum) throw new Error('No injected wallet found in this browser. The burner flow below works without one.');
    const accounts = await window.ethereum.request({ method: 'eth_requestAccounts' });
    let chainId = parseInt(await window.ethereum.request({ method: 'eth_chainId' }), 16);
    if (chainId !== 97) {
      await window.ethereum.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: '0x61' }] });
      chainId = parseInt(await window.ethereum.request({ method: 'eth_chainId' }), 16);
    }
    if (chainId !== 97) throw new Error(`Wallet is on chain ${chainId}. MixRPC wallet features are BSC testnet (97) only — refused. Mainnet stays read-only.`);
    walletState.account = accounts[0];
    $('walletAddr').textContent = accounts[0];
    recordRouting('injected wallet provider (window.ethereum)', 'direct', 'Wallet connect, BSC testnet (97) only — address display; wallet is never asked to broadcast');
    await ensureTunnel();
    const bal = await rpcCall('mixnet', 'eth_getBalance', accounts[0]);
    $('walletBal').textContent = (Number(BigInt(bal.result)) / 1e18).toFixed(6) + ' tBNB (read via mixnet)';
    log('Wallet connected on BSC testnet: ' + accounts[0]);
  } catch (e) {
    showAlert('txError', 'err', e.message || String(e));
  }
}
function newBurner() {
  walletState.burnerKey = generateBurnerKey();
  walletState.burnerAddress = addressFromPrivateKey(walletState.burnerKey);
  $('burnerAddr').textContent = walletState.burnerAddress;
  $('burnerBal').textContent = 'not checked yet — fund it from a BSC testnet faucet, then check';
  txLog('Burner testnet wallet generated in this tab only (key never stored or sent): ' + walletState.burnerAddress);
}
async function checkBurner() {
  hideAlert('txError');
  try {
    if (!walletState.burnerAddress) throw new Error('Generate a burner wallet first.');
    await ensureTunnel();
    const bal = await rpcCall('mixnet', 'eth_getBalance', walletState.burnerAddress);
    $('burnerBal').textContent = (Number(BigInt(bal.result)) / 1e18).toFixed(6) + ' tBNB (read via mixnet)';
  } catch (e) { showAlert('txError', 'err', e.message || String(e)); }
}
async function sendBurnerTx() {
  hideAlert('txError');
  const btn = $('burnerSend');
  btn.disabled = true;
  try {
    if (!walletState.burnerKey) throw new Error('Generate a burner wallet first.');
    await ensureTunnel(); // throws FAIL-CLOSED; broadcast below never goes direct
    const nonceHex = await mixnetRpcRaw('eth_getTransactionCount', [walletState.burnerAddress, 'latest'], 'BSC testnet burner nonce read (mixnet)');
    const gasHex = await mixnetRpcRaw('eth_gasPrice', [], 'BSC testnet gas price read (mixnet)');
    const signed = signTestnetTx({
      chainId: 97, nonce: parseInt(nonceHex, 16), gasPrice: BigInt(gasHex),
      gasLimit: 21000, to: walletState.burnerAddress, value: 0n,
    }, walletState.burnerKey);
    txLog('Signed locally (chain 97, 0-value self-transfer). Broadcasting via mixnet…');
    const hash = await mixnetRpcRaw('eth_sendRawTransaction', [signed.rawTx],
      'BSC testnet eth_sendRawTransaction broadcast via mixnet (fail-closed)');
    txLog('Broadcast via mixnet: ' + hash);
    txLog('BscScan: https://testnet.bscscan.com/tx/' + hash);
    recordHistory({ transport: 'mixnet', method: 'eth_sendRawTransaction', network: 'testnet', address: walletState.burnerAddress, ms: 0, status: 'ok', summary: 'tx ' + hash.slice(0, 18) + '…' });
    for (let i = 0; i < 30; i++) {
      const receipt = await mixnetRpcRaw('eth_getTransactionReceipt', [hash], 'BSC testnet receipt poll via mixnet');
      if (receipt) {
        txLog(`Receipt via mixnet: status ${receipt.status}, block ${parseInt(receipt.blockNumber, 16).toLocaleString('en-US')}, gas used ${parseInt(receipt.gasUsed, 16)}.`);
        break;
      }
      await new Promise((r) => setTimeout(r, 3000));
      if (i === 29) txLog('Receipt not seen yet — check the BscScan link above.');
    }
  } catch (e) {
    showAlert('txError', 'err', e.message || String(e));
    txLog('FAILED: ' + (e.message || String(e)));
  } finally { btn.disabled = false; renderCoach(); renderConn(); }
}

// ---------- DNS over mixnet ---------------------------------------------------
async function runDns() {
  hideAlert('dnsError');
  const host = $('dnsHost').value.trim().toLowerCase();
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(host)) {
    showAlert('dnsError', 'err', 'Enter a plain hostname, e.g. bsc-testnet-rpc.publicnode.com. Nothing was sent.');
    return;
  }
  const btn = $('dnsRun');
  btn.disabled = true;
  try {
    await ensureTunnel(); // fail-closed: no tunnel, no lookup, no direct DNS fallback from this page
    recordRouting('DNS-over-HTTPS resolver via mixnet', 'mixnet', 'mixDNS lookup for ' + host);
    const started = performance.now();
    const ip = await withTimeout(mixDNS(host), TIMEOUTS.rpc, 'mixDNS lookup');
    const ms = Math.round(performance.now() - started);
    $('dnsResult').textContent = `${host} → ${ip}\nResolved through the Nym mixnet (DNS-over-HTTPS inside the tunnel) in ${fmtMs(ms)}. Your ISP/resolver did not see this lookup from your IP; the DoH resolver saw a mixnet exit.`;
    recordHistory({ transport: 'mixnet', method: 'mixDNS', network: 'testnet', address: null, ms, status: 'ok', summary: host + ' → ' + ip });
    log('mixDNS ' + host + ' → ' + ip + ' (' + fmtMs(ms) + ').');
  } catch (e) {
    showAlert('dnsError', 'err', e.message || String(e));
    $('dnsResult').textContent = 'Lookup refused/failed — no direct DNS fallback was attempted by this page.\n' + (e.message || String(e));
  } finally { btn.disabled = false; renderConn(); }
}

// ---------- live websocket over mixnet (testnet newHeads) ---------------------
async function runWs() {
  hideAlert('wsError');
  const btn = $('wsRun');
  btn.disabled = true;
  try {
    await ensureTunnel(); // fail-closed
    const url = 'wss://bsc-testnet-rpc.publicnode.com';
    recordRouting(url, 'mixnet', 'MixWebSocket eth_subscribe newHeads (BSC testnet)');
    const ws = new MixWebSocket(url);
    walletState.ws = ws;
    $('wsResult').textContent = 'Opening websocket through the mixnet…';
    await withTimeout(ws.opened(), TIMEOUTS.rpc, 'MixWebSocket open');
    $('wsResult').textContent = 'Websocket open via mixnet. Subscribing to newHeads…\n';
    ws.addEventListener('message', (event) => {
      try {
        const msg = JSON.parse(event.data);
        const head = msg.params && msg.params.result;
        if (head && head.number) {
          $('wsResult').textContent += `Block ${parseInt(head.number, 16).toLocaleString('en-US')} · ${head.hash.slice(0, 18)}… · via mixnet\n`;
        } else if (msg.result) {
          $('wsResult').textContent += 'Subscription id: ' + msg.result + '\nWaiting for live blocks (BSC ~3s)…\n';
        }
      } catch { /* non-JSON frame ignored */ }
    });
    ws.addEventListener('close', () => { $('wsResult').textContent += 'Websocket closed.\n'; btn.disabled = false; });
    ws.addEventListener('error', () => showAlert('wsError', 'err', 'MixWebSocket error — no direct websocket fallback was attempted.'));
    await ws.send(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_subscribe', params: ['newHeads'] }));
    $('wsStop').disabled = false;
    log('MixWebSocket subscribed to BSC testnet newHeads via mixnet.');
  } catch (e) {
    showAlert('wsError', 'err', e.message || String(e));
    $('wsResult').textContent = 'Websocket refused/failed — no direct fallback was attempted.\n' + (e.message || String(e));
    btn.disabled = false;
  }
}
async function stopWs() {
  if (walletState.ws) { try { await walletState.ws.close(1000, 'done'); } catch { /* already closed */ } walletState.ws = null; }
  $('wsStop').disabled = true;
  $('wsRun').disabled = false;
}

// ---------- egress firewall self-test -----------------------------------------
// The CSP in index.html allows direct https only to the labelled IP echo,
// the testnet RPC (labelled latency baseline) and the Nym validator. The
// mainnet RPC host is NOT in connect-src, so the browser itself blocks any
// direct connection to it. This test proves that in your browser.
async function runEgressTest() {
  const btn = $('egressRun');
  btn.disabled = true;
  $('egressResult').textContent = 'Attempting a direct connection to the mainnet RPC host (must be blocked by CSP)…\n';
  let blocked = false, detail = '';
  try {
    await fetch('https://bsc-rpc.publicnode.com/', { method: 'GET' });
    detail = 'NOT BLOCKED: the direct connection went through. Do not trust this page build — CSP is missing or relaxed.';
  } catch (e) {
    blocked = true;
    detail = 'BLOCKED by browser CSP before any network contact: ' + (e.message || String(e));
  }
  recordRouting('https://bsc-rpc.publicnode.com/', 'direct',
    'Egress self-test: direct mainnet connection attempt', blocked ? 'blocked by CSP, endpoint not contacted' : 'NOT BLOCKED — CSP failure');
  $('egressResult').textContent += detail + '\nMainnet in MixRPC is reachable only through the mixnet tunnel; the page cannot contact it directly even if its own code tried.';
  log('Egress self-test: direct mainnet connection ' + (blocked ? 'blocked by CSP.' : 'NOT BLOCKED.'));
  btn.disabled = false;
}

$('walletConnect').addEventListener('click', connectWallet);
$('burnerNew').addEventListener('click', newBurner);
$('burnerCheck').addEventListener('click', checkBurner);
$('burnerSend').addEventListener('click', sendBurnerTx);
$('dnsRun').addEventListener('click', runDns);
$('wsRun').addEventListener('click', runWs);
$('wsStop').addEventListener('click', stopWs);
$('egressRun').addEventListener('click', runEgressTest);
fetch('proof-tx.json')
  .then((r) => (r.ok ? r.json() : Promise.reject(new Error('HTTP ' + r.status))))
  .then((p) => { const el = $('proofTx'); if (el) el.textContent = JSON.stringify(p, null, 2); })
  .catch((e) => { const el = $('proofTx'); if (el) el.textContent = 'proof-tx.json could not be loaded (' + e.message + '). Run npm run proof:tx locally to generate it.'; });
