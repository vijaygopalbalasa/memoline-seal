// Memoline Seal: a month of books stored on Walrus, sealed by the USDC payment that settles them on Arc.
// The payment goes through Arc's Memo contract: its memoId is the SHA-256 of the document, its memo names the
// Walrus blob. Anyone holding the transaction hash can fetch the document and check it byte for byte.
import { createPublicClient, hexToString, http, isAddress, parseAbi, stringToHex } from 'viem';
import { arcTestnet } from 'viem/chains';

const env = globalThis.process?.env ?? {};
export const UA = 'memoline-seal/0.1';
// Overridable, so you can use your own node (and so the tests can point at one that is down).
export const ARC_RPC = env.SEAL_ARC_RPC || 'https://rpc.testnet.arc.io';
export const EXPLORER = 'https://explorer.testnet.arc.io';
export const CHAIN = arcTestnet;

// Arc system addresses (same on mainnet and testnet; checked on chain 2026-09-19).
export const USDC = '0x3600000000000000000000000000000000000000';
export const MEMO = '0x5294E9927c3306DcBaDb03fe70b92e01cCede505';
// Every native USDC move logs a Transfer from this virtual emitter, in 18 decimals. The USDC contract logs a
// second Transfer (6 decimals) for the same move; we count the emitter's log only, so nothing is counted twice.
export const SYSTEM_EMITTER = '0xffffFFFfFFffffffffffffffFfFFFfffFFFfFFfE';

export const WALRUS = {
  publisher: env.SEAL_WALRUS_PUBLISHER || 'https://publisher.walrus-testnet.walrus.space',
  aggregator: env.SEAL_WALRUS_AGGREGATOR || 'https://aggregator.walrus-testnet.walrus.space',
};

/**
 * Arc's public RPC turns away default programmatic user agents, so Node sends ours. A browser sends its own, and a
 * page that sets one can fail the CORS preflight in some engines, so in a browser we set none.
 */
export function uaHeaders() {
  return typeof window === 'undefined' ? { 'User-Agent': UA } : {};
}

export const MIN_MAX_FEE = 20_000_000_000n; // Arc's base fee floor is 20 gwei.
export const MEMO_MAX_BYTES = 256;

export const memoAbi = [
  {
    type: 'function',
    name: 'memo',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'target', type: 'address' },
      { name: 'data', type: 'bytes' },
      { name: 'memoId', type: 'bytes32' },
      { name: 'memoData', type: 'bytes' },
    ],
    outputs: [],
  },
  {
    type: 'event',
    name: 'Memo',
    anonymous: false,
    inputs: [
      { name: 'sender', type: 'address', indexed: true },
      { name: 'target', type: 'address', indexed: true },
      { name: 'callDataHash', type: 'bytes32', indexed: false },
      { name: 'memoId', type: 'bytes32', indexed: true },
      { name: 'memo', type: 'bytes', indexed: false },
      { name: 'memoIndex', type: 'uint256', indexed: false },
    ],
  },
];

export const erc20Abi = parseAbi([
  'function transfer(address to, uint256 amount) returns (bool)',
  'event Transfer(address indexed from, address indexed to, uint256 value)',
]);

// Walrus blob ids are 32 bytes in URL-safe base64 without padding: 43 characters.
export const BLOB_ID_RE = /^[A-Za-z0-9_-]{43}$/;
// A Morse entry is named by its publication object id and entry number.
export const MORSE_RE = /^0x[0-9a-fA-F]{64}#[0-9]{1,9}$/;

/** SHA-256 through Web Crypto, so the same code runs in Node (18+) and in a browser. */
export async function sha256Hex(bytes) {
  const d = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', bytes));
  return `0x${Array.from(d, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

/** The memo a seal carries: which Walrus blob holds the document. No names, no amounts, nothing personal. */
export function encodeSealMemo({ blob, morse }) {
  if (!BLOB_ID_RE.test(blob ?? '')) throw new Error(`not a Walrus blob id: ${blob}`);
  if (morse !== undefined && !MORSE_RE.test(morse)) throw new Error(`not a Morse entry: ${morse}`);
  const body = morse === undefined ? { v: 1, t: 'seal', walrus: blob } : { v: 1, t: 'seal', walrus: blob, morse };
  const json = JSON.stringify(body);
  if (new TextEncoder().encode(json).length > MEMO_MAX_BYTES) throw new Error('memo over 256 bytes');
  return stringToHex(json);
}

/** On-chain bytes are untrusted: every field is checked, unknown keys are dropped, anything odd gives null. */
export function decodeSealMemo(hex) {
  if (typeof hex !== 'string' || !/^0x([0-9a-fA-F]{2})*$/.test(hex) || hex === '0x') return null;
  let o;
  try {
    o = JSON.parse(hexToString(hex));
  } catch {
    return null;
  }
  if (typeof o !== 'object' || o === null || o.v !== 1 || o.t !== 'seal') return null;
  if (!BLOB_ID_RE.test(o.walrus ?? '')) return null;
  if (o.morse !== undefined && !MORSE_RE.test(o.morse)) return null;
  return o.morse === undefined ? { walrus: o.walrus } : { walrus: o.walrus, morse: o.morse };
}

/** USDC has 6 decimals at its token interface; "0.01" becomes 10000n. Strings only, never floats. */
export function parseUsdc6(s) {
  if (typeof s !== 'string' || !/^\d{1,12}(\.\d{1,6})?$/.test(s)) throw new Error(`not a USDC amount: ${s}`);
  const [whole, frac = ''] = s.split('.');
  return BigInt(whole) * 1_000_000n + BigInt(frac.padEnd(6, '0'));
}

export function formatUsdc6(v) {
  const s = (v % 1_000_000n).toString().padStart(6, '0').replace(/0+$/, '');
  return `${v / 1_000_000n}${s ? `.${s}` : ''}`;
}

export function checkAddress(a, what) {
  if (!isAddress(a ?? '', { strict: false })) throw new Error(`${what} is not an address: ${a}`);
  return a;
}

export function arcClient() {
  return createPublicClient({
    chain: CHAIN,
    transport: http(ARC_RPC, { fetchOptions: { headers: uaHeaders() }, retryCount: 3 }),
  });
}

// A Sui object id: 32 bytes of hex.
export const SUI_OBJECT_RE = /^0x[0-9a-fA-F]{64}$/;

/**
 * Stores the bytes on Walrus. With an owner (a Sui address), the publisher sends the blob's Sui object to that
 * address, so the owner can register it as a Morse entry; such blobs are deletable, which Morse requires. An owner
 * who gets no object of their own back gets an error, so nothing is paid for a document Morse cannot take.
 */
export async function walrusPut(bytes, epochs, owner, fetchImpl = globalThis.fetch) {
  const q = new URLSearchParams({ epochs: String(epochs) });
  if (owner !== undefined) q.set('send_object_to', owner);
  const r = await fetchImpl(`${WALRUS.publisher}/v1/blobs?${q}`, {
    method: 'PUT',
    headers: uaHeaders(),
    body: bytes,
  });
  if (!r.ok) throw new Error(`Walrus publisher answered ${r.status}`);
  const j = await r.json();
  const blob = j.newlyCreated?.blobObject?.blobId ?? j.alreadyCertified?.blobId;
  if (!BLOB_ID_RE.test(blob ?? '')) throw new Error('Walrus publisher gave no blob id');
  const endEpoch = j.newlyCreated?.blobObject?.storage?.endEpoch ?? j.alreadyCertified?.endEpoch ?? null;
  if (owner === undefined) return { blob, endEpoch, blobObject: null };
  const object = j.newlyCreated?.blobObject?.id ?? j.alreadyCertified?.object;
  if (!SUI_OBJECT_RE.test(object ?? '')) throw new Error('Walrus publisher sent no Sui object for the blob; nothing paid');
  return { blob, endEpoch, blobObject: object.toLowerCase() };
}

export async function walrusGet(blob) {
  if (!BLOB_ID_RE.test(blob)) throw new Error(`not a Walrus blob id: ${blob}`);
  const r = await fetch(`${WALRUS.aggregator}/v1/blobs/${blob}`, { headers: uaHeaders() });
  if (!r.ok) throw new Error(`Walrus aggregator answered ${r.status} for ${blob}`);
  return new Uint8Array(await r.arrayBuffer());
}

// Walrus's public aggregators. A blob id is derived from the content, so a document stored on both networks has the
// same id on each; the demo documents are stored on mainnet (13 Dec 2026) as well as on testnet.
export const WALRUS_AGGREGATORS = Object.freeze({
  mainnet: 'https://aggregator.walrus-mainnet.walrus.space',
  testnet: 'https://aggregator.walrus-testnet.walrus.space',
});

/**
 * Where a document is read from, in order: Walrus mainnet, then Walrus testnet. SEAL_WALRUS_AGGREGATOR names the one
 * aggregator to read from instead, named after its network when it is one of the above, else after its host.
 */
export function walrusSourcesFor(e = env) {
  const known = (network) => ({ network, name: `Walrus ${network}`, url: WALRUS_AGGREGATORS[network] });
  const custom = e.SEAL_WALRUS_AGGREGATOR?.replace(/\/+$/, '');
  if (!custom) return [known('mainnet'), known('testnet')];
  const network = Object.keys(WALRUS_AGGREGATORS).find((n) => WALRUS_AGGREGATORS[n] === custom);
  if (network) return [known(network)];
  let host = custom;
  try {
    host = new URL(custom).host;
  } catch {}
  return [{ network: null, name: host, url: custom }];
}

/**
 * Fetches a blob from the first source that has it. Returns { bytes, source, notes }, where notes says why each
 * source before it was passed over; throws, naming each answer, when none has it. Each request is given up after
 * timeoutMs. The bytes are not trusted here: the caller hashes them against the seal on Arc.
 */
export async function walrusGetFirst(blob, sources = walrusSourcesFor(), { fetchImpl = globalThis.fetch, timeoutMs = 20_000 } = {}) {
  if (!BLOB_ID_RE.test(blob ?? '')) throw new Error(`not a Walrus blob id: ${blob}`);
  const notes = [];
  for (const source of sources) {
    try {
      const r = await fetchImpl(`${source.url}/v1/blobs/${blob}`, { headers: uaHeaders(), signal: AbortSignal.timeout(timeoutMs) });
      if (!r.ok) {
        notes.push(`${source.name} answered ${r.status}`);
        continue;
      }
      return { bytes: new Uint8Array(await r.arrayBuffer()), source, notes };
    } catch (e) {
      notes.push(
        e?.name === 'TimeoutError'
          ? `${source.name} did not answer within ${timeoutMs / 1000} s`
          : `${source.name} could not be reached (${e?.message ?? e})`,
      );
    }
  }
  throw new Error(notes.join('; ') || 'no Walrus aggregator to ask');
}
