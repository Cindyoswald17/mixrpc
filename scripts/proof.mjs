import { setupMixTunnel, mixFetch, disconnectMixTunnel } from '@nymproject/mix-fetch';
import fs from 'node:fs';
const RPC='https://bsc-testnet-rpc.publicnode.com';
const out={startedAt:new Date().toISOString(),rpc:RPC};
try{
 const d=await fetch('https://api.ipify.org?format=json'); out.directIp=(await d.json()).ip;
}catch(e){out.directIpError=String(e)}
await setupMixTunnel();
try{
 const r=await mixFetch('https://api.ipify.org?format=json'); out.mixExitIp=(await r.json()).ip; out.mixIpStatus=r.status;
 const rpc=await mixFetch(RPC,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'eth_blockNumber',params:[]})});
 out.rpcStatus=rpc.status; const j=await rpc.json(); out.blockNumberHex=j.result; out.blockNumber=parseInt(j.result,16);
 const bal=await mixFetch(RPC,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:2,method:'eth_getBalance',params:['0xa63f99C11D3ADfF1158a1ADd86C83c9BF24fB6a2','latest']})});
 const bj=await bal.json(); out.employerBalanceWei=bj.result;
}catch(e){out.error=String(e&&e.stack||e)}
out.finishedAt=new Date().toISOString();
fs.writeFileSync(new URL('../proof.json',import.meta.url),JSON.stringify(out,null,2));
console.log(JSON.stringify(out,null,2));
await disconnectMixTunnel().catch(()=>{});
