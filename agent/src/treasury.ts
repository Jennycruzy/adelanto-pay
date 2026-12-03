// The lender's pool keeps its money in dollars. Naira arrives in the pool from
// repayments and leftover purchases; the agent keeps a small naira buffer (so a
// loan can still be paid when Textile FX has no dollars-to-naira makers) and
// converts the rest back to USD₮ on Textile FX, the deep side of the market.
// It reads both venues first and logs both quotes; it sells only through
// Textile when Textile pays at least what Uniswap would, minus a small margin.
import { decodeFunctionData, erc20Abi, getAddress, type Address } from "viem";
import { firmQuote, preview, withOurTag, type FirmQuote } from "./textile.ts";
import type { Executor } from "./convert.ts";
import { RATE_SCALE } from "../../shared/terms.ts";
import { TEXTILE_REACTOR, TOKENS } from "../../shared/celo.ts";

/** Naira kept in the pool: one largest loan. */
export const BUFFER = 3_000_000_000n; // ₦3,000
/** Do not convert less than this; small amounts wait for the next repayment. */
export const MIN_CONVERT = 1_500_000_000n; // ₦1,500
/** At most this much naira converted a day, under the agent key's ₦10,000/day cap. */
export const DAY_MAX = 9_000_000_000n; // ₦9,000
/** Textile may price up to 1% worse than Uniswap's dollars-to-naira rate (the spread between the two directions). */
export const SLACK_BPS = 100n;

/** How much naira to convert now, or 0n. */
export function plan(poolCngn: bigint, convertedToday: bigint): bigint {
  const excess = poolCngn - BUFFER;
  const room = DAY_MAX - convertedToday;
  const amount = excess < room ? excess : room;
  return amount >= MIN_CONVERT ? amount : 0n;
}

/** Fewest dollars to accept for `naira`, from a reference naira-per-dollar rate. */
export function minDollars(naira: bigint, refRate: bigint): bigint {
  return (((naira * RATE_SCALE) / refRate) * (10_000n - SLACK_BPS)) / 10_000n;
}

/** Checks a naira-to-dollars firm quote before any money moves. */
export function checkSellQuote(q: FirmQuote, pool: Address, naira: bigint, floor: bigint): string | null {
  if (getAddress(q.transactions.swap.to) !== getAddress(TEXTILE_REACTOR)) return "swap goes to an unknown contract";
  if (getAddress(q.quote.taker) !== getAddress(pool)) return "quote is for another wallet";
  if (BigInt(q.quote.sellAmount) !== naira) return "quote sells a different amount";
  if (BigInt(q.quote.buyAmount) < floor) return "Textile FX pays fewer dollars than the market";
  const a = q.transactions.approval;
  if (a) {
    if (getAddress(a.to) !== getAddress(TOKENS.cNGN)) return "approval is not for cNGN";
    const { functionName, args } = decodeFunctionData({ abi: erc20Abi, data: a.data });
    if (functionName !== "approve" || getAddress(args[0] as Address) !== getAddress(TEXTILE_REACTOR) || (args[1] as bigint) !== naira)
      return "approval is not exactly this sale";
  }
  return null;
}

export type Converted =
  | { ok: true; sold: bigint; bought: bigint; rate: bigint; uniswap?: bigint; tx: string; rfqId: string }
  | { ok: false; reason: string; sold?: bigint; textile?: string; uniswap?: bigint; error?: unknown; retryAfterMs?: number };

export type SellQuoter = { preview: typeof preview; firmQuote: (taker: Address, sell: Address, buy: Address, amount: bigint) => ReturnType<typeof firmQuote> };
const live: SellQuoter = { preview, firmQuote: (t, s, b, a) => firmQuote(t, s, b, a) };

/** Converts `naira` of the pool's cNGN to USD₮ on Textile FX. `uniswap` is Uniswap's naira per dollar now. */
export async function toDollars(pool: Address, naira: bigint, uniswap: bigint | undefined, exec: Executor, quoter: SellQuoter = live): Promise<Converted> {
  const p = await quoter.preview(TOKENS.cNGN, TOKENS.USDT, naira).catch(() => null);
  if (!p || p.status !== "preview" || !p.buyAmount) return { ok: false, reason: "Textile FX has no quote for this size", sold: naira, uniswap };
  const textile = p.buyAmount;
  const floor = uniswap ? minDollars(naira, uniswap) : 0n;
  if (BigInt(textile) < floor) return { ok: false, reason: "Textile FX pays fewer dollars than the market", sold: naira, textile, uniswap };

  const f = await quoter.firmQuote(pool, TOKENS.cNGN, TOKENS.USDT, naira);
  if (!f.ok) {
    const retry = Number(f.error?.details?.retryAfterMs);
    return { ok: false, reason: "Textile FX would not give a firm quote", sold: naira, textile, uniswap, error: f.error, retryAfterMs: retry > 0 ? retry : undefined };
  }
  const bad = checkSellQuote(f.quote, pool, naira, floor);
  if (bad) return { ok: false, reason: bad, sold: naira, textile, uniswap };

  // Approval and swap go in ONE transaction: the Altana wallet resets any approval made by the
  // agent's key when that transaction ends, so an approval sent on its own is gone before the swap.
  const a = f.quote.transactions.approval;
  const s = f.quote.transactions.swap;
  const calls = [
    ...(a ? [{ to: a.to, value: BigInt(a.value || 0), data: a.data }] : []),
    { to: s.to, value: BigInt(s.value || 0), data: withOurTag(s.data) },
  ];
  const r = await exec(calls, true);
  if (!r.ok || !r.tx) return { ok: false, reason: r.code === "spend_limit_exceeded" ? "the agent key's daily cNGN limit is used up" : "Textile FX swap failed", sold: naira, textile, uniswap, error: r.code ?? r.error };
  const bought = BigInt(f.quote.quote.buyAmount);
  return { ok: true, sold: naira, bought, rate: (naira * RATE_SCALE) / bought, uniswap, tx: r.tx, rfqId: f.quote.rfqId };
}
