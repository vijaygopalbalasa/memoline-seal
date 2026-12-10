#!/usr/bin/env node
// Register a sealed document in Morse (morsecms.xyz) on Sui testnet: one entry, named after the Arc payment, whose
// public revision is the document's Walrus blob. Run it after `seal/seal.mjs --sui-owner`, with that owner's Sui key.
// It only adds. A payment whose entry already holds the same blob is left alone; one whose entry holds another blob
// stops. So it is safe to run again after any failure.
//   node morse/register.mjs --seal books.csv.seal.json --sui-key sui.key --publication 0x... --publisher-cap 0x...
//   node morse/register.mjs --seal books.csv.seal.json --sui-key sui.key --slug my-books [--name "My books"]
// This process holds the Sui key only; the Arc key stays with seal.mjs. The key is never printed or written.
import { readFileSync, writeFileSync } from 'node:fs';
import { SuiGrpcClient } from '@mysten/sui/grpc';
import { KeypairAdapter, addEntry, createCollection, createPublication, morseConfig } from '@arcadiasystems/morse-sdk';
import { SEAL_COLLECTION, entryNameFor, registrationStep } from '../seal/morse.mjs';

const SUI_ID = /^0x[0-9a-fA-F]{64}$/;
const USAGE =
  'usage: node morse/register.mjs --seal <document>.seal.json --sui-key <Sui key file>' +
  ' (--publication <0x...> --publisher-cap <0x...> | --slug <new publication slug> [--name <its name>])' +
  ' [--content-type <type>]';

function args() {
  const a = process.argv.slice(2);
  const o = {};
  const known = new Set(['seal', 'sui-key', 'publication', 'publisher-cap', 'slug', 'name', 'content-type']);
  for (let i = 0; i < a.length; i += 2) {
    const k = a[i]?.startsWith('--') ? a[i].slice(2) : null;
    if (!k || !known.has(k) || a[i + 1] === undefined) return null;
    o[k] = a[i + 1];
  }
  if (!o.seal || !o['sui-key']) return null;
  const existing = SUI_ID.test(o.publication ?? '') && SUI_ID.test(o['publisher-cap'] ?? '') && !o.slug;
  const fresh = /^[a-z0-9-]{1,64}$/.test(o.slug ?? '') && !o.publication && !o['publisher-cap'];
  return existing || fresh ? o : null;
}

function stop(code, line) {
  console.error(line);
  process.exit(code);
}

const o = args();
if (!o) stop(2, USAGE);
const proof = JSON.parse(readFileSync(o.seal, 'utf8'));
if (!SUI_ID.test(proof.tx ?? '') || typeof proof.walrus !== 'string') stop(2, `${o.seal} is not a seal; run seal/seal.mjs first`);
if (!SUI_ID.test(proof.walrusObject ?? '')) stop(2, `${o.seal} names no blob object: seal with --sui-owner <your Sui address>`);
let key = '';
try {
  key = readFileSync(o['sui-key'], 'utf8').trim();
} catch {}
if (!key.startsWith('suiprivkey')) stop(2, `${o['sui-key']} does not hold a Sui private key (suiprivkey...)`);

const config = morseConfig({ network: 'testnet' });
const adapter = KeypairAdapter.fromSecretKey(key, new SuiGrpcClient({ network: 'testnet', baseUrl: config.rpcUrl }));
if (proof.suiOwner && adapter.address.toLowerCase() !== proof.suiOwner.toLowerCase())
  stop(2, `the key is for ${adapter.address}, but the blob object was sent to ${proof.suiOwner}`);

const types = { csv: 'text/csv', json: 'application/json', pdf: 'application/pdf', txt: 'text/plain', md: 'text/markdown' };
const ext = o.seal.replace(/\.seal\.json$/, '').split('.').pop().toLowerCase();
const contentType = o['content-type'] ?? types[ext] ?? 'application/octet-stream';

let publicationId = o.publication?.toLowerCase();
let publisherCapId = o['publisher-cap']?.toLowerCase();
const seal = () => ({ tx: proof.tx, walrus: proof.walrus, publication: publicationId });
let step;
if (!publicationId) {
  const name = o.name ?? 'Memoline Seal';
  const p = await createPublication(adapter, config, { name, slug: o.slug });
  ({ publicationId, publisherCapId } = p);
  console.log(`publication ${publicationId} "${name}" (${o.slug}), tx ${p.digest}`);
  console.log(`publisher cap ${publisherCapId}; next time pass --publication and --publisher-cap`);
  step = { action: 'register', found: { hasCollection: false } }; // a new publication has nothing in it yet
} else {
  step = await registrationStep(seal());
}
if (step.action === 'stop') stop(1, `STOPPED: ${step.reason}`);

let entryTx = proof.morse?.entryTx;
if (step.action === 'register') {
  if (!step.found.hasCollection) {
    const c = await createCollection(adapter, config, { publicationId, publisherCapId, name: SEAL_COLLECTION, storageMode: 'blob' });
    console.log(`collection ${SEAL_COLLECTION}, tx ${c.digest}`);
  }
  const name = entryNameFor(proof.tx);
  const e = await addEntry(adapter, config, {
    publicationId,
    publisherCapId,
    collectionName: SEAL_COLLECTION,
    name,
    blobObjectId: proof.walrusObject,
    contentType,
  });
  entryTx = e.digest;
  console.log(`entry ${e.entryId} "${name}", tx ${e.digest}`);
  // Read it back the way a verifier does; the GraphQL index can trail the chain by a few seconds.
  for (let i = 0; i < 6; i++) {
    step = await registrationStep(seal());
    if (step.action === 'done') break;
    await new Promise((r) => setTimeout(r, 2500));
  }
  if (step.action !== 'done') stop(1, `the new entry did not read back as the same blob (${step.action}); run this again`);
} else {
  console.log(`already registered: entry ${step.found.entryId} holds the same blob; nothing sent`);
}

const f = step.found;
proof.morse = { publicationId, entryId: f.entryId, entryName: f.entryName, ...(entryTx ? { entryTx } : {}) };
writeFileSync(o.seal, `${JSON.stringify(proof, null, 2)}\n`);
console.log(`morse     entry ${f.entryId} in ${f.publicationName} ${publicationId}, same blob as the Arc memo`);
console.log(`check it: node seal/verify.mjs ${proof.tx}`);
