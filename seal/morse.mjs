// Morse (morsecms.xyz) on Sui testnet: the seal's document is a content entry there. The entry's public revision
// holds the Walrus blob, and the entry is named after the Arc payment, so each record points at the other.
// This file only reads, through Sui's public GraphQL endpoint, with no SDK, so the same code runs in Node and in
// a browser. Answers from Sui are untrusted: every field is checked before it is used.

const env = globalThis.process?.env ?? {};
export const SUI_GRAPHQL = env.SEAL_SUI_GRAPHQL || 'https://graphql.testnet.sui.io/graphql';
export const SUI_EXPLORER = 'https://suiscan.xyz/testnet';
// Morse's package on Sui testnet (its type origin, as morse-sdk 0.11's morseConfig gives it) and Walrus's Blob type.
export const MORSE_TYPE_ORIGIN = '0x191946c5dc1ea1b978e664d85455e81ef9bdd1d3dbb221fd48cf9008d46a00f0';
export const WALRUS_BLOB_TYPE = '0xd84704c17fc870b8764832c535aa6b11f21a95cd6f5bb38a9b07d2cf42220c66::blob::Blob';
// The "Memoline Seal" publication and the collection seals are registered in.
export const SEAL_PUBLICATION = '0x2dc98e423c492ce504414941cfbb25b952b3625eae645868e31c0f0633198760';
export const SEAL_COLLECTION = 'seals';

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
export async function suiGql(query, variables, fetchImpl = globalThis.fetch) {
  const r = await fetchImpl(SUI_GRAPHQL, {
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

function findEntry(nodes, { id, name }) {
  for (const n of nodes ?? []) {
    if (n?.name?.type?.repr !== 'u64' || !/^\d+$/.test(String(n.name.json))) continue;
    const v = n.value;
    if (v?.type?.repr !== `${MORSE_TYPE_ORIGIN}::entry::Entry`) continue;
    const key = Number(n.name.json);
    if (id !== undefined ? key === id : v.json?.name === name) return { id: key, entry: v.json };
  }
  return null;
}

/**
 * Is this seal's document registered through Morse, and does the entry hold the same Walrus blob?
 * seal: { tx, walrus, morse?, publication? }: morse is "<publication>#<entry>" when the memo names the entry;
 * publication, where to look the payment up by name (default: Memoline's).
 * Returns { state: 'ok' | 'absent' | 'mismatch', ... }; throws when Sui cannot be read.
 */
export async function checkMorse(seal, gql = suiGql) {
  const [pubFromMemo, idFromMemo] = seal.morse ? seal.morse.toLowerCase().split('#') : [];
  const publicationId = pubFromMemo ?? seal.publication?.toLowerCase() ?? SEAL_PUBLICATION;
  const want = idFromMemo !== undefined ? { id: Number(idFromMemo) } : { name: entryNameFor(seal.tx) };

  const pub = contentsOf(await gql(Q_OBJECT, { id: publicationId }));
  if (!pub) return mismatch(`no object ${publicationId} on Sui testnet`, { publicationId });
  if (pub.type?.repr !== `${MORSE_TYPE_ORIGIN}::publication::Publication`)
    return mismatch('the object is not a Morse publication', { publicationId });
  const col = (pub.json?.collections?.contents ?? []).find((c) => c?.key === SEAL_COLLECTION)?.value;
  const table = col?.entries?.id;
  const base = { publicationId, publicationName: String(pub.json?.name ?? '') };
  if (!SUI_ID.test(table ?? ''))
    return want.id !== undefined
      ? mismatch(`the publication has no "${SEAL_COLLECTION}" collection`, base)
      : { state: 'absent', ...base, hasCollection: false };

  let found = null;
  let after = null;
  for (let page = 0; page < PAGE_LIMIT && !found; page++) {
    const f = (await gql(Q_FIELDS, { id: table, after }))?.address?.dynamicFields;
    found = findEntry(f?.nodes, want);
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
  if (!blob || blob.type?.repr !== WALRUS_BLOB_TYPE) return mismatch('the revision does not point to a Walrus blob', base);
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
 * What a registrar should do for a sealed payment: add an entry when none names it, nothing when one already holds
 * the same blob, and stop when one holds another blob. Running it again after a failure is always safe.
 */
export async function registrationStep(seal, gql = suiGql) {
  const found = await checkMorse(seal, gql);
  if (found.state === 'absent') return { action: 'register', found };
  if (found.state === 'ok') return { action: 'done', found };
  return { action: 'stop', reason: found.reason, found };
}
