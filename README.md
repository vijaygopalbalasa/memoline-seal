# Memoline Seal

**Books that travel with the payment.** A business stores its books on Walrus and pays for them in USDC on Arc, with a
payment that carries the books' fingerprint; Morse on Sui names an entry after that payment. Anyone who has the
payment's transaction hash can fetch the books and check, byte for byte, that they are the ones that were paid for.

Built for the Arc + Walrus challenge, December 2026, by [Memoline](https://memolinepay.com), a non-custodial USDC back
office on Arc.

## Check it in two minutes

1. **In your browser:** open [the live check](https://vijaygopalbalasa.github.io/memoline-seal/seal/?tx=0x64aefd1b3c7093dbba5d68be297044de644e92a99a94a396ab9a06615c1e98f3). It reads the payment from Arc testnet, fetches the
   books from Walrus mainnet, re-hashes them on your machine and finds their Morse entry on Sui mainnet: five green
   steps, then **Matched**. A second seal covers
   [the same books with the bookkeeper's fee in them](https://vijaygopalbalasa.github.io/memoline-seal/seal/?tx=0x19bb3b01e56e49ff704baf17417834bfae5591530ebb40c7f0234e2afcb40cba).
2. **Without our code,** with Morse's own CLI on mainnet:

   ```sh
   npx @arcadiasystems/morse-cli --network mainnet entry read 0 -P 0x928ca0f9a35be771411de7c1cb8926f9fc9904ce6c694cbe11dfe19b6b594db3 -C seals --out books.csv
   shasum -a 256 books.csv        # 1d815298…8edc: the memoId of the Arc payment
   ```
3. **The demo video** (72 s): [watch it](https://vijaygopalbalasa.github.io/memoline-seal/media/memoline-seal-demo.mp4). It was
   recorded on 10 Dec, before the mainnet copies existed, so it shows the Walrus and Sui testnet copies.

| What | Where | Network |
|---|---|---|
| The payment, carrying the books' SHA-256 and their Walrus blob id | Arc, through Arc's Memo contract | testnet |
| The books: two CSV files, 1,900 and 2,423 bytes | Walrus | mainnet, to epoch 71; testnet too |
| An entry named after each payment, holding the same blob | Morse, on Sui | mainnet; testnet too |

The demo payments are on Arc testnet, and Memoline itself, the back office that wrote these books from Arc payments,
runs on Arc mainnet at [memolinepay.com](https://memolinepay.com).

What is new here:
- **The payment is the proof.** The bookkeeper's fee carries the books' SHA-256 as its `memoId`, through Arc's own
  Memo contract: no second transaction, and no contract of ours.
- **Each record points at the others.** The memo on Arc names the Walrus blob, the hash finds the payment, and the
  Morse entry on Sui is named after the payment.
- **Strict about money.** USDC is counted once, from Arc's system Transfer log, and sealing the same books twice pays
  nothing the second time.
- **A held copy outlives storage.** If Walrus stops returning the books, a copy you hold is still checked against the
  hash on Arc.

## The problem

A business closes its month and emails the books to its bookkeeper, its auditor or a lender. The file can be changed
on the way, or later, and nobody can prove which version was handed over. Arc's own sample of an agent that pays
keeps its purchase journal in a local file, "easy to inspect, but not tamper-evident"
([Arc blog, 23 Nov 2026](https://www.arc.io/blog/give-your-staff-an-ai-agent-that-pays-inside-your-rules)).

## How a seal works

1. The document goes to **Walrus**, which returns a blob id. The tool reads the blob back and checks it before any
   money moves.
2. The business pays (here, the bookkeeper's fee) in **USDC on Arc** through Arc's Memo contract,
   `0x5294E9927c3306DcBaDb03fe70b92e01cCede505`:
   - the payment's `memoId` is the document's SHA-256;
   - its memo is `{"v":1,"t":"seal","walrus":"<blob id>"}`, with no names and no amounts.
3. **Verify** needs only the transaction hash. It:
   - reads the payment from Arc;
   - checks that the Memo event, the call and the money agree;
   - fetches the blob from Walrus;
   - re-hashes it.

   One changed byte, and the check fails.
4. **Morse** ([morsecms.xyz](https://morsecms.xyz)) keeps the document as content on Sui. It is an entry in the
   publication *Memoline Seal* on Sui mainnet (`0x928ca0f9a35be771411de7c1cb8926f9fc9904ce6c694cbe11dfe19b6b594db3`, collection `seals`), which verify asks first. The same
   entries are in the publication of that name on Sui testnet (`0x2dc98e423c492ce504414941cfbb25b952b3625eae645868e31c0f0633198760`):
   - the entry is named after the payment, `arc-testnet:<tx hash>`;
   - its public revision is the same Walrus blob, stored on Walrus mainnet to epoch 71 (about a year; a mainnet epoch
     is two weeks). The blob ids are the same on both networks, so the memos on Arc name the mainnet copies too.

   The memo on Arc names the blob; the entry on Sui names the payment. Verify finds the entry through Sui's public
   GraphQL service and checks that it holds the same blob. Morse is a second record of the document: whatever Sui
   answers, or fails to answer, the verdict stands on Arc and Walrus.

Arc moves and timestamps the money; Walrus keeps the document, which is too large for a chain; Morse gives it a
named, versioned place on Sui. The fingerprint ties them, so the proof is carried by the payment itself.

The USDC is counted once. On Arc every native USDC move logs a `Transfer` from the system emitter
`0xffff…fffe` (18 decimals), and the USDC contract logs a second one (6 decimals). Verify reads the emitter's log only
and requires exactly one movement of the full amount, so the second log is never counted twice.

## Run the checks yourself

```sh
npm install
npm test                       # 53 checks, including a real Arc testnet receipt and recorded Sui answers
node seal/verify.mjs 0x64aefd1b3c7093dbba5d68be297044de644e92a99a94a396ab9a06615c1e98f3
```

`verify` reads the payment from Arc testnet, fetches the document from Walrus mainnet, finds entry 0 in the mainnet
publication and prints `MATCHED`. If mainnet does not answer, it asks testnet and says so.

That transaction is the demo:
- A small business (a test wallet) paid three contractors with invoice references LS-1041 to LS-1043.
- Memoline turned those payments into a day of books: `seal/fixtures/lumen-studio-books-2026-12-09.csv`.
- The bookkeeper's 0.30 USDC fee then sealed those books, in block 76407407 on Arc testnet.

Check a copy you received:

```sh
node seal/verify.mjs 0x64aefd1b3c7093dbba5d68be297044de644e92a99a94a396ab9a06615c1e98f3 --file seal/fixtures/lumen-studio-books-2026-12-09.csv
```

That prints `MATCHED`. Change one amount in a copy of that file and check the copy: `NOT MATCHED … from line 2`.

### With Morse's own CLI

```sh
npx @arcadiasystems/morse-cli --network mainnet entry get 0 -P 0x928ca0f9a35be771411de7c1cb8926f9fc9904ce6c694cbe11dfe19b6b594db3 -C seals
npx @arcadiasystems/morse-cli --network mainnet entry read 0 -P 0x928ca0f9a35be771411de7c1cb8926f9fc9904ce6c694cbe11dfe19b6b594db3 -C seals --out books.csv
shasum -a 256 books.csv        # 1d815298…8edc: the memoId of the Arc payment
```

`entry read` fetches the blob from Walrus storage nodes and checks it against the blob's record on Sui before it
writes a byte. The testnet copies answer the same commands with `--network testnet -P 0x2dc98e423c492ce504414941cfbb25b952b3625eae645868e31c0f0633198760`.

Entry 1 is a second seal, made end to end with the commands under "Seal your own": payment
`0x19bb3b01e56e49ff704baf17417834bfae5591530ebb40c7f0234e2afcb40cba`. Its document,
`seal/fixtures/lumen-studio-books-2026-12-09-with-fee.csv`, is the same books with the bookkeeper's fee in them: the
fourth line is the payment that sealed the first books, memoId and all.

`verify` exits with 0 when everything matched, and with 1 for not matched, not a seal or no such transaction. It
exits with 2 for a usage mistake, and with 3 when it could not check because Arc or Walrus did not answer. If
Walrus no longer returns the document (say, its storage epochs ran out), a copy you hold is still checked against
the hash on Arc.

**In a browser:** open [the live check page](https://vijaygopalbalasa.github.io/memoline-seal/seal/?tx=0x64aefd1b3c7093dbba5d68be297044de644e92a99a94a396ab9a06615c1e98f3), which this repository serves through GitHub Pages. To run
the page yourself:
1. Serve the folder, for example with `python3 -m http.server -d seal 8765`.
2. Open `http://localhost:8765/?tx=0x64aefd1b3c7093dbba5d68be297044de644e92a99a94a396ab9a06615c1e98f3`.

The page runs the same checks against Arc's public RPC, the Walrus mainnet aggregator and Sui's mainnet GraphQL
service, with nothing in between.

## Seal your own (testnet)

```sh
node seal/seal.mjs --file books.csv --to 0x<payee> --amount 0.30 --key path/to/testnet.key --epochs 30 \
  --sui-owner 0x<your Sui address>
(cd morse && npm install)
node morse/register.mjs --seal books.csv.seal.json --sui-key path/to/sui.key --slug <a new slug>
```

The key file holds a testnet private key and is read, never printed. The payer needs a little testnet USDC (Arc's
gas is USDC): https://faucet.circle.com.

Before paying, the tool does three things:
- it simulates the whole call from the payer;
- it sets the fee to at least Arc's 20 gwei floor;
- it looks for an earlier seal of the same document by the same payer, and pays nothing if it finds one. By
  default it looks back 50,000 blocks, about 7 hours on Arc. To look further, pass `--since <block>`.

With `--sui-owner`, the Walrus publisher sends the blob's Sui object to your address, which Morse needs. If no
object of your own comes back, the tool pays nothing.

`morse/register.mjs` then registers the document, after the payment, because the entry is named after it:
- On the first run, `--slug` creates your publication and prints its id and publisher cap. After that, pass
  `--publication` and `--publisher-cap`.
- It adds a `seals` collection if needed, then the entry, and reads the entry back the way verify does.
- It holds only the Sui key, which pays the Sui gas (https://faucet.sui.io). The Arc key stays with `seal.mjs`.
- It looks before it writes. An entry that already holds the blob is left alone, and one that holds another blob
  stops it, so it is safe to run again.

`SEAL_ARC_RPC`, `SEAL_WALRUS_PUBLISHER`, `SEAL_WALRUS_AGGREGATOR` and `SEAL_SUI_GRAPHQL` point the tools at other
endpoints; each named endpoint is the only one asked. `SEAL_SUI_GRAPHQL` is read with testnet types unless
`SEAL_SUI_NETWORK=mainnet`.

## Limits

- The sealing tools run on testnet only. Uploads go through the public Walrus testnet publisher. With `--sui-owner`
  the blob's Sui object is yours; without it the publisher keeps it. Either way the blob is stored for the epochs you
  choose (one epoch is a day on testnet). Integrity does not depend on it, because the hash is on Arc; availability
  does. The two demo documents are also on Walrus mainnet (above), stored from a Sui mainnet address with Morse's own
  CLI, to epoch 71.
- The check page and `verify.mjs` look for the entry in the Memoline Seal publication, on Sui mainnet first, then
  testnet. A seal registered in another
  publication shows "no entry names this payment" there, and still checks on Arc and Walrus.
- The seal proves which document a payment was for and when it was paid. It does not prove that the books are right;
  that is what Memoline's reconciliation and verified statements are for.

## Files

| File | What it does |
|---|---|
| `seal/lib.mjs` | Arc and Walrus constants, the seal memo format, amounts as strings to 6 decimals, SHA-256 by Web Crypto, Walrus reads from mainnet first |
| `seal/verify-core.mjs` | The checks, with no network: payment, Memo event, call hash, single USDC movement, memo, document hash |
| `seal/seal.mjs` | Store, read back, pre-flight, pay, then self-verify |
| `seal/verify.mjs` | Check a seal from its transaction hash, optionally against a copy you hold |
| `seal/morse.mjs` | Finds a seal's Morse entry through Sui's public GraphQL service, mainnet first, with no SDK, and checks that it holds the payment's blob with that network's types |
| `seal/csv.mjs` | Reads the CSV for the check page's table; quoted fields stay whole |
| `morse/register.mjs` | Registers a sealed document as a Morse entry named after its payment (morse-sdk 0.11.0; Sui key only) |
| `seal/index.html` | The same check in a browser page |
| `seal/fixtures/` | The two sealed documents, a recorded Arc receipt and recorded Sui answers (mainnet and testnet) for the Morse entries |
| `seal/vendor/viem.mjs` | viem 2.58.10 and the packages it uses, bundled so the check page loads no third-party code (MIT: `LICENSE-viem`, `NOTICES`) |

All rights reserved: you may run the files unmodified to check a seal or to evaluate the project; see `LICENSE`.
Memoline itself is a separate, proprietary product.
