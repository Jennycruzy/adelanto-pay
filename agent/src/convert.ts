// Naira for one loan, bought on Textile FX at the moment the loan is paid.
// The lending pool keeps its money in dollars; the agent converts only what a
// loan needs, so every payout carries its own tagged Textile conversion.
// Textile prices a sell size, so the agent sells a little more USD₮ than the
// naira needs and checks the firm quote covers the loan before it swaps.
import { decodeFunctionData, erc20Abi, getAddress, type Address, type Hex } from "viem";
import { firmQuote, preview, withOurTag, type FirmQuote } from "./textile.ts";
import { RATE_SCALE } from "../../shared/terms.ts";
import { TEXTILE_REACTOR, TOKENS } from "../../shared/celo.ts";

/** Sell this much more USD₮ than the naira needs at the preview rate (0.6%). Leftover naira stays in the pool. */
export const OVERBUY_BPS = 60n;
/** Textile FX's smallest order ($1). A smaller loan still sells $1; the extra naira stays in the pool. */
export const MIN_SELL = 1_000_000n;
/** Never sell more than this for one loan, whatever the quote says. */
export const MAX_SELL = 2_500_000n; // $2.50, above the largest loan (₦3,000)

export type Call = { to: Address; value: bigint; data: Hex };
/**
 * Runs calls from the pool through the agent's key. `preTagged` means the data
 * already ends with the one tag we built (Textile swaps), so nothing is added.
 */
export type Executor = (calls: Call[], preTagged: boolean) => Promise<{ ok: boolean; tx?: string; code?: string; error?: string }>;

export type Bought =
  | { ok: true; venue: "textile"; sold: bigint; bought: bigint; rate: bigint; tx: string; rfqId: string }
  | { ok: false; reason: string; detail?: unknown };

/** USD₮ to sell for `naira` at `rate`, with the overbuy margin, rounded up. */
export function sellFor(naira: bigint, rate: bigint): bigint {
  const base = (naira * RATE_SCALE + rate - 1n) / rate;
  const s = (base * (10_000n + OVERBUY_BPS) + 9_999n) / 10_000n;
  return s < MIN_SELL ? MIN_SELL : s;
}

export type Quoter = {
  preview: typeof preview;
  firmQuote: (taker: Address, sell: Address, buy: Address, amount: bigint) => ReturnType<typeof firmQuote>;
};
const live: Quoter = { preview, firmQuote: (t, s, b, a) => firmQuote(t, s, b, a) };

/** Checks a firm quote before any money moves: right contract, right taker, enough naira, our tag. */
export function checkQuote(q: FirmQuote, pool: Address, naira: bigint, sell: bigint): string | null {
  if (getAddress(q.transactions.swap.to) !== getAddress(TEXTILE_REACTOR)) return "swap goes to an unknown contract";
  if (getAddress(q.quote.taker) !== getAddress(pool)) return "quote is for another wallet";
  if (BigInt(q.quote.sellAmount) !== sell) return "quote sells a different amount";
  if (BigInt(q.quote.buyAmount) < naira) return "quote buys less naira than the loan";
  const a = q.transactions.approval;
  if (a) {
    if (getAddress(a.to) !== getAddress(TOKENS.USDT)) return "approval is not for USD₮";
    const { functionName, args } = decodeFunctionData({ abi: erc20Abi, data: a.data });
    if (functionName !== "approve" || getAddress(args[0] as Address) !== getAddress(TEXTILE_REACTOR) || (args[1] as bigint) !== sell)
      return "approval is not exactly this purchase";
  }
  return null;
}

export async function buyNaira(pool: Address, naira: bigint, rate: bigint, usdtHeld: bigint, exec: Executor, quoter: Quoter = live): Promise<Bought> {
  const sell = sellFor(naira, rate);
  if (sell > MAX_SELL) return { ok: false, reason: "loan larger than one conversion" };
  if (usdtHeld < sell) return { ok: false, reason: "pool holds too few dollars" };

  const p = await quoter.preview(TOKENS.USDT, TOKENS.cNGN, sell).catch(() => null);
  if (!p || p.status !== "preview") return { ok: false, reason: "Textile FX has no quote for this size", detail: p?.reason };
  if (p.availableSellAmount && BigInt(p.availableSellAmount) < sell) return { ok: false, reason: "Textile FX makers are short of naira right now", detail: { available: p.availableSellAmount } };

  const f = await quoter.firmQuote(pool, TOKENS.USDT, TOKENS.cNGN, sell);
  if (!f.ok) return { ok: false, reason: "Textile FX would not give a firm quote", detail: f.error };
  const bad = checkQuote(f.quote, pool, naira, sell);
  if (bad) return { ok: false, reason: bad };

  // Approval and swap go in ONE transaction: the Altana wallet resets any approval made by the
  // agent's key when that transaction ends, so an approval sent on its own is gone before the swap.
  const a = f.quote.transactions.approval;
  const s = f.quote.transactions.swap;
  const calls = [
    ...(a ? [{ to: a.to, value: BigInt(a.value || 0), data: a.data }] : []),
    { to: s.to, value: BigInt(s.value || 0), data: withOurTag(s.data) },
  ];
  const r = await exec(calls, true);
  if (!r.ok || !r.tx) return { ok: false, reason: r.code === "spend_limit_exceeded" ? "the agent key's daily USD₮ limit is used up" : "Textile FX swap failed", detail: r.error ?? r.code };
  const bought = BigInt(f.quote.quote.buyAmount);
  return { ok: true, venue: "textile", sold: sell, bought, rate: (bought * RATE_SCALE) / sell, tx: r.tx, rfqId: f.quote.rfqId };
}
