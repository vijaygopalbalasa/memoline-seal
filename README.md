# Memoline Seal

**Books that travel with the payment.** Store a document on Walrus, then pay for it in USDC on Arc with a payment
that carries the document's fingerprint. Anyone who has the payment's transaction hash can fetch the document and
check, byte for byte, that it is the one that was paid for.

Built for the Arc + Walrus challenge, December 2026, by [Memoline](https://memolinepay.com), a non-custodial USDC back
office on Arc.

**Check the demo seal in your browser:** [the live check page](https://vijaygopalbalasa.github.io/memoline-seal/seal/?tx=0x64aefd1b3c7093dbba5d68be297044de644e92a99a94a396ab9a06615c1e98f3). It reads the payment from Arc testnet,
fetches the document from Walrus testnet and re-hashes it on your machine.

**Demo video (64 s):** [watch it](https://vijaygopalbalasa.github.io/memoline-seal/media/memoline-seal-demo.mp4) (the file is `media/memoline-seal-demo.mp4`), recorded from the check page
and the commands below, live on Arc testnet and Walrus testnet.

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

Arc moves and timestamps the money; Walrus keeps the document, which is too large and too private for a chain. The
fingerprint ties the two, so the proof is carried by the payment itself.

The USDC is counted once. On Arc every native USDC move logs a `Transfer` from the system emitter
`0xffff…fffe` (18 decimals), and the USDC contract logs a second one (6 decimals). Verify reads the emitter's log only
and requires exactly one movement of the full amount, so the second log is never counted twice.

## Try it

```sh
npm install
npm test                       # 14 checks, including one on a real Arc testnet receipt
node seal/verify.mjs 0x64aefd1b3c7093dbba5d68be297044de644e92a99a94a396ab9a06615c1e98f3
```

That transaction is the demo:
- A small business (a test wallet) paid three contractors with invoice references LS-1041 to LS-1043.
- Memoline turned those payments into a day of books: `seal/fixtures/lumen-studio-books-2026-12-09.csv`.
- The bookkeeper's 0.30 USDC fee then sealed those books, in block 76407407 on Arc testnet.

Check a copy you received:

```sh
node seal/verify.mjs 0x64aefd1b3c7093dbba5d68be297044de644e92a99a94a396ab9a06615c1e98f3 --file seal/fixtures/lumen-studio-books-2026-12-09.csv
```

That prints `MATCHED`. Change one amount in a copy of that file and check the copy: `NOT MATCHED … from line 2`.

`verify` exits with 0 when everything matched, and with 1 for not matched, not a seal or no such transaction. It
exits with 2 for a usage mistake, and with 3 when it could not check because Arc or Walrus did not answer. If
Walrus no longer returns the document (say, its storage epochs ran out), a copy you hold is still checked against
the hash on Arc.

**In a browser:** open [the live check page](https://vijaygopalbalasa.github.io/memoline-seal/seal/?tx=0x64aefd1b3c7093dbba5d68be297044de644e92a99a94a396ab9a06615c1e98f3), which this repository serves through GitHub Pages. To run
the page yourself:
1. Serve the folder, for example with `python3 -m http.server -d seal 8765`.
2. Open `http://localhost:8765/?tx=0x64aefd1b3c7093dbba5d68be297044de644e92a99a94a396ab9a06615c1e98f3`.

The page runs the same checks against Arc's public RPC and the Walrus aggregator, with nothing in between.

## Seal your own (testnet)

```sh
node seal/seal.mjs --file books.csv --to 0x<payee> --amount 0.30 --key path/to/testnet.key --epochs 30
```

The key file holds a testnet private key and is read, never printed. The payer needs a little testnet USDC (Arc's
gas is USDC): https://faucet.circle.com.

Before paying, the tool does three things:
- it simulates the whole call from the payer;
- it sets the fee to at least Arc's 20 gwei floor;
- it looks for an earlier seal of the same document by the same payer, and pays nothing if it finds one. By
  default it looks back 50,000 blocks, about 7 hours on Arc. To look further, pass `--since <block>`.

`SEAL_ARC_RPC`, `SEAL_WALRUS_PUBLISHER` and `SEAL_WALRUS_AGGREGATOR` point the tools at other endpoints.

## Limits

- Testnet only. Uploads go through the public Walrus testnet publisher, so the blob is owned by the publisher and is
  stored for the epochs you choose (one epoch is a day on testnet). Integrity does not depend on it, because the hash
  is on Arc; availability does. On mainnet you would store the blob from your own Sui address.
- The seal proves which document a payment was for and when it was paid. It does not prove that the books are right;
  that is what Memoline's reconciliation and verified statements are for.

## Files

| File | What it does |
|---|---|
| `seal/lib.mjs` | Arc and Walrus constants, the seal memo format, amounts as strings to 6 decimals, SHA-256 by Web Crypto |
| `seal/verify-core.mjs` | The checks, with no network: payment, Memo event, call hash, single USDC movement, memo, document hash |
| `seal/seal.mjs` | Store, read back, pre-flight, pay, then self-verify |
| `seal/verify.mjs` | Check a seal from its transaction hash, optionally against a copy you hold |
| `seal/index.html` | The same check in a browser page |
| `seal/vendor/viem.mjs` | viem 2.58.10 and the packages it uses, bundled so the check page loads no third-party code (MIT: `LICENSE-viem`, `NOTICES`) |

All rights reserved: you may run the files unmodified to check a seal or to evaluate the project; see `LICENSE`.
Memoline itself is a separate, proprietary product.
