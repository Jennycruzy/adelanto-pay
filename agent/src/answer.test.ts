import { test } from "node:test";
import assert from "node:assert/strict";
import { openDb, type LoanRow } from "./db.ts";
import { answer } from "./answer.ts";
import { PERSON_LIMIT, type Context } from "./decide.ts";
import { loanTerms } from "../../shared/terms.ts";

const RATE = 1_441_000_000n;
const t = loanTerms(1_000_000_000n, RATE, 30);
const loan: LoanRow = {
  id: 7, borrower: "0xb", recipient: "0xr", principal: String(t.principal), fee: String(t.fee), security: String(t.security),
  floor_rate: String(t.floorRate), term: 30 * 86_400, status: "requested", repaid: "0", requested_at: 1_000, requested_tx: "0xreq",
  paid_at: null, paid_tx: null, paid_rate: null, due_at: null, ended_at: null, ended_tx: null, reason: null,
};
const ctx: Context = { now: 1_010, rate: RATE, poolCngn: 13_000_000_000n, poolAllowance: 50_000_000_000n, paidToday: 0n, dailyCap: 10_000_000_000n, borrowerOpen: 0n, personLimit: PERSON_LIMIT };
const rows = (db: ReturnType<typeof openDb>) => db.prepare("SELECT kind, ok, tx, reason, detail FROM actions ORDER BY id").all() as any[];

test("the working is written before the payout is sent, then the payout", async () => {
  const db = openDb(":memory:");
  let seenBeforeSend = 0;
  await answer(db, loan, ctx, { venue: "textile", textile: RATE }, async () => {
    seenBeforeSend = rows(db).length;
    return { ok: true, tx: "0xpaid" };
  });
  const r = rows(db);
  assert.equal(seenBeforeSend, 1);
  assert.deepEqual(r.map((x) => x.kind), ["checked", "disburse"]);
  assert.equal(JSON.parse(r[0].detail).checks.length, 8);
  assert.equal(r[1].tx, "0xpaid");
});

test("a refusal records its reason and the refusal transaction", async () => {
  const db = openDb(":memory:");
  await answer(db, loan, { ...ctx, poolCngn: 1n }, {}, async () => ({ ok: true, tx: "0xrej" }));
  const r = rows(db);
  assert.deepEqual(r.map((x) => [x.kind, x.reason]), [["checked", "pool low"], ["reject", "pool low"]]);
});

test("a send that throws is recorded as a failed action, not lost", async () => {
  const db = openDb(":memory:");
  await answer(db, loan, ctx, {}, async () => {
    throw Object.assign(new Error("relay down"), { code: "relay_error" });
  });
  const r = rows(db);
  assert.equal(r[1].ok, 0);
  assert.equal(r[1].reason, "relay_error");
});

test("nothing is written while the agent waits for a rate", async () => {
  const db = openDb(":memory:");
  const d = await answer(db, loan, { ...ctx, rate: undefined }, {}, async () => ({ ok: true }));
  assert.equal(d.act, "wait");
  assert.equal(rows(db).length, 0);
});
