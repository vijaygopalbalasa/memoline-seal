// The checks behind `verify`, with no network: given a transaction, its receipt and the document's bytes, say
// whether this payment seals exactly this document. Pure, so it can be tested against recorded receipts.
import { decodeEventLog, decodeFunctionData, keccak256 } from 'viem';
import { MEMO, SYSTEM_EMITTER, USDC, decodeSealMemo, erc20Abi, memoAbi, sha256Hex } from './lib.mjs';

/** A refusal: the transaction is readable and is not a seal. Network and storage failures are other errors. */
export class NotASealError extends Error {
  constructor(message) {
    super(message);
    this.name = 'NotASealError';
  }
}

const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();

function decodeOr(abi, data, reason) {
  try {
    return decodeFunctionData({ abi, data });
  } catch {
    throw new NotASealError(reason);
  }
}

/** Reads the seal out of a Memo payment. Throws with a plain reason when the transaction is not one. */
export function readSeal(tx, receipt) {
  if (receipt.status !== 'success') throw new NotASealError('the transaction reverted, so it sealed nothing');
  if (!same(tx.to, MEMO)) throw new NotASealError(`the transaction was not sent to Arc's Memo contract ${MEMO}`);
  const call = decodeOr(memoAbi, tx.input, 'the transaction did not call memo()');
  if (call.functionName !== 'memo') throw new NotASealError('the transaction did not call memo()');
  const [target, data, memoId, memoData] = call.args;

  const memoLogs = receipt.logs
    .filter((l) => same(l.address, MEMO))
    .map((l) => {
      try {
        return decodeEventLog({ abi: memoAbi, data: l.data, topics: l.topics });
      } catch {
        return null;
      }
    })
    .filter((e) => e?.eventName === 'Memo');
  if (memoLogs.length !== 1) throw new NotASealError(`expected one Memo event, found ${memoLogs.length}`);
  const ev = memoLogs[0].args;
  if (!same(ev.sender, tx.from)) throw new NotASealError('the Memo event names a different sender');
  if (!same(ev.target, target)) throw new NotASealError('the Memo event names a different target');
  if (!same(ev.memoId, memoId)) throw new NotASealError('the Memo event carries a different memoId');
  if (!same(ev.memo, memoData)) throw new NotASealError('the Memo event carries a different memo');
  if (!same(ev.callDataHash, keccak256(data))) throw new NotASealError('the Memo event hashes a different call');

  if (!same(target, USDC)) throw new NotASealError('the sealed call is not a USDC payment');
  const pay = decodeOr(erc20Abi, data, 'the sealed call is not a USDC transfer');
  if (pay.functionName !== 'transfer') throw new NotASealError('the sealed call is not a USDC transfer');
  const [payee, amount6] = pay.args;

  // The money moved once: Arc's system emitter logs it in 18 decimals.
  const moves = receipt.logs
    .filter((l) => same(l.address, SYSTEM_EMITTER))
    .map((l) => {
      try {
        return decodeEventLog({ abi: erc20Abi, data: l.data, topics: l.topics });
      } catch {
        return null;
      }
    })
    .filter((e) => e?.eventName === 'Transfer' && same(e.args.from, tx.from) && same(e.args.to, payee));
  if (moves.length !== 1 || moves[0].args.value !== amount6 * 10n ** 12n)
    throw new NotASealError('no single USDC movement matches the payment');

  const seal = decodeSealMemo(memoData);
  if (!seal) throw new NotASealError('the memo does not name a Walrus blob');
  return { payer: tx.from, payee, amount6, memoId, ...seal, block: receipt.blockNumber, hash: receipt.transactionHash };
}

/** True only when the document hashes to the payment's memoId. */
export async function documentMatches(seal, bytes) {
  return same(await sha256Hex(bytes), seal.memoId);
}
