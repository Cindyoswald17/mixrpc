import { setupMixTunnel, mixFetch } from '@nymproject/mix-fetch';

const RPC = 'https://bsc-testnet-rpc.publicnode.com';
const IP_ECHO = 'https://api.ipify.org?format=json';
const DEMO_ADDR = '0xa63f99C11D3ADfF1158a1ADd86C83c9BF24fB6a2';
// Read-only whitelist: no method that can move funds exists in this app.
const READ_METHODS = {
  eth_blockNumber: () => [],
  eth_chainId: () => [],
  eth_gasPrice: () => [],
  eth_getBalance: (addr) => [addr, 'latest'],
  eth_getTransactionCount: (addr) => [addr, 'latest'],
};
const TIMEOUTS = { directIp: 15000, tunnel: 180000, mixIp: 120000, rpc: 120000 };

const $ = (id) => document.getElementById(id);
const state = { ready: false, running: false, last: null, directIp: null, exitIp: null };
const stamp = () => new Date().toLocaleTimeString('en-GB');
const log = (m) => { $('log').textContent += `[${stamp()}] ${m}\n`; $('log').scrollTop = $('log').scrollHeight; };

function setStatus(kind, text) {
  $('statusDot').className = 'dot' + (kind ? ' ' + kind : '');
  $('statusText').textContent = text;
}
function showAlert(id, kind, text) {
  const el = $(id);
  el.className = 'alert show ' + kind;
  el.textContent = text;
}
function hideAlert(id) { $(id).className = 'alert'; }

// mixFetch has no AbortSignal support we can rely on, so a timeout here means
// "we stopped waiting and say so" — the underlying request may still finish.
function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(
      `${label} timed out after ${Math.round(ms / 1000)}s. The mixnet can be slow on first run; ` +
      'check your connection and run again. No result was faked.')), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

async function rpcViaMixnet(method, addr) {
  const params = READ_METHODS[method](addr);
  const started = performance.now();
  const res = await withTimeout(mixFetch(RPC, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: Date.now(), method, params }),
  }), TIMEOUTS.rpc, `RPC ${method}`);
  if (!res.ok) throw new Error(`RPC ${method}: HTTP ${res.status} from endpoint via mixnet.`);
  const json = await res.json();
  if (json.error) throw new Error(`RPC ${method} error ${json.error.code}: ${json.error.message}`);
  return { result: json.result, ms: Math.round(performance.now() - started) };
}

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
    { pass: true, title: 'Read-only whitelist enforced',
      body: 'Only eth_blockNumber / eth_chainId / eth_gasPrice / eth_getBalance / eth_getTransactionCount can run. No signing, no wallet, no transaction path exists.' },
    { pass: false, title: 'Query content & timing still visible to the RPC endpoint',
      body: 'The endpoint sees which address you asked about and when. MixRPC hides your IP, not the question. For stronger privacy, rotate addresses and avoid querying right before acting on-chain.' },
    { pass: false, title: 'Browser fingerprint not addressed',
      body: 'This page does not hide browser fingerprinting or your direct-IP check to the IP echo service, which is intentional so you can compare both IPs.' },
  ];
  $('coachList').innerHTML = items.map((i) =>
    `<li class="${i.pass ? 'pass' : 'fail'}"><span class="ic">${i.pass ? '✓' : '!'}</span>` +
    `<div><b>${i.title}</b><span>${i.body}</span></div></li>`).join('');
  const score = Math.round((items.filter((i) => i.pass).length / items.length) * 100);
  $('score').textContent = score;
  $('meterFill').style.width = score + '%';
  $('scoreNote').textContent = score >= 66
    ? 'IP layer protected; content/timing limits below still apply.'
    : 'Run the proof — the score only rises on measured evidence.';
}

async function run() {
  if (state.running) return;
  const addr = $('addr').value.trim();
  hideAlert('errorBox'); hideAlert('verdict');
  if (!/^0x[0-9a-fA-F]{40}$/.test(addr)) {
    showAlert('errorBox', 'err', 'Invalid address: expected 0x followed by 40 hex characters. Nothing was sent.');
    log('Validation failed: bad address format.');
    return;
  }
  state.running = true;
  const btn = $('run');
  btn.disabled = true;
  btn.innerHTML = '<span class="spin"></span>Running…';
  setStatus('busy', 'Running proof…');
  const out = { startedAt: new Date().toISOString(), rpc: RPC, address: addr };
  try {
    log('Measuring direct IP (plain fetch, no mixnet)…');
    const dRes = await withTimeout(fetch(IP_ECHO), TIMEOUTS.directIp, 'Direct IP check');
    if (!dRes.ok) throw new Error(`Direct IP check: HTTP ${dRes.status}.`);
    const d = await dRes.json();
    state.directIp = out.directIp = d.ip;
    $('direct').textContent = d.ip;
    $('directMeta').textContent = 'Measured just now, outside the mixnet';
    log('Direct IP: ' + d.ip);

    if (!state.ready) {
      log('Setting up Nym mix tunnel — first run can take a minute or more…');
      setStatus('busy', 'Building Nym tunnel…');
      await withTimeout(setupMixTunnel(), TIMEOUTS.tunnel, 'Tunnel setup');
      state.ready = true;
      log('Tunnel ready.');
    }

    log('Measuring mixnet exit IP…');
    const mRes = await withTimeout(mixFetch(IP_ECHO), TIMEOUTS.mixIp, 'Mixnet exit IP check');
    if (!mRes.ok) throw new Error(`Mixnet exit IP check: HTTP ${mRes.status}.`);
    const m = await mRes.json();
    state.exitIp = out.mixExitIp = m.ip;
    $('exit').textContent = m.ip;
    $('exitMeta').textContent = 'What the RPC provider sees';
    log('Mixnet exit IP: ' + m.ip);

    const different = d.ip !== m.ip;
    showAlert('verdict', different ? 'ok' : 'warn', different
      ? `Proof holds: direct ${d.ip} ≠ exit ${m.ip}. The RPC provider sees the mixnet exit, not you.`
      : 'Warning: exit IP equals your direct IP. Do not treat this session as private; re-run.');

    log('Querying BSC testnet via mixnet (eth_blockNumber, eth_getBalance)…');
    const block = await rpcViaMixnet('eth_blockNumber', addr);
    const bal = await rpcViaMixnet('eth_getBalance', addr);
    out.blockNumber = parseInt(block.result, 16);
    out.balanceWei = bal.result;
    $('block').textContent = out.blockNumber.toLocaleString('en-US');
    $('blockMeta').textContent = `via mixnet in ${block.ms} ms`;
    $('bal').textContent = (Number(BigInt(bal.result)) / 1e18).toFixed(6) + ' tBNB';
    $('balMeta').textContent = `via mixnet in ${bal.ms} ms`;
    log(`Block ${out.blockNumber} (${block.ms} ms), balance ${bal.result} wei (${bal.ms} ms).`);

    const extraMethod = $('method').value;
    if (READ_METHODS[extraMethod]) {
      const extra = await rpcViaMixnet(extraMethod, addr);
      out[extraMethod] = extra.result;
      log(`${extraMethod} via mixnet: ${extra.result} (${extra.ms} ms).`);
    }

    out.finishedAt = new Date().toISOString();
    state.last = out;
    $('result').textContent = JSON.stringify(out, null, 2);
    setStatus('ok', 'Tunnel ready · proof complete');
    log('Done.');
  } catch (e) {
    const msg = e && e.message ? e.message : String(e);
    showAlert('errorBox', 'err', msg);
    setStatus('err', 'Run failed — see error');
    log('ERROR: ' + msg);
    out.error = msg;
    out.finishedAt = new Date().toISOString();
    state.last = out;
    $('result').textContent = JSON.stringify(out, null, 2);
  } finally {
    state.running = false;
    btn.disabled = false;
    btn.textContent = 'Run mixnet proof again';
    renderCoach();
  }
}

$('run').addEventListener('click', run);
$('addr').addEventListener('input', renderCoach);
$('copy').addEventListener('click', async () => {
  const text = state.last ? JSON.stringify(state.last, null, 2) : 'No result yet — run the proof first.';
  try { await navigator.clipboard.writeText(text); log('Result JSON copied to clipboard.'); }
  catch { log('Clipboard unavailable in this browser; select the result text manually.'); }
});

fetch('proof.json')
  .then((r) => (r.ok ? r.json() : Promise.reject(new Error('HTTP ' + r.status))))
  .then((p) => { $('proof').textContent = JSON.stringify(p, null, 2); })
  .catch((e) => { $('proof').textContent = 'proof.json could not be loaded (' + e.message + '). Run npm run proof locally to generate it.'; });

$('run').disabled = false;
$('run').textContent = 'Run mixnet proof';
setStatus('', 'Ready — tunnel starts on first run');
log('App bundle loaded. Tunnel starts on first run.');
renderCoach();
