import assert from 'node:assert/strict';
import { test } from 'node:test';
import { encodeAbiParameters, encodeEventTopics, encodeFunctionData, keccak256, stringToHex } from 'viem';
import {
  MEMO,
  SYSTEM_EMITTER,
  USDC,
  decodeSealMemo,
  encodeSealMemo,
  erc20Abi,
  formatUsdc6,
  memoAbi,
  parseUsdc6,
  sha256Hex,
} from './lib.mjs';
import { documentMatches, readSeal } from './verify-core.mjs';

const PAYER = '0x1111111111111111111111111111111111111111';
const PAYEE = '0x2222222222222222222222222222222222222222';
const BLOB = 'LOif8JgZCHLNOD3MfQbiMjYwRk1FV1pAzGsEzStWbPY';
const DOC = new TextEncoder().encode('date,direction,counterparty,amount\n2026-11-03,out,0x2222,12.50\n');

async function sealedPayment({ doc = DOC, amount6 = 10_000n, memoFrom = MEMO, hashOf, emitterValue, memo } = {}) {
  const data = encodeFunctionData({ abi: erc20Abi, functionName: 'transfer', args: [PAYEE, amount6] });
  const memoId = await sha256Hex(doc);
  const memoData = memo ?? encodeSealMemo({ blob: BLOB });
  const input = encodeFunctionData({ abi: memoAbi, functionName: 'memo', args: [USDC, data, memoId, memoData] });
  const memoLog = {
    address: memoFrom,
    topics: encodeEventTopics({ abi: memoAbi, eventName: 'Memo', args: { sender: PAYER, target: USDC, memoId } }),
    data: encodeAbiParameters(
      [{ type: 'bytes32' }, { type: 'bytes' }, { type: 'uint256' }],
      [hashOf ?? keccak256(data), memoData, 7n],
    ),
  };
  const transferTopics = encodeEventTopics({ abi: erc20Abi, eventName: 'Transfer', args: { from: PAYER, to: PAYEE } });
  const emitterLog = {
    address: SYSTEM_EMITTER,
    topics: transferTopics,
    data: encodeAbiParameters([{ type: 'uint256' }], [emitterValue ?? amount6 * 10n ** 12n]),
  };
  // The USDC contract's own 6-decimal log for the same move: present on Arc, and must not be counted.
  const tokenLog = { address: USDC, topics: transferTopics, data: encodeAbiParameters([{ type: 'uint256' }], [amount6]) };
  const tx = { from: PAYER, to: MEMO, input };
  const receipt = {
    status: 'success',
    blockNumber: 123n,
    transactionHash: `0x${'ab'.repeat(32)}`,
    logs: [memoLog, emitterLog, tokenLog],
  };
  return { tx, receipt, memoId };
}

test('a sealed payment reads back its payer, payee, amount and blob', async () => {
  const { tx, receipt, memoId } = await sealedPayment();
  const s = readSeal(tx, receipt);
  assert.equal(s.payer, PAYER);
  assert.equal(s.payee.toLowerCase(), PAYEE);
  assert.equal(s.amount6, 10_000n);
  assert.equal(s.walrus, BLOB);
  assert.equal(s.memoId, memoId);
});

test('the document matches only byte for byte', async () => {
  const { tx, receipt } = await sealedPayment();
  const s = readSeal(tx, receipt);
  assert.equal(await documentMatches(s, DOC), true);
  const changed = DOC.slice();
  changed[changed.length - 3] ^= 1; // 12.50 becomes 12.40
  assert.equal(await documentMatches(s, changed), false);
});

test('a Memo event logged by another contract is refused', async () => {
  const { tx, receipt } = await sealedPayment({ memoFrom: '0x3333333333333333333333333333333333333333' });
  assert.throws(() => readSeal(tx, receipt), /one Memo event/);
});

test('a transaction to another contract is refused', async () => {
  const { tx, receipt } = await sealedPayment();
  assert.throws(() => readSeal({ ...tx, to: '0x3333333333333333333333333333333333333333' }, receipt), /Memo contract/);
});

test('an event that hashes a different call is refused', async () => {
  const { tx, receipt } = await sealedPayment({ hashOf: keccak256('0x1234') });
  assert.throws(() => readSeal(tx, receipt), /different call/);
});

test('the money must move once, in the emitter log, for the full amount', async () => {
  const { tx, receipt } = await sealedPayment({ emitterValue: 10_000n }); // 6-decimal value where 18 belong
  assert.throws(() => readSeal(tx, receipt), /single USDC movement/);
  const only6 = await sealedPayment();
  only6.receipt.logs = only6.receipt.logs.filter((l) => l.address !== SYSTEM_EMITTER);
  assert.throws(() => readSeal(only6.tx, only6.receipt), /single USDC movement/);
});

test('a reverted transaction seals nothing', async () => {
  const { tx, receipt } = await sealedPayment();
  assert.throws(() => readSeal(tx, { ...receipt, status: 'reverted' }), /reverted/);
});

test('a memo that is not a seal is refused', async () => {
  const { tx, receipt } = await sealedPayment({ memo: stringToHex('{"v":1,"t":"po","run":"r1"}') });
  assert.throws(() => readSeal(tx, receipt), /Walrus blob/);
});

test('seal memos round-trip and junk decodes to null', async () => {
  assert.deepEqual(decodeSealMemo(encodeSealMemo({ blob: BLOB })), { walrus: BLOB });
  const morse = `0x${'a'.repeat(64)}#3`;
  assert.deepEqual(decodeSealMemo(encodeSealMemo({ blob: BLOB, morse })), { walrus: BLOB, morse });
  assert.equal(decodeSealMemo(stringToHex('not json')), null);
  assert.equal(decodeSealMemo(stringToHex(JSON.stringify({ v: 1, t: 'seal', walrus: 'short' }))), null);
  assert.equal(decodeSealMemo('0x'), null);
  assert.deepEqual(decodeSealMemo(stringToHex(JSON.stringify({ v: 1, t: 'seal', walrus: BLOB, extra: 'x' }))), {
    walrus: BLOB,
  });
  assert.throws(() => encodeSealMemo({ blob: 'not-a-blob' }), /blob id/);
});

test('USDC amounts parse from strings only, to 6 decimals', async () => {
  assert.equal(parseUsdc6('0.01'), 10_000n);
  assert.equal(parseUsdc6('12'), 12_000_000n);
  assert.equal(formatUsdc6(10_000n), '0.01');
  assert.equal(formatUsdc6(12_000_000n), '12');
  for (const bad of ['1e3', '-1', '0.0000001', '', '1,5', ' 1']) assert.throws(() => parseUsdc6(bad), /USDC amount/);
});

test('a real seal recorded on Arc testnet (block 76406879) reads back and matches its document', async () => {
  const { readFileSync } = await import('node:fs');
  const f = JSON.parse(readFileSync(new URL('./fixtures/testnet-seal-76406879.json', import.meta.url), 'utf8'));
  const s = readSeal(f.tx, { ...f.receipt, blockNumber: BigInt(f.receipt.blockNumber) });
  assert.equal(s.payer.toLowerCase(), '0xbdf3063dd91d29dd49b52a357768a8736a08fb20');
  assert.equal(s.amount6, 10_000n);
  assert.equal(s.walrus, 'oXwVdl3pMqhsvuV_u1Oh5Pz_4m5H5BRRm8tYJTgbGb4');
  assert.equal(await documentMatches(s, new TextEncoder().encode('memoline seal end-to-end test\nwhen,2026-12-09\n')), true);
});

test('every refusal is a NotASealError, so a reader can tell "not a seal" from "could not check"', async () => {
  const { tx, receipt } = await sealedPayment();
  const notSeal = { name: 'NotASealError' };
  assert.throws(() => readSeal(tx, { ...receipt, status: 'reverted' }), notSeal);
  assert.throws(() => readSeal({ ...tx, to: '0x3333333333333333333333333333333333333333' }, receipt), notSeal);
  assert.throws(() => readSeal({ ...tx, input: '0xdeadbeef' }, receipt), notSeal);
  const junk = await sealedPayment({ memo: stringToHex('{"v":1,"t":"po","run":"r1"}') });
  assert.throws(() => readSeal(junk.tx, junk.receipt), notSeal);
});

test('no User-Agent header is set in a browser, where it can break the CORS preflight', async () => {
  const { uaHeaders } = await import('./lib.mjs');
  assert.deepEqual(uaHeaders(), { 'User-Agent': 'memoline-seal/0.1' });
  globalThis.window = {};
  try {
    assert.deepEqual(uaHeaders(), {});
  } finally {
    delete globalThis.window;
  }
});

test('verify says COULD NOT CHECK, exit 3, when Arc cannot be reached', async () => {
  const { spawnSync } = await import('node:child_process');
  const hash = '0x64aefd1b3c7093dbba5d68be297044de644e92a99a94a396ab9a06615c1e98f3';
  const { fileURLToPath } = await import('node:url');
  const r = spawnSync(process.execPath, [fileURLToPath(new URL('./verify.mjs', import.meta.url)), hash], {
    env: { ...process.env, SEAL_ARC_RPC: 'http://127.0.0.1:9' },
    encoding: 'utf8',
    timeout: 60_000,
  });
  assert.equal(r.status, 3, r.stdout + r.stderr);
  assert.match(r.stdout, /COULD NOT CHECK/);
  assert.doesNotMatch(r.stdout, /NOT A SEAL/);
});

const OWNER = `0x${'aa'.repeat(32)}`;
const OBJECT = `0x${'b0'.repeat(32)}`;
const answer = (body) => async (url, init) => {
  answer.last = { url, init };
  return { ok: true, json: async () => body };
};

test('a blob stored for Morse is sent, as a Sui object, to the owner who will register it', async () => {
  const { walrusPut } = await import('./lib.mjs');
  const fetchImpl = answer({ newlyCreated: { blobObject: { id: OBJECT, blobId: BLOB, storage: { endEpoch: 640 } } } });
  const r = await walrusPut(DOC, 30, OWNER, fetchImpl);
  const q = new URL(answer.last.url).searchParams;
  assert.equal(answer.last.init.method, 'PUT');
  assert.equal(q.get('epochs'), '30');
  assert.equal(q.get('send_object_to'), OWNER);
  assert.equal(q.get('permanent'), null, 'Morse only takes deletable blobs');
  assert.deepEqual(r, { blob: BLOB, endEpoch: 640, blobObject: OBJECT });
});

test('an owner who gets no Sui object of their own back is stopped before anything is paid', async () => {
  const { walrusPut } = await import('./lib.mjs');
  const someoneElses = answer({ alreadyCertified: { blobId: BLOB, endEpoch: 659, event: { txDigest: 'x', eventSeq: '0' } } });
  await assert.rejects(walrusPut(DOC, 30, OWNER, someoneElses), /no Sui object/);
  const malformed = answer({ newlyCreated: { blobObject: { id: '0x12', blobId: BLOB } } });
  await assert.rejects(walrusPut(DOC, 30, OWNER, malformed), /no Sui object/);
  const owned = answer({ alreadyCertified: { blobId: BLOB, endEpoch: 659, object: OBJECT } });
  assert.equal((await walrusPut(DOC, 30, OWNER, owned)).blobObject, OBJECT);
});

test('without an owner the upload is as before and names no object', async () => {
  const { walrusPut } = await import('./lib.mjs');
  const r = await walrusPut(DOC, 5, undefined, answer({ alreadyCertified: { blobId: BLOB, endEpoch: 659 } }));
  assert.equal(new URL(answer.last.url).searchParams.get('send_object_to'), null);
  assert.deepEqual(r, { blob: BLOB, endEpoch: 659, blobObject: null });
});

test('seal refuses a --sui-owner that is not a Sui address, before reading any file', async () => {
  const { spawnSync } = await import('node:child_process');
  const { fileURLToPath } = await import('node:url');
  const r = spawnSync(
    process.execPath,
    [fileURLToPath(new URL('./seal.mjs', import.meta.url)), '--file', 'no-such-file', '--to', PAYEE, '--amount', '0.01', '--key', 'no-such-key', '--sui-owner', '0x1234'],
    { encoding: 'utf8', timeout: 30_000 },
  );
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /--sui-owner/);
});

// ---- Walrus mainnet (13 Dec 2026): a document is read from Walrus mainnet first, then Walrus testnet ----
const MAINNET_AGG = 'https://aggregator.walrus-mainnet.walrus.space';
const TESTNET_AGG = 'https://aggregator.walrus-testnet.walrus.space';
const bytesAnswer = (b) => ({ ok: true, status: 200, arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) });
const statusAnswer = (status) => ({ ok: false, status, arrayBuffer: async () => new ArrayBuffer(0) });

test('a document is read from Walrus mainnet first, then Walrus testnet', async () => {
  const { walrusSourcesFor } = await import('./lib.mjs');
  assert.deepEqual(walrusSourcesFor({}), [
    { network: 'mainnet', name: 'Walrus mainnet', url: MAINNET_AGG },
    { network: 'testnet', name: 'Walrus testnet', url: TESTNET_AGG },
  ]);
});

test('SEAL_WALRUS_AGGREGATOR names the one aggregator to read from, named by its network or its host', async () => {
  const { walrusSourcesFor } = await import('./lib.mjs');
  assert.deepEqual(walrusSourcesFor({ SEAL_WALRUS_AGGREGATOR: `${MAINNET_AGG}/` }), [
    { network: 'mainnet', name: 'Walrus mainnet', url: MAINNET_AGG },
  ]);
  assert.deepEqual(walrusSourcesFor({ SEAL_WALRUS_AGGREGATOR: 'http://127.0.0.1:9' }), [
    { network: null, name: '127.0.0.1:9', url: 'http://127.0.0.1:9' },
  ]);
});

test('the first aggregator that has the document answers, so testnet is not asked when mainnet has it', async () => {
  const { walrusGetFirst, walrusSourcesFor } = await import('./lib.mjs');
  const asked = [];
  const fetchImpl = async (url, init) => {
    asked.push(url);
    assert.ok(init.signal instanceof AbortSignal, 'a hung aggregator must not hang the check');
    return bytesAnswer(DOC);
  };
  const r = await walrusGetFirst(BLOB, walrusSourcesFor({}), { fetchImpl });
  assert.deepEqual(asked, [`${MAINNET_AGG}/v1/blobs/${BLOB}`]);
  assert.equal(r.source.network, 'mainnet');
  assert.deepEqual(r.bytes, new Uint8Array(DOC));
  assert.deepEqual(r.notes, []);
});

test('an aggregator without the document, or out of reach, is passed over, and the note says why', async () => {
  const { walrusGetFirst, walrusSourcesFor } = await import('./lib.mjs');
  const missing = async (url) => (url.startsWith(MAINNET_AGG) ? statusAnswer(404) : bytesAnswer(DOC));
  const r1 = await walrusGetFirst(BLOB, walrusSourcesFor({}), { fetchImpl: missing });
  assert.equal(r1.source.network, 'testnet');
  assert.deepEqual(r1.notes, ['Walrus mainnet answered 404']);
  const down = async (url) => {
    if (url.startsWith(MAINNET_AGG)) throw new Error('fetch failed');
    return bytesAnswer(DOC);
  };
  const r2 = await walrusGetFirst(BLOB, walrusSourcesFor({}), { fetchImpl: down });
  assert.equal(r2.source.network, 'testnet');
  assert.deepEqual(r2.notes, ['Walrus mainnet could not be reached (fetch failed)']);
});

test('when no aggregator has the document, the error names each answer', async () => {
  const { walrusGetFirst, walrusSourcesFor } = await import('./lib.mjs');
  const fetchImpl = async (url) => {
    if (url.startsWith(MAINNET_AGG)) throw new Error('fetch failed');
    return statusAnswer(404);
  };
  await assert.rejects(
    walrusGetFirst(BLOB, walrusSourcesFor({}), { fetchImpl }),
    /^Error: Walrus mainnet could not be reached \(fetch failed\); Walrus testnet answered 404$/,
  );
});

test('a malformed blob id is refused before any aggregator is asked', async () => {
  const { walrusGetFirst, walrusSourcesFor } = await import('./lib.mjs');
  let asked = 0;
  const fetchImpl = async () => {
    asked++;
    return bytesAnswer(DOC);
  };
  await assert.rejects(walrusGetFirst('../../v1/blobs', walrusSourcesFor({}), { fetchImpl }), /not a Walrus blob id/);
  assert.equal(asked, 0);
});

test('an aggregator that does not answer in time is given up on, and the note says how long it was given', async () => {
  const { walrusGetFirst, walrusSourcesFor } = await import('./lib.mjs');
  const silent = (url, init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason)));
  const t0 = Date.now();
  await assert.rejects(
    walrusGetFirst(BLOB, walrusSourcesFor({}).slice(0, 1), { fetchImpl: silent, timeoutMs: 50 }),
    /Walrus mainnet did not answer within 0\.05 s/,
  );
  assert.ok(Date.now() - t0 < 5_000);
});
