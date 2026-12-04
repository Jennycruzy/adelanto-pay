import { test } from "node:test";
import assert from "node:assert/strict";
import { decodeFunctionData, getAddress, keccak256 } from "viem";
import { openDb } from "./db.ts";
import { runJobs, MAX_TRIES } from "./jobs.ts";
import { loanBookAbi } from "../../shared/abi.ts";

const AGENT = "0xD5d64280bC65fF1eAA1A3d8262EdCf14f0B8F529";
const SHOP = "0x4528000000000000000000000000000000002bb5";
const REF = "0x509a787400000000000000000000000000000000000000000000000000000001";
const PAY = "0x" + "ab".repeat(32);

function db1() {
  const db = openDb(":memory:");
  db.prepare(
    `INSERT INTO agent_jobs (at, kind, agent, agent_id, person_ref, recipient, principal, security, floor_rate, term, bps, usdt, rate, pay_tx)
     VALUES (1, 'open', ?, 258, ?, ?, '1000000000', '400000', '1396800000', 7, 5000, '400000', '1440000000', ?)`,
  ).run(AGENT, REF, SHOP, PAY);
  return db;
}

test("an open job sends openLoanFor with the agent, recipient and person, then links the loan", async () => {
  const db = db1();
  const sent: `0x${string}`[] = [];
  await runJobs(db, async (d) => (sent.push(d), { ok: true, tx: "0xopen" }));
  const call = decodeFunctionData({ abi: loanBookAbi, data: sent[0] });
  assert.equal(call.functionName, "openLoanFor");
  assert.deepEqual(call.args, [AGENT, getAddress(SHOP), 1_000_000_000n, 400_000n, 1_396_800_000n, 7 * 86_400, REF]);
  assert.equal((db.prepare("SELECT state FROM agent_jobs").get() as any).state, "sent");
  db.prepare(`INSERT INTO loans (id, borrower, recipient, principal, fee, security, floor_rate, term, status, requested_at, requested_tx)
    VALUES (7, ?, ?, '1000000000', '15000000', '400000', '1396800000', 604800, 'requested', 2, '0xOPEN')`).run(AGENT.toLowerCase(), SHOP);
  await runJobs(db, async () => ({ ok: true }));
  assert.deepEqual({ ...(db.prepare("SELECT state, loan_id FROM agent_jobs").get() as any) }, { state: "done", loan_id: 7 });
  assert.equal(sent.length, 1, "never opened twice");
});

test("a repay job records the payment against the loan with the x402 settlement as reference", async () => {
  const db = openDb(":memory:");
  db.prepare(`INSERT INTO agent_jobs (at, kind, agent, agent_id, person_ref, loan_id, usdt, rate, pay_tx) VALUES (1, 'repay', ?, 258, ?, 7, '705000', '1440000000', ?)`).run(AGENT, REF, PAY);
  let data: `0x${string}` = "0x";
  await runJobs(db, async (d) => ((data = d), { ok: true, tx: "0xrec" }));
  const call = decodeFunctionData({ abi: loanBookAbi, data });
  assert.equal(call.functionName, "recordRepayment");
  assert.deepEqual(call.args, [7n, 705_000n, 1_440_000_000n, keccak256(PAY as `0x${string}`)]);
  assert.equal((db.prepare("SELECT state FROM agent_jobs").get() as any).state, "done");
});

test("a job that keeps failing stops after a few tries and is logged each time", async () => {
  const db = db1();
  for (let i = 0; i < MAX_TRIES + 2; i++) await runJobs(db, async () => ({ ok: false, code: "REVERTED" }));
  const j = db.prepare("SELECT state, tries, reason FROM agent_jobs").get() as any;
  assert.deepEqual({ ...j }, { state: "failed", tries: MAX_TRIES, reason: "REVERTED" });
  assert.equal((db.prepare("SELECT COUNT(*) n FROM actions WHERE kind = 'x402_open' AND ok = 0").get() as any).n, MAX_TRIES);
});
