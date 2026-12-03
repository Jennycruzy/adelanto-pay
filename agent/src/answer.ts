// Answering one loan request: decide, write down the working, then act.
// The working is written before the transaction is sent, so the borrower sees
// the agent's checks while the payout is still on its way.
import { encodeFunctionData, stringToHex, type Hex } from "viem";
import { logAction, type Db, type LoanRow } from "./db.ts";
import { decide, explain, type Context, type Decision, type RateInfo } from "./decide.ts";
import { loanBookAbi } from "../../shared/abi.ts";

export type SendResult = { ok: boolean; tx?: string; code?: string; error?: string };
/** Sends one LoanBook call for the agent (through its Altana session key in production). */
export type Sender = (data: Hex) => Promise<SendResult>;

export async function answer(db: Db, loan: LoanRow, ctx: Context, rate: RateInfo, send: Sender): Promise<Decision> {
  const d = decide(loan, ctx);
  if (d.act === "wait") return d;

  const checks = explain(loan, ctx, rate);
  const detail = { rate: ctx.rate, venue: rate.venue, textile: rate.textile, uniswap: rate.uniswap, poolCngn: ctx.poolCngn, borrowerOpen: ctx.borrowerOpen };
  logAction(db, { kind: "checked", loanId: loan.id, ok: d.act === "disburse", reason: d.act === "reject" ? d.reason : undefined, detail: { ...detail, checks, decision: d.act } });

  const data =
    d.act === "disburse"
      ? encodeFunctionData({ abi: loanBookAbi, functionName: "disburse", args: [BigInt(loan.id), d.rate] })
      : encodeFunctionData({ abi: loanBookAbi, functionName: "reject", args: [BigInt(loan.id), stringToHex(d.reason, { size: 32 })] });

  let r: SendResult;
  try {
    r = await send(data);
  } catch (e: any) {
    r = { ok: false, code: e?.code ?? "error", error: String(e?.message ?? e).slice(0, 300) };
  }
  logAction(db, {
    kind: d.act,
    loanId: loan.id,
    ok: r.ok,
    tx: r.tx,
    reason: r.ok ? (d.act === "reject" ? d.reason : undefined) : (r.code ?? "error"),
    detail: { ...detail, reason: d.act === "reject" ? d.reason : undefined, error: r.error },
  });
  return d;
}
