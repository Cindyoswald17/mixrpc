// MixRPC testnet transaction core — dependency-free keccak256, secp256k1
// signing and RLP encoding for ONE purpose: signing a BSC TESTNET (chain 97)
// transaction locally so the raw signed bytes can be broadcast through the
// Nym mixnet (eth_sendRawTransaction via mixFetch).
//
// Why a local burner key instead of the user's wallet? Injected wallets
// (MetaMask et al.) do not expose sign-without-broadcast: eth_signTransaction
// is not supported, and eth_sendTransaction broadcasts through the wallet's
// own RPC over a direct connection. Pretending that went through the mixnet
// would be false. So MixRPC generates a single-purpose TESTNET burner key in
// browser memory only (never stored, never sent anywhere, no real funds),
// signs locally, and broadcasts the raw transaction through the mixnet.
//
// Hard guard: signTestnetTx refuses every chainId except 97. There is no
// code path here that can sign a mainnet transaction.

export const TESTNET_CHAIN_ID = 97;

// ---------- byte helpers -----------------------------------------------------
export const hexToBytes = (hex) => {
  const h = hex.startsWith('0x') ? hex.slice(2) : hex;
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16);
  return out;
};
export const bytesToHex = (bytes) =>
  '0x' + [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
const concat = (...arrays) => {
  const out = new Uint8Array(arrays.reduce((n, a) => n + a.length, 0));
  let o = 0;
  for (const a of arrays) { out.set(a, o); o += a.length; }
  return out;
};
const bigintToBytes = (n) => {
  if (n === 0n) return new Uint8Array(0);
  let h = n.toString(16);
  if (h.length % 2) h = '0' + h;
  return hexToBytes(h);
};
const bytesToBigint = (bytes) =>
  bytes.length === 0 ? 0n : BigInt(bytesToHex(bytes));

// ---------- keccak256 (Keccak-f[1600], rate 1088, suffix 0x01) --------------
const RC = [
  0x0000000000000001n, 0x0000000000008082n, 0x800000000000808an, 0x8000000080008000n,
  0x000000000000808bn, 0x0000000080000001n, 0x8000000080008081n, 0x8000000000008009n,
  0x000000000000008an, 0x0000000000000088n, 0x0000000080008009n, 0x000000008000000an,
  0x000000008000808bn, 0x800000000000008bn, 0x8000000000008089n, 0x8000000000008003n,
  0x8000000000008002n, 0x8000000000000080n, 0x000000000000800an, 0x800000008000000an,
  0x8000000080008081n, 0x8000000000008080n, 0x0000000080000001n, 0x8000000080008008n,
];
const ROT = [0, 1, 62, 28, 27, 36, 44, 6, 55, 20, 3, 10, 43, 25, 39, 41, 45, 15, 21, 8, 18, 2, 61, 56, 14];
const PI = [0, 10, 20, 5, 15, 16, 1, 11, 21, 6, 7, 17, 2, 12, 22, 23, 8, 18, 3, 13, 14, 24, 9, 19, 4];
const MASK64 = (1n << 64n) - 1n;
const rotl = (x, n) => (n === 0 ? x : ((x << BigInt(n)) | (x >> BigInt(64 - n))) & MASK64);

function keccakF(state) {
  for (let round = 0; round < 24; round++) {
    const c = [], d = [];
    for (let x = 0; x < 5; x++) c[x] = state[x] ^ state[x + 5] ^ state[x + 10] ^ state[x + 15] ^ state[x + 20];
    for (let x = 0; x < 5; x++) d[x] = c[(x + 4) % 5] ^ rotl(c[(x + 1) % 5], 1);
    for (let i = 0; i < 25; i++) state[i] ^= d[i % 5];
    const b = new Array(25);
    for (let i = 0; i < 25; i++) b[PI[i]] = rotl(state[i], ROT[i]);
    for (let y = 0; y < 5; y++) for (let x = 0; x < 5; x++) {
      state[x + 5 * y] = b[x + 5 * y] ^ (~b[((x + 1) % 5) + 5 * y] & b[((x + 2) % 5) + 5 * y]);
    }
    state[0] ^= RC[round];
    for (let i = 0; i < 25; i++) state[i] &= MASK64;
  }
}
export function keccak256(data) {
  const rate = 136;
  const state = new Array(25).fill(0n);
  const padded = new Uint8Array(Math.ceil((data.length + 1) / rate) * rate);
  padded.set(data);
  padded[data.length] ^= 0x01;
  padded[padded.length - 1] ^= 0x80;
  for (let off = 0; off < padded.length; off += rate) {
    for (let i = 0; i < rate / 8; i++) {
      let lane = 0n;
      for (let j = 7; j >= 0; j--) lane = (lane << 8n) | BigInt(padded[off + i * 8 + j]);
      state[i] ^= lane;
    }
    keccakF(state);
  }
  const out = new Uint8Array(32);
  for (let i = 0; i < 4; i++) {
    let lane = state[i];
    for (let j = 0; j < 8; j++) { out[i * 8 + j] = Number(lane & 0xffn); lane >>= 8n; }
  }
  return out;
}

// ---------- secp256k1 ---------------------------------------------------------
const P = 0xfffffffffffffffffffffffffffffffffffffffffffffffffffffffefffffc2fn;
const N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const G = {
  x: 0x79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798n,
  y: 0x483ada7726a3c4655da4fbfc0e1108a8fd17b448a68554199c47d08ffb10d4b8n,
};
const mod = (a, m = P) => ((a % m) + m) % m;
function modInv(a, m) {
  let [oldR, r] = [mod(a, m), m];
  let [oldS, s] = [1n, 0n];
  while (r !== 0n) {
    const q = oldR / r;
    [oldR, r] = [r, oldR - q * r];
    [oldS, s] = [s, oldS - q * s];
  }
  return mod(oldS, m);
}
function pointAdd(p1, p2) {
  if (!p1) return p2;
  if (!p2) return p1;
  if (p1.x === p2.x && mod(p1.y + p2.y) === 0n) return null;
  const slope = p1.x === p2.x && p1.y === p2.y
    ? mod(3n * p1.x * p1.x * modInv(2n * p1.y, P))
    : mod((p2.y - p1.y) * modInv(p2.x - p1.x, P));
  const x = mod(slope * slope - p1.x - p2.x);
  return { x, y: mod(slope * (p1.x - x) - p1.y) };
}
function pointMul(k, point = G) {
  let result = null, addend = point;
  while (k > 0n) {
    if (k & 1n) result = pointAdd(result, addend);
    addend = pointAdd(addend, addend);
    k >>= 1n;
  }
  return result;
}
export function addressFromPrivateKey(privBytes) {
  const d = bytesToBigint(privBytes);
  if (d === 0n || d >= N) throw new Error('Invalid private key.');
  const pub = pointMul(d);
  const hash = keccak256(concat(bigintToBytes(pub.x).length === 32 ? bigintToBytes(pub.x)
    : concat(new Uint8Array(32 - bigintToBytes(pub.x).length), bigintToBytes(pub.x)),
    bigintToBytes(pub.y).length === 32 ? bigintToBytes(pub.y)
      : concat(new Uint8Array(32 - bigintToBytes(pub.y).length), bigintToBytes(pub.y))));
  return bytesToHex(hash.slice(12));
}
export function generateBurnerKey() {
  for (;;) {
    const key = new Uint8Array(32);
    globalThis.crypto.getRandomValues(key);
    const d = bytesToBigint(key);
    if (d > 0n && d < N) return key;
  }
}
function signHash(hashBytes, privBytes) {
  const d = bytesToBigint(privBytes);
  const z = bytesToBigint(hashBytes);
  for (;;) {
    const kBytes = generateBurnerKey();
    const k = bytesToBigint(kBytes);
    const rPoint = pointMul(k);
    const r = mod(rPoint.x, N);
    if (r === 0n) continue;
    let s = mod(modInv(k, N) * (z + r * d), N);
    if (s === 0n) continue;
    let recovery = Number(rPoint.y & 1n);
    if (s > N / 2n) { s = N - s; recovery ^= 1; }
    return { r, s, recovery };
  }
}

// ---------- RLP ----------------------------------------------------------------
function rlpEncode(item) {
  if (Array.isArray(item)) {
    const payload = concat(...item.map(rlpEncode));
    return concat(rlpLength(payload.length, 0xc0), payload);
  }
  const bytes = item instanceof Uint8Array ? item : bigintToBytes(BigInt(item));
  if (bytes.length === 1 && bytes[0] < 0x80) return bytes;
  return concat(rlpLength(bytes.length, 0x80), bytes);
}
function rlpLength(len, offset) {
  if (len < 56) return new Uint8Array([offset + len]);
  const lenBytes = bigintToBytes(BigInt(len));
  return concat(new Uint8Array([offset + 55 + lenBytes.length]), lenBytes);
}

// ---------- legacy EIP-155 testnet transaction --------------------------------
// Signs {nonce, gasPrice, gasLimit, to, value} for BSC testnet ONLY.
// Any other chainId is refused before anything is signed — mainnet write
// transactions cannot be produced by this code, by construction.
export function signTestnetTx({ chainId, nonce, gasPrice, gasLimit, to, value, data = '0x' }, privBytes) {
  if (chainId !== TESTNET_CHAIN_ID) {
    throw new Error(`REFUSED: MixRPC signs testnet (chain 97) transactions only. Chain ${chainId} signing is not supported; mainnet stays read-only. Nothing was signed.`);
  }
  // to === null/'' means contract creation (registry deploy, testnet only).
  const isCreate = to === null || to === '' || to === undefined;
  if (!isCreate && !/^0x[0-9a-fA-F]{40}$/.test(to)) throw new Error('Invalid recipient address. Nothing was signed.');
  if (isCreate && (!data || data === '0x')) throw new Error('Contract creation needs init code. Nothing was signed.');
  const fields = [
    BigInt(nonce), BigInt(gasPrice), BigInt(gasLimit),
    isCreate ? new Uint8Array(0) : hexToBytes(to), BigInt(value), hexToBytes(data),
  ];
  const signingPayload = rlpEncode([...fields, BigInt(chainId), 0n, 0n]);
  const { r, s, recovery } = signHash(keccak256(signingPayload), privBytes);
  const v = BigInt(chainId) * 2n + 35n + BigInt(recovery);
  const raw = rlpEncode([...fields, v, r, s]);
  return { rawTx: bytesToHex(raw), txHash: bytesToHex(keccak256(raw)), v: Number(v) };
}

// Sign a 32-byte digest with the burner key (EIP-191 style attestation
// signature for the registry contract). Returns {v, r, s} hex for ecrecover.
export function signDigest(digestBytes, privBytes) {
  if (digestBytes.length !== 32) throw new Error('Digest must be 32 bytes.');
  const { r, s, recovery } = signHash(digestBytes, privBytes);
  const pad = (n) => '0x' + n.toString(16).padStart(64, '0');
  return { v: 27 + recovery, r: pad(r), s: pad(s) };
}
