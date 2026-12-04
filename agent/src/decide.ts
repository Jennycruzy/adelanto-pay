// What the agent does with a loan request. Pure: everything it needs is passed in,
// so every rule is tested. A refusal sends the borrower's security straight back.
import { BOOK, BPS, RATE_SCALE, securityCovers, naira, dollars } from "../../shared/terms.ts";
import type { LoanRow } from "./db.ts";

export const REQUEST_TTL = 600; // seconds, as in LoanBook
/** Leave this much of the request window for the payout transaction itself. */
export const SEND_MARGIN = 45;
/** Open loans one person may hold at once, in cNGN base units, before Self verification. */
export const PERSON_LIMIT = 2_000_000_000n; // ₦2,000

export type Context = {
  now: number; // unix seconds
  rate?: bigint; // naira per dollar ×1e6, fresh
  poolCngn: bigint;
  /** USD₮ in the pool the agent may convert to naira for this loan. */
  poolUsdt?: bigint;
  poolAllowance: bigint; // cNGN the pool lets LoanBook move
  paidToday: bigint; // LoanBook.disbursedOnDay(today)
  dailyCap: bigint;
  borrowerOpen: bigint; // principal of the borrower's other requested or active loans
  personLimit: bigint;
  /** Security this borrower must leave, in basis points of the debt (125% unless their Self record says less). */
  bps?: bigint;
  /** A late loan by this person on any wallet or agent. */
  frozen?: boolean;
};

export type Decision =
  | { act: "disburse"; rate: bigint; bps: bigint }
  | { act: "reject"; reason: string }
  | { act: "wait"; reason: string };

export function decide(loan: Pick<LoanRow, "principal" | "fee" | "security" | "floor_rate" | "requested_at" | "status">, c: Context): Decision {
  if (loan.status !== "requested") return { act: "wait", reason: "not a request" };
  const principal = BigInt(loan.principal);
  const debt = principal + BigInt(loan.fee);
  const age = c.now - loan.requested_at;

  const bps = c.bps ?? BOOK.securityBps;
  if (age > REQUEST_TTL - SEND_MARGIN) return { act: "reject", reason: "request expired" };
  if (c.frozen) return { act: "reject", reason: "person frozen" };
  if (c.borrowerOpen + principal > c.personLimit) return { act: "reject", reason: "over person limit" };
  if (c.paidToday + principal > c.dailyCap) return { act: "reject", reason: "over daily cap" };
  if (c.poolAllowance < principal) return { act: "reject", reason: "pool low" };
  if (!c.rate) return { act: "wait", reason: "no rate yet" };
  if (!poolCanFund(principal, c)) return { act: "reject", reason: "pool low" };
  if (c.rate < BigInt(loan.floor_rate)) return { act: "reject", reason: "rate below floor" };
  if (!securityCovers(BigInt(loan.security), debt, c.rate, bps)) return { act: "reject", reason: "security short" };
  if (principal < BOOK.minLoan || principal > BOOK.maxLoan) return { act: "reject", reason: "amount out of range" };
  return { act: "disburse", rate: c.rate, bps };
}

/** The pool can pay from naira on hand, or from dollars it converts (1% spare for the conversion). */
export function poolCanFund(principal: bigint, c: Pick<Context, "poolCngn" | "poolUsdt" | "rate">): boolean {
  if (c.poolCngn >= principal) return true;
  if (!c.rate || !c.poolUsdt) return false;
  return (c.poolUsdt * c.rate) / RATE_SCALE >= (principal * 101n) / 100n;
}

/** One line of the agent's working, shown to the borrower as it happens. */
export type Check = { key: string; ok: boolean; text: string };
export type RateInfo = { venue?: string; textile?: bigint; uniswap?: bigint };

const n = (v: bigint) => naira(v);
const perDollar = (r: bigint) => `${naira(r)}/$`;

/**
 * The agent's working for one request, in the order decide() applies its rules,
 * with the real numbers it used. Every check is evaluated, so a refusal shows
 * what passed as well as what failed.
 */
export function explain(
  loan: Pick<LoanRow, "principal" | "fee" | "security" | "floor_rate" | "requested_at">,
  c: Context,
  r: RateInfo = {},
): Check[] {
  const principal = BigInt(loan.principal);
  const debt = principal + BigInt(loan.fee);
  const security = BigInt(loan.security);
  const floor = BigInt(loan.floor_rate);
  const age = Math.max(0, c.now - loan.requested_at);
  const window = REQUEST_TTL - SEND_MARGIN;
  const checks: Check[] = [];

  checks.push({ key: "fresh", ok: age <= window, text: age <= window ? `Request is ${age} s old, inside the ${Math.round(REQUEST_TTL / 60)}-minute window` : `Request is ${age} s old, past the ${Math.round(REQUEST_TTL / 60)}-minute window` });

  const venues = [r.textile ? `Textile FX ${perDollar(r.textile)}` : "Textile FX no quote", r.uniswap ? `Uniswap ${perDollar(r.uniswap)}` : "Uniswap no quote"].join(", ");
  if (c.rate) {
    checks.push({ key: "rate", ok: true, text: `Naira rate: ${venues}. Using ${r.venue === "uniswap" ? "Uniswap" : "Textile FX"}: ${perDollar(c.rate)}` });
    checks.push({ key: "floor", ok: c.rate >= floor, text: c.rate >= floor ? `Rate is above your floor of ${perDollar(floor)}` : `Rate is below your floor of ${perDollar(floor)}` });
    const worth = (security * c.rate) / RATE_SCALE;
    const bps = c.bps ?? BOOK.securityBps;
    const needed = (debt * bps) / BPS;
    const why = bps < BOOK.securityBps ? ", set by your Self record" : "";
    checks.push({ key: "security", ok: securityCovers(security, debt, c.rate, bps), text: `Your security ${dollars(security)} is worth ${n(worth)}; the loan needs ${n(needed)} (${Number(bps) / 100}% of ${n(debt)}${why})` });
  } else {
    checks.push({ key: "rate", ok: false, text: `No naira rate yet (${venues})` });
  }

  if (c.frozen) checks.push({ key: "frozen", ok: false, text: "A loan of yours is past its due date and grace period, so new loans wait until it is repaid" });
  const personAfter = c.borrowerOpen + principal;
  checks.push({ key: "person", ok: personAfter <= c.personLimit, text: `Your open loans ${n(c.borrowerOpen)} + this ${n(principal)} = ${n(personAfter)}; your limit is ${n(c.personLimit)}` });

  const dayAfter = c.paidToday + principal;
  checks.push({ key: "daily", ok: dayAfter <= c.dailyCap, text: `Lent today ${n(c.paidToday)} + this ${n(principal)} = ${n(dayAfter)}; the daily cap is ${n(c.dailyCap)}` });

  const poolOk = c.poolAllowance >= principal && poolCanFund(principal, c);
  const held = c.poolUsdt ? `${n(c.poolCngn)} and ${dollars(c.poolUsdt)}` : n(c.poolCngn);
  checks.push({ key: "pool", ok: poolOk, text: `Lending pool holds ${held}; this loan needs ${n(principal)}` });

  const inRange = principal >= BOOK.minLoan && principal <= BOOK.maxLoan;
  checks.push({ key: "amount", ok: inRange, text: `Amount ${n(principal)} is ${inRange ? "within" : "outside"} ${n(BOOK.minLoan)}–${n(BOOK.maxLoan)}` });
  return checks;
}
