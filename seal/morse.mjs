// Morse (morsecms.xyz) on Sui: the seal's document is a content entry there. The entry's public revision holds the
// Walrus blob, and the entry is named after the Arc payment, so each record points at the other. The demo documents
// are registered on Sui mainnet (13 Dec 2026) and, since 10 Dec, on Sui testnet; a check asks mainnet first.
// This file only reads, through Sui's public GraphQL endpoints, with no SDK, so the same code runs in Node and in a
// browser. Answers from Sui are untrusted: every field is checked before it is used.

const env = globalThis.process?.env ?? {};
export const SUI_GRAPHQL = env.SEAL_SUI_GRAPHQL || 'https://graphql.testnet.sui.io/graphql';
export const SUI_EXPLORER = 'https://suiscan.xyz/testnet';
// Morse's package on Sui testnet (its type origin, as morse-sdk 0.11's morseConfig gives it) and Walrus's Blob type.
export const MORSE_TYPE_ORIGIN = '0x191946c5dc1ea1b978e664d85455e81ef9bdd1d3dbb221fd48cf9008d46a00f0';
export const WALRUS_BLOB_TYPE = '0xd84704c17fc870b8764832c535aa6b11f21a95cd6f5bb38a9b07d2cf42220c66::blob::Blob';
// The "Memoline Seal" publication and the collection seals are registered in.
export const SEAL_PUBLICATION = '0x2dc98e423c492ce504414941cfbb25b952b3625eae645868e31c0f0633198760';
export const SEAL_COLLECTION = 'seals';

/**
 * Each Sui network Morse runs on, with what an answer from it must carry: Morse's type origin and Walrus's Blob
 * type differ between networks, so an object is only accepted with the types of the network it was read from.
 * The mainnet values are those of the objects the "Memoline Seal" publication holds there (read 13 Dec 2026).
 */
export const MORSE_NETWORKS = Object.freeze({
  mainnet: Object.freeze({
    name: 'mainnet',
    graphql: 'https://graphql.mainnet.sui.io/graphql',
    explorer: 'https://suiscan.xyz/mainnet',
    typeOrigin: '0x4fc7af5d1e19f96e5fab4e677948214eec35e238b252a106c7d5036dcebdcae2',
    blobType: '0xfdc88f7d7cf30afab2f82e8380d11ee8f70efb90e863d1de8616fae1bb09ea77::blob::Blob',
    publication: '0x928ca0f9a35be771411de7c1cb8926f9fc9904ce6c694cbe11dfe19b6b594db3',
  }),
  testnet: Object.freeze({
    name: 'testnet',
    graphql: 'https://graphql.testnet.sui.io/graphql',
    explorer: SUI_EXPLORER,
    typeOrigin: MORSE_TYPE_ORIGIN,
    blobType: WALRUS_BLOB_TYPE,
    publication: SEAL_PUBLICATION,
  }),
});

/**
 * The networks a check asks, in order: mainnet, then testnet. SEAL_SUI_GRAPHQL names one endpoint to ask instead,
 * read with testnet types unless SEAL_SUI_NETWORK says mainnet; SEAL_SUI_NETWORK alone asks that network only.
 */
export function morseNetworksFor(e = env) {
  const name = e.SEAL_SUI_NETWORK || undefined;
  if (name !== undefined && !Object.hasOwn(MORSE_NETWORKS, name))
    throw new Error(`SEAL_SUI_NETWORK must be mainnet or testnet, not "${name}"`);
  if (e.SEAL_SUI_GRAPHQL) return [{ ...MORSE_NETWORKS[name ?? 'testnet'], graphql: e.SEAL_SUI_GRAPHQL }];
  if (name) return [MORSE_NETWORKS[name]];
  return [MORSE_NETWORKS.mainnet, MORSE_NETWORKS.testnet];
}

const SUI_ID = /^0x[0-9a-f]{64}$/;
const PAGE_LIMIT = 20; // 50 entries a page: up to 1,000 entries are searched for a name

const Q_OBJECT = 'query($id: SuiAddress!) { object(address: $id) { asMoveObject { contents { type { repr } json } } } }';
const Q_FIELDS =
  'query($id: SuiAddress!, $after: String) { address(address: $id) { dynamicFields(first: 50, after: $after) { pageInfo { hasNextPage endCursor } nodes { name { type { repr } json } value { ... on MoveValue { type { repr } json } } } } } }';

/** The Morse entry name a seal is registered under. */
export function entryNameFor(txHash) {
  return `arc-testnet:${String(txHash).toLowerCase()}`;
}

/** Walrus keeps a blob id on Sui as a u256; its text form is the 32 little-endian bytes in URL-safe base64. */
export function blobIdFromU256(dec) {
  if (typeof dec !== 'string' || !/^\d{1,78}$/.test(dec)) throw new Error(`not a u256: ${dec}`);
  let n = BigInt(dec);
  if (n >= 1n << 256n) throw new Error('blob id above 2^256');
  const b = new Uint8Array(32);
  for (let i = 0; i < 32; i++) {
    b[i] = Number(n & 0xffn);
    n >>= 8n;
  }
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** One GraphQL request to Sui. Network failures and GraphQL errors throw: the caller reports "could not check". */
export async function suiGql(query, variables, fetchImpl = globalThis.fetch, url = SUI_GRAPHQL) {
  const r = await fetchImpl(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ query, variables }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!r.ok) throw new Error(`Sui GraphQL answered ${r.status}`);
  const j = await r.json();
  if (j.errors?.length) throw new Error(`Sui GraphQL: ${j.errors[0]?.message ?? 'error'}`);
  return j.data;
}

const mismatch = (reason, extra = {}) => ({ state: 'mismatch', reason, ...extra });
const contentsOf = (data) => data?.object?.asMoveObject?.contents ?? null;

function findEntry(nodes, { id, name }, typeOrigin) {
  for (const n of nodes ?? []) {
    if (n?.name?.type?.repr !== 'u64' || !/^\d+$/.test(String(n.name.json))) continue;
    const v = n.value;
    if (v?.type?.repr !== `${typeOrigin}::entry::Entry`) continue;
    const key = Number(n.name.json);
    if (id !== undefined ? key === id : v.json?.name === name) return { id: key, entry: v.json };
  }
  return null;
}

/**
 * Is this seal's document registered through Morse on one Sui network, and does the entry hold the same Walrus blob?
 * seal: { tx, walrus, morse?, publication? }: morse is "<publication>#<entry>" when the memo names the entry;
 * publication, where to look the payment up by name (default: Memoline's on that network).
 * gql asks that network; net is one of MORSE_NETWORKS (default testnet, where seals are registered).
 * Returns { state: 'ok' | 'absent' | 'mismatch', network, ... }, with missingObject when the network has no such
 * publication; throws when Sui cannot be read.
 */
export async function checkMorse(seal, gql = suiGql, net = MORSE_NETWORKS.testnet) {
  const [pubFromMemo, idFromMemo] = seal.morse ? seal.morse.toLowerCase().split('#') : [];
  const publicationId = pubFromMemo ?? seal.publication?.toLowerCase() ?? net.publication;
  const want = idFromMemo !== undefined ? { id: Number(idFromMemo) } : { name: entryNameFor(seal.tx) };
  const network = net.name;

  const pub = contentsOf(await gql(Q_OBJECT, { id: publicationId }));
  if (!pub) return mismatch(`no object ${publicationId} on Sui ${network}`, { publicationId, network, missingObject: true });
  if (pub.type?.repr !== `${net.typeOrigin}::publication::Publication`)
    return mismatch('the object is not a Morse publication', { publicationId, network });
  const col = (pub.json?.collections?.contents ?? []).find((c) => c?.key === SEAL_COLLECTION)?.value;
  const table = col?.entries?.id;
  const base = { publicationId, network, publicationName: String(pub.json?.name ?? '') };
  if (!SUI_ID.test(table ?? ''))
    return want.id !== undefined
      ? mismatch(`the publication has no "${SEAL_COLLECTION}" collection`, base)
      : { state: 'absent', ...base, hasCollection: false };

  let found = null;
  let after = null;
  for (let page = 0; page < PAGE_LIMIT && !found; page++) {
    const f = (await gql(Q_FIELDS, { id: table, after }))?.address?.dynamicFields;
    found = findEntry(f?.nodes, want, net.typeOrigin);
    if (!f?.pageInfo?.hasNextPage) break;
    after = f.pageInfo.endCursor;
  }
  if (!found)
    return want.id !== undefined
      ? mismatch(`the memo names entry ${want.id}, which is not in the collection`, base)
      : { state: 'absent', ...base, hasCollection: true };

  const { entry } = found;
  const head = entry.public_head;
  if (head === null || head === undefined || !/^\d+$/.test(String(head)))
    return mismatch('the entry has no public revision', base);
  const rev = entry.revisions?.[Number(head)];
  if (!rev || rev.encrypted !== false || rev.blob_ref?.['@variant'] !== 'Blob' || !SUI_ID.test(rev.blob_ref?.pos0 ?? ''))
    return mismatch('the public revision is not a plain Walrus blob', base);
  const blobObjectId = rev.blob_ref.pos0;

  const blob = contentsOf(await gql(Q_OBJECT, { id: blobObjectId }));
  if (!blob || blob.type?.repr !== net.blobType) return mismatch('the revision does not point to a Walrus blob', base);
  const b = blob.json ?? {};
  if (b.certified_epoch === null || b.certified_epoch === undefined) return mismatch('the Walrus blob was never certified', base);
  let blobId;
  try {
    blobId = blobIdFromU256(String(b.blob_id));
  } catch {
    return mismatch('the Walrus blob id is malformed', base);
  }
  const out = {
    ...base,
    entryId: found.id,
    entryName: String(entry.name ?? ''),
    contentType: String(rev.content_type ?? ''),
    blobObjectId,
    blobId,
    certifiedEpoch: Number(b.certified_epoch),
    endEpoch: Number(b.storage?.end_epoch),
  };
  if (blobId !== seal.walrus) return mismatch(`the entry holds another blob (${blobId}), not the one the payment names`, out);
  return { state: 'ok', ...out };
}

/**
 * The seal's Morse entry, asked of each network in turn (by default mainnet, then testnet). The first network that
 * gives a firm answer (the entry, or an entry that differs) decides; a network with no entry for the payment, no such
 * publication, or no answer at all is passed over, and notes says so. When no network is firm, the last soft answer
 * is returned; when none can be read, it throws, naming each.
 * Options: networks (default morseNetworksFor()), gqlFor(net) for a stand-in, fetchImpl for suiGql.
 */
export async function checkMorseAnywhere(seal, { networks = morseNetworksFor(), gqlFor, fetchImpl } = {}) {
  const gqlOf = gqlFor ?? ((net) => (query, variables) => suiGql(query, variables, fetchImpl, net.graphql));
  const notes = [];
  let soft = null;
  for (const net of networks) {
    let r;
    try {
      r = { ...(await checkMorse(seal, gqlOf(net), net)), network: net.name };
    } catch (e) {
      notes.push(`Sui ${net.name} could not be read (${e.message})`);
      continue;
    }
    if (r.state !== 'absent' && !r.missingObject) return { ...r, notes };
    soft = { r, at: notes.length };
    notes.push(r.state === 'absent' ? `Sui ${net.name} has no entry for this payment` : r.reason);
  }
  if (soft) return { ...soft.r, notes: notes.filter((_, i) => i !== soft.at) };
  throw new Error(notes.join('; ') || 'no Sui network to ask');
}

/**
 * What a registrar should do for a sealed payment: add an entry when none names it, nothing when one already holds
 * the same blob, and stop when one holds another blob. Running it again after a failure is always safe.
 */
export async function registrationStep(seal, gql = suiGql) {
  const found = await checkMorse(seal, gql);
  if (found.state === 'absent') return { action: 'register', found };
  if (found.state === 'ok') return { action: 'done', found };
  return { action: 'stop', reason: found.reason, found };
}
