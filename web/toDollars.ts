// The recipient's side. MiniPay shows dollar coins only, so naira paid in cNGN is safe in the
// recipient's wallet but not in MiniPay's balance. Two things fix that without changing what is paid:
//
//   GET  /api/paid/:id                      "You've been paid": a page the payer shares with the recipient
//   POST /api/to-dollars {taker, takerProof?}  a Textile FX quote to turn the recipient's cNGN into USD₮
//   POST /api/to-dollars/done {taker, tx}      records the recipient's own swap once it is on chain
//
// The swap is signed and sent by the recipient's own wallet; ADELANTO never holds their money. Its
// transactions carry our attribution tag, so the conversion counts as part of the product flow.
import { erc20Abi, getAddress, isAddress, isHash, type Address, type Hex } from "viem";
import { chainClient } from "../agent/src/chain.ts";
import { logAction, type Db, type LoanRow } from "../agent/src/db.ts";
import { firmQuoteForTaker, withOurTag, type TakerProof } from "../agent/src/textile.ts";
import { TOKENS } from "../shared/celo.ts";

const bad = (m: string, status = 400) => Object.assign(new Error(m), { status });
const MIN_NAIRA = 100n * 1_000_000n; // below ₦100 the network fee is not worth it

/** What the recipient's page shows: who was paid, how much, when, and the proof. */
export function paidView(db: Db, id: number) {
  if (!Number.isInteger(id) || id <= 0) throw bad("loan");
  const l = db.prepare("SELECT * FROM loans WHERE id = ?").get(id) as LoanRow | undefined;
  if (!l || !l.paid_tx) throw bad("no payment with this number", 404);
  return { loan: l.id, naira: l.principal, recipient: getAddress(l.recipient), from: getAddress(l.borrower), paidTx: l.paid_tx, paidAt: l.paid_at };
}

const proofOf = (p: any): TakerProof | undefined =>
  p && typeof p.nonce === "string" && typeof p.signature === "string" && Number.isFinite(Number(p.issuedAt))
    ? { nonce: p.nonce as Hex, issuedAt: Number(p.issuedAt), signature: p.signature as Hex }
    : undefined;

/** A firm Textile FX quote to sell all the recipient's cNGN for USD₮, with both transactions tagged. */
export async function toDollarsQuote(body: { taker?: string; takerProof?: unknown }) {
  if (!body.taker || !isAddress(body.taker, { strict: false })) throw bad("taker");
  const taker = getAddress(body.taker);
  const cngn = await chainClient.readContract({ address: TOKENS.cNGN as Address, abi: erc20Abi, functionName: "balanceOf", args: [taker] });
  if (cngn < MIN_NAIRA) throw bad("less than ₦100 of naira in this wallet", 409);
  const q = await firmQuoteForTaker(taker, TOKENS.cNGN as Address, TOKENS.USDT as Address, cngn, proofOf(body.takerProof));
  if (!q.ok) {
    if (q.needProof) return { status: 401, body: { needProof: true } };
    return { status: 503, body: { error: "no_quote", reason: "Textile FX has no price for this right now; try again in a minute" } };
  }
  const t = q.quote.transactions;
  return {
    status: 200,
    body: {
      sellAmount: q.quote.quote.sellAmount,
      buyAmount: q.quote.quote.buyAmount,
      expiresAt: q.quote.quote.expiresAt,
      approval: t.approval ? { to: t.approval.to, data: withOurTag(t.approval.data, false) } : null,
      swap: { to: t.swap.to, data: withOurTag(t.swap.data, false) },
    },
  };
}

/** Record a recipient's conversion after checking it on chain: sent by them, succeeded. */
export async function toDollarsDone(db: Db, body: { taker?: string; tx?: string }) {
  if (!body.taker || !isAddress(body.taker, { strict: false })) throw bad("taker");
  if (!body.tx || !isHash(body.tx)) throw bad("tx");
  const r = await chainClient.getTransactionReceipt({ hash: body.tx as Hex });
  if (r.status !== "success" || r.from.toLowerCase() !== body.taker.toLowerCase()) throw bad("not a successful transaction from this wallet", 409);
  logAction(db, { kind: "recipient_to_dollars", ok: true, tx: body.tx, detail: { taker: getAddress(body.taker) } });
  return { ok: true };
}
