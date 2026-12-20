// Recorded proof: DNS resolution and a live websocket (eth_subscribe
// newHeads, BSC testnet) through the Nym mixnet, same shared tunnel as
// mix-fetch. Fail-closed: without the tunnel neither flow is attempted,
// and there is no direct fallback in this script.
import { setupMixTunnel, disconnectMixTunnel } from '@nymproject/mix-fetch';
import { mixDNS } from '@nymproject/mix-dns';
import { MixWebSocket } from '@nymproject/mix-websocket';
import fs from 'node:fs';

const out = {
  kind: 'recorded-static-proof',
  note: 'Measured live when this script ran, then recorded.',
  startedAt: new Date().toISOString(),
  mode: 'DNS (mix-dns) + websocket newHeads (mix-websocket) via Nym mixnet, fail-closed',
};
try {
  const d = await fetch('https://api.ipify.org?format=json');
  out.directIp = (await d.json()).ip;
  const t0 = Date.now();
  await setupMixTunnel();
  out.tunnelSetupMs = Date.now() - t0;

  const dnsStart = Date.now();
  out.dns = {
    hostname: 'bsc-testnet-rpc.publicnode.com',
    resolvedIp: await mixDNS('bsc-testnet-rpc.publicnode.com'),
    ms: Date.now() - dnsStart,
    transport: 'Nym mixnet (mix-dns, DNS-over-HTTPS inside tunnel)',
  };
  console.log('DNS', out.dns);

  const ws = new MixWebSocket('wss://bsc-testnet-rpc.publicnode.com');
  await ws.opened();
  out.websocket = { url: 'wss://bsc-testnet-rpc.publicnode.com', transport: 'Nym mixnet (mix-websocket)', blocks: [] };
  const done = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('No newHeads within 90s')), 90000);
    ws.addEventListener('message', (event) => {
      try {
        const msg = JSON.parse(event.data);
        if (msg.result && !msg.params) out.websocket.subscriptionId = msg.result;
        const head = msg.params && msg.params.result;
        if (head && head.number) {
          out.websocket.blocks.push({ number: parseInt(head.number, 16), hash: head.hash });
          console.log('Block via mixnet ws:', parseInt(head.number, 16));
          if (out.websocket.blocks.length >= 2) { clearTimeout(timer); resolve(); }
        }
      } catch { /* ignore */ }
    });
    ws.addEventListener('error', (e) => { clearTimeout(timer); reject(new Error('MixWebSocket error')); });
  });
  await ws.send(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_subscribe', params: ['newHeads'] }));
  await done;
  await ws.close(1000, 'done');
} catch (e) {
  out.error = String(e && e.stack || e);
  console.error(out.error);
  process.exitCode = 1;
}
out.finishedAt = new Date().toISOString();
fs.writeFileSync(new URL('../proof-transports.json', import.meta.url), JSON.stringify(out, null, 2) + '\n');
console.log(JSON.stringify(out, null, 2));
await disconnectMixTunnel().catch(() => {});
