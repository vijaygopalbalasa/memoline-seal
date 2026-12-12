import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  MORSE_NETWORKS,
  SEAL_PUBLICATION,
  SUI_GRAPHQL,
  blobIdFromU256,
  checkMorse,
  checkMorseAnywhere,
  entryNameFor,
  morseNetworksFor,
  registrationStep,
  suiGql,
} from './morse.mjs';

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

// ---- Sui mainnet (13 Dec 2026): the same two documents, registered in Morse on mainnet ----
const MPUB = fx('morse-mainnet-publication.json');
const MENTRIES = fx('morse-mainnet-entries.json');
const MBLOB = fx('morse-mainnet-blob.json');
const M_PUBLICATION = '0x928ca0f9a35be771411de7c1cb8926f9fc9904ce6c694cbe11dfe19b6b594db3';
const M_TABLE = '0x44be0d4839cbab0b866df7bbd025699c768925e4780848438fb3a5a50329832c';
const M_BLOB_OBJECT = '0x0f24d2f8f737c0c4cf4f486b2abf48629affec6fee9ff2f576c493d27e53f62f';

/** A stand-in for Sui mainnet's GraphQL, answering from the responses recorded on 13 Dec. */
function fakeMainnet({ pub = MPUB, entries = MENTRIES, blob = MBLOB } = {}) {
  const asked = [];
  const gql = async (query, vars) => {
    asked.push(vars.id);
    if (vars.id === M_PUBLICATION) return pub.data;
    if (vars.id === M_TABLE) return entries.data;
    if (vars.id === M_BLOB_OBJECT) return blob.data;
    return { object: null, address: null };
  };
  return { gql, asked };
}
const unreachable = async () => {
  throw new Error('fetch failed');
};
const bothNetworks = (mainnet, testnet) => ({
  networks: [MORSE_NETWORKS.mainnet, MORSE_NETWORKS.testnet],
  gqlFor: (net) => (net.name === 'mainnet' ? mainnet : testnet),
});

test('each network pins its own GraphQL endpoint, Morse package, Walrus Blob type and publication', () => {
  const m = MORSE_NETWORKS.mainnet;
  assert.equal(m.graphql, 'https://graphql.mainnet.sui.io/graphql');
  assert.equal(m.typeOrigin, '0x4fc7af5d1e19f96e5fab4e677948214eec35e238b252a106c7d5036dcebdcae2');
  assert.equal(m.blobType, '0xfdc88f7d7cf30afab2f82e8380d11ee8f70efb90e863d1de8616fae1bb09ea77::blob::Blob');
  assert.equal(m.publication, M_PUBLICATION);
  assert.equal(m.explorer, 'https://suiscan.xyz/mainnet');
  const t = MORSE_NETWORKS.testnet;
  assert.equal(t.graphql, 'https://graphql.testnet.sui.io/graphql');
  assert.equal(t.publication, SEAL_PUBLICATION);
  assert.notEqual(t.typeOrigin, m.typeOrigin);
  assert.notEqual(t.blobType, m.blobType);
});

test('the demo seal is found on Sui mainnet first: entry 0, the same blob, stored to Walrus epoch 71', async () => {
  const t = fakeGql();
  const r = await checkMorseAnywhere({ tx: TX, walrus: WALRUS }, bothNetworks(fakeMainnet().gql, t.gql));
  assert.equal(r.state, 'ok');
  assert.equal(r.network, 'mainnet');
  assert.equal(r.publicationId, M_PUBLICATION);
  assert.equal(r.publicationName, 'Memoline Seal');
  assert.equal(r.entryId, 0);
  assert.equal(r.entryName, `arc-testnet:${TX}`);
  assert.equal(r.blobObjectId, M_BLOB_OBJECT);
  assert.equal(r.blobId, WALRUS);
  assert.equal(r.certifiedEpoch, 45);
  assert.equal(r.endEpoch, 71);
  assert.deepEqual(r.notes, []);
  assert.equal(t.asked.length, 0, 'testnet is not asked when mainnet answers');
});

test('mainnet is read with mainnet types only: testnet-typed objects at mainnet ids are refused', async () => {
  const pub = clone(MPUB);
  pub.data.object.asMoveObject.contents.type.repr = PUB.data.object.asMoveObject.contents.type.repr;
  const r1 = await checkMorse({ tx: TX, walrus: WALRUS }, fakeMainnet({ pub }).gql, MORSE_NETWORKS.mainnet);
  assert.equal(r1.state, 'mismatch');
  assert.match(r1.reason, /not a Morse publication/);

  const blob = clone(MBLOB);
  blob.data.object.asMoveObject.contents.type.repr = BLOB.data.object.asMoveObject.contents.type.repr;
  const r2 = await checkMorse({ tx: TX, walrus: WALRUS }, fakeMainnet({ blob }).gql, MORSE_NETWORKS.mainnet);
  assert.equal(r2.state, 'mismatch');
  assert.match(r2.reason, /does not point to a Walrus blob/);
});

test('a publication a network does not have is marked missing, and the reason names the network', async () => {
  const none = async () => ({ object: null, address: null });
  const r = await checkMorse({ tx: TX, walrus: WALRUS }, none, MORSE_NETWORKS.mainnet);
  assert.equal(r.state, 'mismatch');
  assert.equal(r.missingObject, true);
  assert.match(r.reason, /on Sui mainnet/);
});

test('when mainnet has no entry for the payment, the testnet entry answers, labelled testnet', async () => {
  const entries = clone(MENTRIES);
  entries.data.address.dynamicFields.nodes = [];
  const r = await checkMorseAnywhere({ tx: TX, walrus: WALRUS }, bothNetworks(fakeMainnet({ entries }).gql, fakeGql().gql));
  assert.equal(r.state, 'ok');
  assert.equal(r.network, 'testnet');
  assert.equal(r.certifiedEpoch, 607);
  assert.equal(r.notes.length, 1);
  assert.match(r.notes[0], /mainnet/);
  assert.match(r.notes[0], /no entry/);
});

test('when Sui mainnet cannot be read, testnet answers and the note says why', async () => {
  const r = await checkMorseAnywhere({ tx: TX, walrus: WALRUS }, bothNetworks(unreachable, fakeGql().gql));
  assert.equal(r.state, 'ok');
  assert.equal(r.network, 'testnet');
  assert.match(r.notes.join(' '), /mainnet could not be read \(fetch failed\)/);
});

test('a mainnet entry that holds another blob is reported as it is, and testnet is not asked', async () => {
  const blob = clone(MBLOB);
  blob.data.object.asMoveObject.contents.json.blob_id = '1';
  const t = fakeGql();
  const r = await checkMorseAnywhere({ tx: TX, walrus: WALRUS }, bothNetworks(fakeMainnet({ blob }).gql, t.gql));
  assert.equal(r.state, 'mismatch');
  assert.equal(r.network, 'mainnet');
  assert.match(r.reason, /another blob/);
  assert.equal(t.asked.length, 0);
});

test('a publication that neither network has is a mismatch, with what mainnet answered kept', async () => {
  const other = `0x${'ef'.repeat(32)}`;
  const r = await checkMorseAnywhere({ tx: TX, walrus: WALRUS, publication: other }, bothNetworks(fakeMainnet().gql, fakeGql().gql));
  assert.equal(r.state, 'mismatch');
  assert.equal(r.network, 'testnet');
  assert.match(r.notes.join(' '), /mainnet/);
});

test('when neither network can be read, the lookup throws and names both', async () => {
  await assert.rejects(checkMorseAnywhere({ tx: TX, walrus: WALRUS }, bothNetworks(unreachable, unreachable)), /mainnet.*testnet/s);
});

test('an explicit SEAL_SUI_GRAPHQL means that endpoint alone, with testnet types unless SEAL_SUI_NETWORK says mainnet', () => {
  assert.deepEqual(morseNetworksFor({}).map((n) => n.name), ['mainnet', 'testnet']);
  const one = morseNetworksFor({ SEAL_SUI_GRAPHQL: 'http://127.0.0.1:9' });
  assert.equal(one.length, 1);
  assert.equal(one[0].name, 'testnet');
  assert.equal(one[0].graphql, 'http://127.0.0.1:9');
  assert.equal(one[0].typeOrigin, MORSE_NETWORKS.testnet.typeOrigin);
  const main = morseNetworksFor({ SEAL_SUI_GRAPHQL: 'http://x', SEAL_SUI_NETWORK: 'mainnet' });
  assert.equal(main[0].typeOrigin, MORSE_NETWORKS.mainnet.typeOrigin);
  assert.throws(() => morseNetworksFor({ SEAL_SUI_GRAPHQL: 'http://x', SEAL_SUI_NETWORK: 'devnet' }), /SEAL_SUI_NETWORK/);
});

test('by default each network is asked at its own GraphQL endpoint', async () => {
  const urls = [];
  const answers = { [M_PUBLICATION]: MPUB, [M_TABLE]: MENTRIES, [M_BLOB_OBJECT]: MBLOB };
  const fetchImpl = async (url, init) => {
    urls.push(url);
    const { variables } = JSON.parse(init.body);
    return { ok: true, json: async () => answers[variables.id] ?? { data: { object: null, address: null } } };
  };
  const r = await checkMorseAnywhere({ tx: TX, walrus: WALRUS }, { networks: morseNetworksFor({}), fetchImpl });
  assert.equal(r.state, 'ok');
  assert.equal(r.network, 'mainnet');
  assert.ok(urls.length >= 3 && urls.every((u) => u === MORSE_NETWORKS.mainnet.graphql), urls.join(' '));
});
