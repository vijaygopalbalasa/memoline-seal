import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { SEAL_PUBLICATION, SUI_GRAPHQL, blobIdFromU256, checkMorse, entryNameFor, registrationStep, suiGql } from './morse.mjs';

const fx = (name) => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8'));
const PUB = fx('morse-publication.json');
const ENTRIES = fx('morse-entries.json');
const BLOB = fx('morse-blob.json');
const TX = '0x64aefd1b3c7093dbba5d68be297044de644e92a99a94a396ab9a06615c1e98f3';
const WALRUS = '5gfTeInYUh6b6bJIYd8Ss5fd5Vy9EMLj8bQj9fzvda4';
const BLOB_OBJECT = '0xb001ac8c0eeb33c4346577f8ed05bf26611573450e5965bac76836f383ca8bfc';
const TABLE = '0xb57c3010ed60fae6676a8e3815f3ddb390a73c4407591ab1a5229459c8446d18';

const clone = (o) => JSON.parse(JSON.stringify(o));

/** A stand-in for Sui GraphQL that answers from the recorded responses, keyed by the object asked for. */
function fakeGql({ pub = PUB, entries = ENTRIES, blob = BLOB } = {}) {
  const asked = [];
  const gql = async (query, vars) => {
    asked.push(vars.id);
    if (vars.id === SEAL_PUBLICATION) return pub.data;
    if (vars.id === TABLE) return entries.data;
    if (vars.id === BLOB_OBJECT) return blob.data;
    return { object: null, address: null };
  };
  return { gql, asked };
}

test('a Walrus blob id stored on Sui as a u256 reads back as its URL-safe base64 form', () => {
  assert.equal(blobIdFromU256(BLOB.data.object.asMoveObject.contents.json.blob_id), WALRUS);
  assert.equal(blobIdFromU256('0'), 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA');
  assert.throws(() => blobIdFromU256((1n << 256n).toString()));
  assert.throws(() => blobIdFromU256('-1'));
  assert.throws(() => blobIdFromU256('12ab'));
});

test('the entry for a seal is named after its Arc transaction, in lower case', () => {
  assert.equal(entryNameFor(TX.toUpperCase().replace('0X', '0x')), `arc-testnet:${TX}`);
});

test('the recorded demo seal is registered through Morse and points to the same Walrus blob', async () => {
  const { gql } = fakeGql();
  const r = await checkMorse({ tx: TX, walrus: WALRUS }, gql);
  assert.equal(r.state, 'ok');
  assert.equal(r.publicationId, SEAL_PUBLICATION);
  assert.equal(r.publicationName, 'Memoline Seal');
  assert.equal(r.entryId, 0);
  assert.equal(r.entryName, `arc-testnet:${TX}`);
  assert.equal(r.blobObjectId, BLOB_OBJECT);
  assert.equal(r.certifiedEpoch, 607);
  assert.equal(r.endEpoch, 660);
});

test('a seal with no entry named for it is reported absent, not as a failure', async () => {
  const { gql } = fakeGql();
  const other = `0x${'ab'.repeat(32)}`;
  const r = await checkMorse({ tx: other, walrus: WALRUS }, gql);
  assert.equal(r.state, 'absent');
});

test('an entry whose blob is another document is a mismatch', async () => {
  const blob = clone(BLOB);
  blob.data.object.asMoveObject.contents.json.blob_id = '1';
  const { gql } = fakeGql({ blob });
  const r = await checkMorse({ tx: TX, walrus: WALRUS }, gql);
  assert.equal(r.state, 'mismatch');
  assert.match(r.reason, /another blob/);
});

test('an object that is not a Morse publication, or a blob that is not a certified Walrus blob, is a mismatch', async () => {
  const pub = clone(PUB);
  pub.data.object.asMoveObject.contents.type.repr = '0x2::coin::Coin';
  assert.equal((await checkMorse({ tx: TX, walrus: WALRUS }, fakeGql({ pub }).gql)).state, 'mismatch');

  const blob = clone(BLOB);
  blob.data.object.asMoveObject.contents.type.repr = '0x2::object::Fake';
  assert.equal((await checkMorse({ tx: TX, walrus: WALRUS }, fakeGql({ blob }).gql)).state, 'mismatch');

  const uncertified = clone(BLOB);
  uncertified.data.object.asMoveObject.contents.json.certified_epoch = null;
  assert.equal((await checkMorse({ tx: TX, walrus: WALRUS }, fakeGql({ blob: uncertified }).gql)).state, 'mismatch');
});

test('the entry named in the memo is looked up by number, and a missing one is a mismatch', async () => {
  const { gql } = fakeGql();
  const ok = await checkMorse({ tx: `0x${'cd'.repeat(32)}`, walrus: WALRUS, morse: `${SEAL_PUBLICATION}#0` }, gql);
  assert.equal(ok.state, 'ok');
  const gone = await checkMorse({ tx: TX, walrus: WALRUS, morse: `${SEAL_PUBLICATION}#7` }, gql);
  assert.equal(gone.state, 'mismatch');
});

test('a draft-only or encrypted revision is not taken as the public document', async () => {
  const entries = clone(ENTRIES);
  const e = entries.data.address.dynamicFields.nodes[0].value.json;
  e.public_head = null;
  assert.equal((await checkMorse({ tx: TX, walrus: WALRUS }, fakeGql({ entries }).gql)).state, 'mismatch');
  const enc = clone(ENTRIES);
  enc.data.address.dynamicFields.nodes[0].value.json.revisions[0].encrypted = true;
  assert.equal((await checkMorse({ tx: TX, walrus: WALRUS }, fakeGql({ entries: enc }).gql)).state, 'mismatch');
});

test('when Sui cannot be read, the check throws, so the page can say "could not check"', async () => {
  const down = async () => {
    throw new Error('fetch failed');
  };
  await assert.rejects(checkMorse({ tx: TX, walrus: WALRUS }, down), /fetch failed/);
});

test('a Sui GraphQL request is one POST of the query and variables, with a time limit', async () => {
  let seen;
  const fetchImpl = async (url, init) => {
    seen = { url, init };
    return { ok: true, json: async () => ({ data: { chainIdentifier: '4c78adac' } }) };
  };
  const data = await suiGql('{ chainIdentifier }', { a: 1 }, fetchImpl);
  assert.deepEqual(data, { chainIdentifier: '4c78adac' });
  assert.equal(seen.url, SUI_GRAPHQL);
  assert.equal(seen.init.method, 'POST');
  assert.deepEqual(JSON.parse(seen.init.body), { query: '{ chainIdentifier }', variables: { a: 1 } });
  assert.ok(seen.init.signal instanceof AbortSignal, 'a hung endpoint must not hang the check');
});

test('a refused or failed Sui GraphQL request throws instead of answering', async () => {
  const status = async () => ({ ok: false, status: 503, json: async () => ({}) });
  await assert.rejects(suiGql('{ x }', {}, status), /503/);
  const errors = async () => ({ ok: true, json: async () => ({ errors: [{ message: 'bad query' }] }) });
  await assert.rejects(suiGql('{ x }', {}, errors), /bad query/);
});

test('a seal can be looked up in a publication other than Memoline\'s', async () => {
  const asked = [];
  const gql = async (q, vars) => {
    asked.push(vars.id);
    return { object: null, address: null };
  };
  const other = `0x${'ef'.repeat(32)}`;
  const r = await checkMorse({ tx: TX, walrus: WALRUS, publication: other }, gql);
  assert.equal(asked[0], other);
  assert.equal(r.state, 'mismatch');
});

test('registration adds an entry only when none names the payment, and stops on a mismatch', async () => {
  const absent = await registrationStep({ tx: `0x${'ab'.repeat(32)}`, walrus: WALRUS }, fakeGql().gql);
  assert.equal(absent.action, 'register');
  const done = await registrationStep({ tx: TX, walrus: WALRUS }, fakeGql().gql);
  assert.equal(done.action, 'done');
  assert.equal(done.found.entryId, 0);
  const blob = clone(BLOB);
  blob.data.object.asMoveObject.contents.json.blob_id = '1';
  const stop = await registrationStep({ tx: TX, walrus: WALRUS }, fakeGql({ blob }).gql);
  assert.equal(stop.action, 'stop');
  assert.match(stop.reason, /another blob/);
});

test('registration says whether the publication still needs its seals collection', async () => {
  const fresh = clone(PUB);
  fresh.data.object.asMoveObject.contents.json.collections.contents = [];
  const r = await registrationStep({ tx: TX, walrus: WALRUS }, fakeGql({ pub: fresh }).gql);
  assert.equal(r.action, 'register');
  assert.equal(r.found.hasCollection, false);
  const existing = await registrationStep({ tx: `0x${'ab'.repeat(32)}`, walrus: WALRUS }, fakeGql().gql);
  assert.equal(existing.found.hasCollection, true);
});
