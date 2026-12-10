#!/usr/bin/env node
// Seal a document: store it on Walrus, read it back, then pay `--to` in USDC on Arc through the Memo contract with
// memoId = SHA-256 of the document and a memo naming the Walrus blob. Prints the transaction to share.
//   node seal/seal.mjs --file books.csv --to 0xBookkeeper --amount 0.01 --key path/to/key [--epochs 30] [--since BLOCK]
//     [--sui-owner 0x<Sui address>]   also send the blob's Sui object to that address, to register it in Morse after
// Before paying it looks for an earlier seal of the same document by the same payer, from --since or else over the
// last 50,000 blocks (about 7 hours on Arc), and pays nothing if it finds one.
import { readFileSync, writeFileSync } from 'node:fs';
import { encodeFunctionData, encodeEventTopics, createWalletClient, http } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import {
  ARC_RPC,
  CHAIN,
  EXPLORER,
  MEMO,
  MIN_MAX_FEE,
  SUI_OBJECT_RE,
  USDC,
  WALRUS,
  arcClient,
  checkAddress,
  encodeSealMemo,
  erc20Abi,
  formatUsdc6,
  memoAbi,
  parseUsdc6,
  sha256Hex,
  uaHeaders,
  walrusGet,
  walrusPut,
} from './lib.mjs';
import { documentMatches, readSeal } from './verify-core.mjs';

const USAGE =
  'usage: node seal/seal.mjs --file <document> --to <payee 0x...> --amount <USDC, e.g. 0.30> --key <testnet key file>' +
  ' [--epochs 1-53] [--since <block>] [--sui-owner <Sui address 0x + 64 hex, to register the document in Morse>]';

function args() {
  const a = process.argv.slice(2);
  const o = {};
  const known = new Set(['file', 'to', 'amount', 'key', 'epochs', 'since', 'sui-owner']);
  for (let i = 0; i < a.length; i += 2) {
    const k = a[i]?.startsWith('--') ? a[i].slice(2) : null;
    if (!k || !known.has(k) || a[i + 1] === undefined) return null;
    o[k] = a[i + 1];
  }
  for (const k of ['file', 'to', 'amount', 'key']) if (!o[k]) return null;
  if (o.since !== undefined && !/^\d{1,12}$/.test(o.since)) return null;
  if (o['sui-owner'] !== undefined && !SUI_OBJECT_RE.test(o['sui-owner'])) return null;
  return o;
}

const o = args();
if (!o) {
  console.error(USAGE);
  process.exit(2);
}
const doc = readFileSync(o.file);
const memoId = await sha256Hex(doc);
const payee = checkAddress(o.to, '--to');
const amount6 = parseUsdc6(o.amount);
const epochs = Number(o.epochs ?? 30);
if (!Number.isInteger(epochs) || epochs < 1 || epochs > 53) throw new Error('--epochs must be 1 to 53');
// The key file is read here and never printed or written anywhere, not even in an error.
let account;
try {
  account = privateKeyToAccount(readFileSync(o.key, 'utf8').trim());
} catch {
  console.error(`${o.key} does not hold a private key (0x and 64 hex digits).`);
  process.exit(2);
}
const pub = arcClient();

console.log(`document  ${o.file} (${doc.length} bytes)`);
console.log(`sha-256   ${memoId}`);
console.log(`payer     ${account.address}`);
console.log(`payee     ${payee}  ${formatUsdc6(amount6)} USDC`);

// Never seal the same document twice from the same payer: look for an earlier seal first.
const head = await pub.getBlockNumber();
const topics = encodeEventTopics({ abi: memoAbi, eventName: 'Memo', args: { sender: account.address, target: USDC, memoId } });
// Pages shrink when the RPC says a range is too large; the look-back covers --since (default: the last 50,000 blocks).
const since = o.since !== undefined ? BigInt(o.since) : head > 50_000n ? head - 50_000n : 0n;
let span = 10_000n;
for (let to = head; to >= since; ) {
  const from = to - span + 1n > since ? to - span + 1n : since;
  let logs;
  try {
    logs = await pub.request({
      method: 'eth_getLogs',
      params: [{ address: MEMO, topics, fromBlock: `0x${from.toString(16)}`, toBlock: `0x${to.toString(16)}` }],
    });
  } catch (e) {
    if (span > 250n && /range|too large|limit/i.test(`${e.details ?? e.message}`)) {
      span /= 2n;
      continue;
    }
    throw e;
  }
  if (logs.length > 0) {
    console.log(`\nalready sealed by this payer in ${logs[0].transactionHash}; nothing sent.`);
    process.exit(0);
  }
  if (from === since) break;
  to = from - 1n;
}

const suiOwner = o['sui-owner']?.toLowerCase();
const { blob, endEpoch, blobObject } = await walrusPut(doc, epochs, suiOwner);
console.log(`walrus    ${blob} (stored to epoch ${endEpoch ?? '?'})`);
if (blobObject) console.log(`walrus    blob object ${blobObject}, sent to ${suiOwner}`);
const back = await walrusGet(blob);
if ((await sha256Hex(back)) !== memoId) throw new Error('Walrus returned different bytes; nothing paid');
console.log('walrus    read back, same bytes');

const data = encodeFunctionData({ abi: erc20Abi, functionName: 'transfer', args: [payee, amount6] });
const memoData = encodeSealMemo({ blob });
const call = { address: MEMO, abi: memoAbi, functionName: 'memo', args: [USDC, data, memoId, memoData] };

// Pre-flight from the payer: the whole call must succeed before anything is signed.
const { request } = await pub.simulateContract({ ...call, account });
const fees = await pub.estimateFeesPerGas();
const maxFeePerGas = fees.maxFeePerGas > MIN_MAX_FEE ? fees.maxFeePerGas : MIN_MAX_FEE;
const gas = await pub.estimateContractGas({ ...call, account });
const balance = await pub.getBalance({ address: account.address });
const need = amount6 * 10n ** 12n + gas * maxFeePerGas;
if (balance < need) throw new Error(`payer holds ${balance} wei of USDC; needs ${need}`);

const wallet = createWalletClient({
  account,
  chain: CHAIN,
  transport: http(ARC_RPC, { fetchOptions: { headers: uaHeaders() } }),
});
const hash = await wallet.writeContract({ ...request, gas: (gas * 12n) / 10n, maxFeePerGas });
console.log(`sent      ${hash}`);
const receipt = await pub.waitForTransactionReceipt({ hash, timeout: 120_000 });
const tx = await pub.getTransaction({ hash });
const seal = readSeal(tx, receipt);
if (!(await documentMatches(seal, doc))) throw new Error('the sealed hash does not match the document');

const proof = {
  network: 'arc-testnet',
  tx: hash,
  block: receipt.blockNumber.toString(),
  payer: seal.payer,
  payee: seal.payee,
  usdc: formatUsdc6(seal.amount6),
  sha256: memoId,
  walrus: blob,
  ...(blobObject ? { suiOwner, walrusObject: blobObject } : {}),
  explorer: `${EXPLORER}/tx/${hash}`,
  document: `${WALRUS.aggregator}/v1/blobs/${blob}`,
};
writeFileSync(`${o.file}.seal.json`, `${JSON.stringify(proof, null, 2)}\n`);
console.log(`\nsealed in block ${proof.block}`);
console.log(`check it: node seal/verify.mjs ${hash}`);
console.log(`explorer: ${proof.explorer}`);
if (blobObject) console.log(`morse:    node morse/register.mjs --seal ${JSON.stringify(`${o.file}.seal.json`)} --sui-key <key of ${suiOwner}> ...`);
