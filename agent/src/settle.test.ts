import { test } from "node:test";
import assert from "node:assert/strict";
import { decodeFunctionData } from "viem";
import { loanBookAbi } from "../../shared/abi.ts";
import { openDb } from "./db.ts";
import { GRACE } from "./credit.ts";
import { planSettle, settleOverdue } from "./settle.ts";

const due = 1_797_000_000;
const loan = { id: 103, status: "active", due_at: due, floor_rate: "1400000000" };

test("a loan is closed from its security only after the due date and the 3-day grace", () => {
  assert.equal(planSettle(loan, 1_460_000_000n, due + 60).act, "wait");
  assert.equal(planSettle(loan, 1_460_000_000n, due + GRACE).act, "wait");
  assert.equal(planSettle(loan, 1_460_000_000n, due + GRACE + 600).act, "settle");
});

test("never below the borrower's floor, never without a rate, never a closed or earlier-book loan", () => {
  const late = due + GRACE + 600;
  assert.deepEqual(planSettle(loan, 1_300_000_000n, late), { act: "wait", reason: "rate below the borrower's floor" });
  assert.equal(planSettle(loan, undefined, late).act, "wait");
  assert.equal(planSettle({ ...loan, status: "closed" }, 1_460_000_000n, late).act, "wait");
  assert.equal(planSettle({ ...loan, id: 1 }, 1_460_000_000n, late).act, "wait");
});

test("the agent sends LoanBook.settle for an overdue loan, once an hour at most, and records it", async () => {
  const db = openDb(":memory:");
  db.prepare(`INSERT INTO loans (id, borrower, recipient, principal, fee, security, floor_rate, term, status, requested_at, requested_tx, due_at)
     VALUES (104, '0xb', '0xc', '1000000000', '15000000', '900000', '1400000000', 604800, 'active', 0, '0x', ?)`).run(due);
  const sent: `0x${string}`[] = [];
  const send = () => async (data: `0x${string}`) => (sent.push(data), { ok: true, tx: "0xabc" });
  const now = (due + GRACE + 600) * 1000;
  await settleOverdue(db, 1_460_000_000n, send, now);
  await settleOverdue(db, 1_460_000_000n, send, now + 60_000);
  assert.equal(sent.length, 1);
  const call: any = decodeFunctionData({ abi: loanBookAbi as any, data: sent[0] });
  assert.equal(call.functionName, "settle");
  assert.deepEqual(call.args, [104n, 1_460_000_000n]);
  const a = db.prepare("SELECT kind, ok, tx FROM actions WHERE loan_id = 104").get() as any;
  assert.deepEqual({ ...a }, { kind: "settle", ok: 1, tx: "0xabc" });
});
