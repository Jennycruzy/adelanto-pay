// Overdue loans. A loan still open three days after its due date (LoanBook.GRACE) is closed from
// its security: LoanBook.settle takes only what is owed at today's rate (never below the
// borrower's floor) and sends the rest of the security back to the borrower in the same
// transaction. Dollars that reach the borrower before then still repay it as usual (collect.ts).
import { encodeFunctionData, type Hex } from "viem";
import { loanBookAbi } from "../../shared/abi.ts";
import { GRACE } from "./credit.ts";
import { logAction, type Db, type LoanRow } from "./db.ts";

/** Loans #101 and up are in the current LoanBook, the only one the agent's key may call. */
export const FIRST_CURRENT_ID = 101;
const MARGIN = 120; // seconds past the grace period, so the chain's clock has passed it too
const RETRY_MS = 60 * 60_000;

type Send = (loan: LoanRow) => (data: Hex) => Promise<{ ok: boolean; tx?: string; code?: string; error?: string }>;
const lastTry = new Map<number, number>();

export type SettlePlan = { act: "settle" } | { act: "wait"; reason: string };

export function planSettle(loan: Pick<LoanRow, "id" | "status" | "due_at" | "floor_rate">, rate: bigint | undefined, nowSec: number): SettlePlan {
  if (loan.status !== "active" || loan.due_at == null) return { act: "wait", reason: "not an open loan" };
  if (loan.id < FIRST_CURRENT_ID) return { act: "wait", reason: "earlier loan book" };
  if (nowSec <= loan.due_at + GRACE + MARGIN) return { act: "wait", reason: "not overdue" };
  if (!rate) return { act: "wait", reason: "no rate from Textile FX or Uniswap yet" };
  if (rate < BigInt(loan.floor_rate)) return { act: "wait", reason: "rate below the borrower's floor" };
  return { act: "settle" };
}

export async function settleOverdue(db: Db, rate: bigint | undefined, send: Send, nowMs = Date.now()) {
  const nowSec = Math.floor(nowMs / 1000);
  const loans = db.prepare("SELECT * FROM loans WHERE status = 'active' AND due_at IS NOT NULL AND due_at + ? < ? ORDER BY id").all(GRACE, nowSec) as LoanRow[];
  for (const loan of loans) {
    if (nowMs - (lastTry.get(loan.id) ?? 0) < RETRY_MS) continue;
    const plan = planSettle(loan, rate, nowSec);
    if (plan.act === "wait") {
      if (plan.reason !== "not overdue" && plan.reason !== "earlier loan book") {
        lastTry.set(loan.id, nowMs);
        logAction(db, { kind: "settle", loanId: loan.id, ok: false, reason: plan.reason });
      }
      continue;
    }
    lastTry.set(loan.id, nowMs);
    const data = encodeFunctionData({ abi: loanBookAbi, functionName: "settle", args: [BigInt(loan.id), rate!] } as any);
    const r = await send(loan)(data);
    logAction(db, { kind: "settle", loanId: loan.id, ok: r.ok, tx: r.tx, reason: r.ok ? undefined : (r.code ?? "settle failed"), detail: { rate: rate!.toString(), error: r.error } });
  }
}
