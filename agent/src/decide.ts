// What the agent does with a loan request. Pure: everything it needs is passed in,
// so every rule is tested. A refusal sends the borrower's security straight back.
import { BOOK, securityCovers } from "../../shared/terms.ts";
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
  poolAllowance: bigint; // cNGN the pool lets LoanBook move
  paidToday: bigint; // LoanBook.disbursedOnDay(today)
  dailyCap: bigint;
  borrowerOpen: bigint; // principal of the borrower's other requested or active loans
  personLimit: bigint;
};

export type Decision =
  | { act: "disburse"; rate: bigint }
  | { act: "reject"; reason: string }
  | { act: "wait"; reason: string };

export function decide(loan: Pick<LoanRow, "principal" | "fee" | "security" | "floor_rate" | "requested_at" | "status">, c: Context): Decision {
  if (loan.status !== "requested") return { act: "wait", reason: "not a request" };
  const principal = BigInt(loan.principal);
  const debt = principal + BigInt(loan.fee);
  const age = c.now - loan.requested_at;

  if (age > REQUEST_TTL - SEND_MARGIN) return { act: "reject", reason: "request expired" };
  if (c.borrowerOpen + principal > c.personLimit) return { act: "reject", reason: "over person limit" };
  if (c.paidToday + principal > c.dailyCap) return { act: "reject", reason: "over daily cap" };
  if (c.poolCngn < principal || c.poolAllowance < principal) return { act: "reject", reason: "pool low" };
  if (!c.rate) return { act: "wait", reason: "no rate yet" };
  if (c.rate < BigInt(loan.floor_rate)) return { act: "reject", reason: "rate below floor" };
  if (!securityCovers(BigInt(loan.security), debt, c.rate)) return { act: "reject", reason: "security short" };
  if (principal < BOOK.minLoan || principal > BOOK.maxLoan) return { act: "reject", reason: "amount out of range" };
  return { act: "disburse", rate: c.rate };
}
