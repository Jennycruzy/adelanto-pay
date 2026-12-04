// Work that agents paid for over x402 (web/agents.ts), carried out on Celo by the
// lending agent through its Altana session key:
//  - open:  the agent paid its security to the pool; open its loan in LoanBook
//           (openLoanFor). The loan then goes through the same checks as any other.
//  - repay: the agent paid what it owed to the pool; record it against the loan
//           (recordRepayment), which closes it and sends the security back to the agent.
import { encodeFunctionData, keccak256, type Address, type Hex } from "viem";
import { loanBookAbi } from "../../shared/abi.ts";
import { logAction, type Db } from "./db.ts";
import type { Sender } from "./answer.ts";

export const MAX_TRIES = 3;

export type Job = {
  id: number; kind: "open" | "repay"; agent: string; agent_id: number; person_ref: string;
  recipient: string | null; principal: string | null; security: string | null; floor_rate: string | null; term: number | null; bps: number | null;
  loan_id: number | null; usdt: string; rate: string | null; pay_tx: string; state: string; tries: number;
};

export function callFor(j: Job): Hex {
  if (j.kind === "open")
    return encodeFunctionData({
      abi: loanBookAbi,
      functionName: "openLoanFor",
      args: [j.agent as Address, j.recipient as Address, BigInt(j.principal!), BigInt(j.security!), BigInt(j.floor_rate!), j.term! * 86_400, j.person_ref as Hex],
    });
  return encodeFunctionData({
    abi: loanBookAbi,
    functionName: "recordRepayment",
    args: [BigInt(j.loan_id!), BigInt(j.usdt), BigInt(j.rate!), keccak256(j.pay_tx as Hex)],
  });
}

/** Carry out every paid job, oldest first. A job that keeps failing is marked failed and shown on /agent. */
export async function runJobs(db: Db, send: Sender): Promise<number> {
  linkOpened(db);
  const jobs = db.prepare("SELECT * FROM agent_jobs WHERE state = 'paid' ORDER BY id").all() as Job[];
  for (const j of jobs) {
    let r;
    try {
      r = await send(callFor(j));
    } catch (e: any) {
      r = { ok: false, code: "error", error: String(e?.message ?? e).slice(0, 300) };
    }
    if (r.ok) {
      db.prepare("UPDATE agent_jobs SET state = ?, result_tx = ?, tries = tries + 1 WHERE id = ?").run(j.kind === "open" ? "sent" : "done", r.tx ?? null, j.id);
    } else {
      const failed = j.tries + 1 >= MAX_TRIES;
      db.prepare("UPDATE agent_jobs SET tries = tries + 1, state = ?, reason = ? WHERE id = ?").run(failed ? "failed" : "paid", r.code ?? "error", j.id);
    }
    logAction(db, { kind: j.kind === "open" ? "x402_open" : "x402_repay", loanId: j.loan_id ?? undefined, ok: r.ok, tx: r.tx, reason: r.ok ? undefined : (r.code ?? "error"), detail: { job: j.id, agentId: j.agent_id, paid: j.pay_tx, usdt: j.usdt, error: r.ok ? undefined : r.error } });
  }
  return jobs.length;
}

/** Once the indexer has the loan an open job created, point the job at it. */
export function linkOpened(db: Db) {
  db.prepare(
    `UPDATE agent_jobs SET loan_id = (SELECT id FROM loans WHERE lower(loans.requested_tx) = lower(agent_jobs.result_tx)), state = 'done'
     WHERE kind = 'open' AND state = 'sent' AND EXISTS (SELECT 1 FROM loans WHERE lower(loans.requested_tx) = lower(agent_jobs.result_tx))`,
  ).run();
}
