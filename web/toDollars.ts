// The recipient's side. MiniPay shows dollar coins only, so naira paid in cNGN is safe in the
// recipient's wallet but not in MiniPay's balance. Two things fix that without changing what is paid:
//
//   GET  /api/paid/:id                      "You've been paid": a page the payer shares with the recipient
//   POST /api/to-dollars {taker, takerProof?}  a Textile FX quote to turn the recipient's cNGN into USD₮
//                                              (below Textile's minimum of about $1: the Uniswap USD₮/cNGN pool)
//   POST /api/to-dollars/done {taker, tx}      records the recipient's own swap once it is on chain
//
// The swap is signed and sent by the recipient's own wallet; ADELANTO never holds their money. Its
// transactions carry our attribution tag, so the conversion counts as part of the product flow.
import { encodeFunctionData, erc20Abi, getAddress, isAddress, isHash, parseAbi, type Address, type Hex } from "viem";
import { chainClient } from "../agent/src/chain.ts";
import { logAction, type Db, type LoanRow } from "../agent/src/db.ts";
import { firmQuoteForTaker, withOurTag, type FirmQuote, type TakerProof } from "../agent/src/textile.ts";
import { TOKENS, UNISWAP_QUOTER, UNISWAP_ROUTER, UNISWAP_USDT_CNGN_FEE } from "../shared/celo.ts";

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

/** Textile FX gives a time as unix seconds, unix milliseconds or an ISO string. */
export function whenMs(v: unknown): number {
  const n = Number(v);
  if (Number.isFinite(n) && n > 0) return n < 1e12 ? n * 1000 : n;
  const d = Date.parse(String(v));
  return Number.isFinite(d) ? d : 0;
}

// A firm quote holds the wallet's naira at Textile FX until it expires, so a second tap within that time
// is refused as "insufficient funds". We keep each wallet's last quote and give it back while it is
// still good for the same amount, so a retry continues the same trade instead of failing.
const lastQuote = new Map<Address, FirmQuote>();
const KEEP_MARGIN_MS = 20_000; // time left to sign the approval and the swap
/** Textile FX's smallest sale (about $1 of naira); updated from Textile's own answer when it refuses a smaller one. */
let textileMin = 1_400_000_000n;

/** A firm Textile FX quote to sell all the recipient's cNGN for USD₮, with both transactions tagged. */
export async function toDollarsQuote(body: { taker?: string; takerProof?: unknown }, now = Date.now(), getQuote = firmQuoteForTaker) {
  if (!body.taker || !isAddress(body.taker, { strict: false })) throw bad("taker");
  const taker = getAddress(body.taker);
  const cngn = await chainClient.readContract({ address: TOKENS.cNGN as Address, abi: erc20Abi, functionName: "balanceOf", args: [taker] });
  if (cngn < MIN_NAIRA) throw bad("less than ₦100 of naira in this wallet", 409);
  return quoteFor(taker, cngn, proofOf(body.takerProof), now, getQuote);
}

export async function quoteFor(taker: Address, cngn: bigint, proof: TakerProof | undefined, now: number, getQuote: typeof firmQuoteForTaker) {
  const kept = lastQuote.get(taker);
  let quote: FirmQuote | undefined =
    kept && kept.quote.sellAmount === cngn.toString() && whenMs(kept.quote.expiresAt) - now > KEEP_MARGIN_MS ? kept : undefined;
  if (!quote && cngn < textileMin) return uniswapQuote(taker, cngn, now);
  if (!quote) {
    const q = await getQuote(taker, TOKENS.cNGN as Address, TOKENS.USDT as Address, cngn, proof);
    if (!q.ok) {
      if (q.needProof) return { status: 401, body: { needProof: true } };
      const d = (q.error as any)?.details;
      if (d?.reason === "insufficient_funds" && BigInt(d.committed ?? 0) > 0n) {
        const secs = Math.max(5, Math.ceil((whenMs(d.reservedUntil) - now) / 1000));
        return { status: 409, body: { error: "quote_held", retryAfter: secs, reason: `Textile FX is still holding your naira for an earlier price. Try again in ${secs < 90 ? `${secs} seconds` : `${Math.ceil(secs / 60)} minutes`}.` } };
      }
      // Textile FX quotes only from about $1 of naira up. Smaller amounts go to the Uniswap USD₮/cNGN pool on Celo.
      if (String(d?.reason ?? "").startsWith("below_min")) {
        const m = String(q.error?.message ?? "").match(/minimum \((\d+) atomic units\)/);
        if (m) textileMin = BigInt(m[1]);
        return uniswapQuote(taker, cngn, now);
      }
      console.error("to-dollars: no quote", taker, q.status, JSON.stringify(q.error).slice(0, 300));
      return { status: 503, body: { error: "no_quote", reason: "Textile FX has no price for this right now; try again in a minute" } };
    }
    quote = q.quote;
    lastQuote.set(taker, quote);
  }
  const t = quote.transactions;
  return {
    status: 200,
    body: {
      venue: "textile",
      sellAmount: quote.quote.sellAmount,
      buyAmount: quote.quote.buyAmount,
      expiresAt: quote.quote.expiresAt,
      approval: t.approval ? { to: t.approval.to, data: withOurTag(t.approval.data, false) } : null,
      swap: { to: t.swap.to, data: withOurTag(t.swap.data, false) },
    },
  };
}

const quoterAbi = parseAbi([
  "function quoteExactInputSingle((address tokenIn, address tokenOut, uint256 amountIn, uint24 fee, uint160 sqrtPriceLimitX96)) returns (uint256 amountOut, uint160 sqrtPriceX96After, uint32 initializedTicksCrossed, uint256 gasEstimate)",
]);
const routerAbi = parseAbi([
  "function exactInputSingle((address tokenIn, address tokenOut, uint24 fee, address recipient, uint256 amountIn, uint256 amountOutMinimum, uint160 sqrtPriceLimitX96)) payable returns (uint256 amountOut)",
]);
/** The least the recipient accepts on Uniswap: 99% of the quote. */
export const UNISWAP_MIN_OUT_BPS = 9_900n;
const lastUniswap = new Map<Address, { sold: string; bought: string }>();

type Reader = Pick<typeof chainClient, "simulateContract" | "readContract">;

/** A Uniswap v3 swap of all the recipient's cNGN for USD₮ to their own wallet, for amounts below Textile FX's minimum. */
export async function uniswapQuote(taker: Address, cngn: bigint, now: number, reader: Reader = chainClient) {
  let out: bigint;
  try {
    const { result } = await reader.simulateContract({
      address: UNISWAP_QUOTER,
      abi: quoterAbi,
      functionName: "quoteExactInputSingle",
      args: [{ tokenIn: TOKENS.cNGN as Address, tokenOut: TOKENS.USDT as Address, amountIn: cngn, fee: UNISWAP_USDT_CNGN_FEE, sqrtPriceLimitX96: 0n }],
    });
    out = result[0];
  } catch {
    out = 0n;
  }
  if (out === 0n) return { status: 503, body: { error: "no_quote", reason: "No price for this amount right now; try again in a minute" } };
  const allowance = await reader.readContract({ address: TOKENS.cNGN as Address, abi: erc20Abi, functionName: "allowance", args: [taker, UNISWAP_ROUTER] });
  const approval = allowance < cngn ? { to: TOKENS.cNGN as Address, data: withOurTag(encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [UNISWAP_ROUTER, cngn] }), false) } : null;
  const swapData = encodeFunctionData({
    abi: routerAbi,
    functionName: "exactInputSingle",
    args: [{ tokenIn: TOKENS.cNGN as Address, tokenOut: TOKENS.USDT as Address, fee: UNISWAP_USDT_CNGN_FEE, recipient: taker, amountIn: cngn, amountOutMinimum: (out * UNISWAP_MIN_OUT_BPS) / 10_000n, sqrtPriceLimitX96: 0n }],
  });
  lastUniswap.set(taker, { sold: cngn.toString(), bought: out.toString() });
  return {
    status: 200,
    body: { venue: "uniswap", sellAmount: cngn.toString(), buyAmount: out.toString(), expiresAt: new Date(now + 120_000).toISOString(), approval, swap: { to: UNISWAP_ROUTER, data: withOurTag(swapData, false) } },
  };
}

/** Record a recipient's conversion after checking it on chain: sent by them, succeeded. */
export async function toDollarsDone(db: Db, body: { taker?: string; tx?: string }) {
  if (!body.taker || !isAddress(body.taker, { strict: false })) throw bad("taker");
  if (!body.tx || !isHash(body.tx)) throw bad("tx");
  const r = await chainClient.getTransactionReceipt({ hash: body.tx as Hex });
  if (r.status !== "success" || r.from.toLowerCase() !== body.taker.toLowerCase()) throw bad("not a successful transaction from this wallet", 409);
  const q = lastQuote.get(getAddress(body.taker));
  const u = lastUniswap.get(getAddress(body.taker));
  lastQuote.delete(getAddress(body.taker));
  lastUniswap.delete(getAddress(body.taker));
  const amounts = q ? { sold: q.quote.sellAmount, bought: q.quote.buyAmount } : u ? { ...u, venue: "uniswap" } : {};
  logAction(db, { kind: "recipient_to_dollars", ok: true, tx: body.tx, detail: { taker: getAddress(body.taker), ...amounts } });
  return { ok: true };
}
