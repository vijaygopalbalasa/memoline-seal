#!/usr/bin/env node
// Check a seal from its transaction hash alone: read the payment on Arc, fetch the document from Walrus, re-hash it.
// The document is read from Walrus mainnet first, then Walrus testnet. It also prints the document's Morse entry on
// Sui (mainnet first), a second record that never changes the verdict or the exit code.
// Each line says which network answered, and why any network before it was passed over.
//   node seal/verify.mjs 0x<tx hash> [--out books.csv]   save the sealed document
//   node seal/verify.mjs 0x<tx hash> --file received.csv  is this copy (say, from an email) the one that was paid for?
// Exit codes: 0 matched; 1 not matched, not a seal or not found; 2 usage; 3 could not check (network or storage).
import { readFileSync, writeFileSync } from 'node:fs';
import { EXPLORER, arcClient, formatUsdc6, walrusGetFirst } from './lib.mjs';
import { documentMatches, readSeal } from './verify-core.mjs';
import { checkMorseAnywhere } from './morse.mjs';

const [hash, flag, path, ...rest] = process.argv.slice(2);
const flagOk = flag === undefined || (['--out', '--file'].includes(flag) && path);
if (!/^0x[0-9a-fA-F]{64}$/.test(hash ?? '') || !flagOk || rest.length > 0) {
  console.error('usage: node seal/verify.mjs 0x<transaction hash> [--out file | --file copy]');
  process.exit(2);
}
// Read the copy first: a file that is not there is a usage mistake, not a verdict on the seal.
const copy = flag === '--file' ? readFileSync(path) : null;

function stop(code, line) {
  console.log(`\n${line}`);
  process.exit(code);
}

// 1. The payment, on Arc.
let seal;
try {
  const pub = arcClient();
  const [tx, receipt] = await Promise.all([pub.getTransaction({ hash }), pub.getTransactionReceipt({ hash })]);
  seal = readSeal(tx, receipt);
  const block = await pub.getBlock({ blockNumber: receipt.blockNumber });
  const when = new Date(Number(block.timestamp) * 1000).toISOString().replace('.000Z', 'Z');
  console.log(`payment   ${formatUsdc6(seal.amount6)} USDC from ${seal.payer} to ${seal.payee}, on Arc testnet`);
  console.log(`          block ${receipt.blockNumber} at ${when}  ${EXPLORER}/tx/${hash}`);
  console.log(`seal      sha-256 ${seal.memoId}`);
  console.log(`document  Walrus blob ${seal.walrus}`);
} catch (e) {
  if (e.name === 'NotASealError') stop(1, `NOT A SEAL: ${e.message}`);
  if (e.name === 'TransactionNotFoundError' || e.name === 'TransactionReceiptNotFoundError')
    stop(1, `NOT FOUND: Arc testnet has no mined transaction ${hash}`);
  stop(3, `COULD NOT CHECK: Arc could not be read (${e.shortMessage ?? e.message})`);
}

// 2. The Morse entry, on Sui. Names on Sui are untrusted, so control characters are not printed.
const printable = (v) => String(v).replace(/[\u0000-\u001f\u007f-\u009f]/g, '?');
const passedOver = (notes) => {
  for (const n of notes ?? []) console.log(`          (${printable(n)})`);
};
try {
  const m = await checkMorseAnywhere({ tx: hash, walrus: seal.walrus, morse: seal.morse });
  if (m.state === 'ok')
    console.log(
      `morse     entry ${m.entryId} "${printable(m.entryName)}" in ${printable(m.publicationName)} ${m.publicationId} on Sui ${m.network}, same blob`,
    );
  else if (m.state === 'absent') console.log('morse     no entry names this payment');
  else console.log(`morse     DIFFERS on Sui ${m.network}: ${printable(m.reason)}`);
  passedOver(m.notes);
} catch (e) {
  console.log(`morse     could not read Sui (${printable(e.message)})`);
}

// 3. The document, from Walrus. If it cannot be fetched, the seal on Arc still checks a copy the reader holds.
let doc = null;
let from = 'Walrus';
try {
  const got = await walrusGetFirst(seal.walrus);
  doc = got.bytes;
  from = got.source.name;
  console.log(`walrus    fetched from ${from}  ${got.source.url}/v1/blobs/${seal.walrus}`);
  passedOver(got.notes);
} catch (e) {
  console.log(`\nCOULD NOT FETCH the document from Walrus (${printable(e.message)}).`);
  if (!copy)
    stop(3, 'COULD NOT CHECK: the payment is a seal, but its document could not be fetched. Pass --file <copy> to check a copy you hold.');
}
if (doc) {
  if (!(await documentMatches(seal, doc)))
    stop(1, `NOT MATCHED: the ${doc.length}-byte document on ${from} does not hash to the seal.`);
  if (flag === '--out') writeFileSync(path, doc);
  console.log(`\nMATCHED: the ${doc.length}-byte document on ${from} is exactly the one this payment sealed.`);
}

// 4. The reader's copy, against the hash on Arc.
if (copy) {
  if (!(await documentMatches(seal, copy))) {
    const at = doc ? copy.findIndex((b, i) => b !== doc[i]) : -1;
    const line = at < 0 ? null : copy.subarray(0, at).toString().split('\n').length;
    stop(1, `NOT MATCHED: ${path} differs from the sealed document${line ? ` from line ${line}` : ''}.`);
  }
  console.log(`MATCHED: ${path} is the sealed document, byte for byte${doc ? '' : ' (checked against the hash on Arc)'}.`);
}
