import { test } from "node:test";
import assert from "node:assert/strict";
import { creditFor, historyOf, personCredit, personRefOf, GRACE, UNVERIFIED, VERIFIED, AT_ONCE } from "./credit.ts";
import { openDb } from "./db.ts";

const N = 1_000_000n;
const ref = personRefOf(123456789n);

test("someone not verified leaves 125% and may have ₦2,000 open", () => {
  const c = creditFor(undefined, { onTime: 5, late: 0 });
  assert.equal(c.verified, false);
  assert.equal(c.bps, 12_500n);
  assert.equal(c.limit, 2_000n * N);
});

test("a verified person starts at 50% and ₦5,000", () => {
  const c = creditFor(ref, { onTime: 0, late: 0 });
  assert.equal(c.bps, 5_000n);
  assert.equal(c.limit, 5_000n * N);
  assert.equal(c.frozen, false);
});

test("each on-time repayment: 10 points less security, ₦5,000 more line, with floors and caps", () => {
  assert.equal(creditFor(ref, { onTime: 2, late: 0 }).bps, 3_000n);
  assert.equal(creditFor(ref, { onTime: 2, late: 0 }).earned, 15_000n * N);
  assert.equal(creditFor(ref, { onTime: 1, late: 0 }).limit, 10_000n * N);
  assert.equal(creditFor(ref, { onTime: 2, late: 0 }).limit, AT_ONCE, "never more open than the agent may pay out in a day");
  assert.equal(creditFor(ref, { onTime: 5, late: 0 }).bps, 0n);
  assert.equal(creditFor(ref, { onTime: 9, late: 0 }).bps, 0n);
  assert.equal(creditFor(ref, { onTime: 20, late: 0 }).earned, VERIFIED.maxLimit);
});

test("one late loan freezes the person", () => {
  assert.equal(creditFor(ref, { onTime: 4, late: 1 }).frozen, true);
});

test("the same nullifier gives the same reference; a different one does not", () => {
  assert.equal(personRefOf(123456789n), ref);
  assert.notEqual(personRefOf(987654321n), ref);
});

test("history: on time, inside grace, late, settled, overdue", () => {
  const due = 1_000;
  const h = historyOf(
    [
      { status: "closed", due_at: due, ended_at: due }, // on time
      { status: "closed", due_at: due, ended_at: due + 10 }, // inside grace: neither
      { status: "closed", due_at: due, ended_at: due + GRACE + 1 }, // late
      { status: "settled", due_at: due, ended_at: due + GRACE + 5 }, // late
      { status: "active", due_at: due, ended_at: null }, // overdue at `now`
      { status: "rejected", due_at: null, ended_at: 900 }, // never paid out
    ],
    due + GRACE + 100,
  );
  assert.deepEqual(h, { onTime: 1, late: 3 });
});

function seed() {
  const db = openDb(":memory:");
  const ins = db.prepare(
    `INSERT INTO loans (id, borrower, recipient, principal, fee, security, floor_rate, term, status, requested_at, requested_tx, due_at, ended_at, person_ref)
     VALUES (?, ?, 'r', ?, '0', '0', '0', 7, ?, 0, '0x', ?, ?, ?)`,
  );
  // agent A of the person: one repaid on time, one open ₦3,000
  ins.run(1, "0xa", String(1_000n * N), "closed", 100, 50, ref);
  ins.run(2, "0xa", String(3_000n * N), "active", 10_000, null, ref);
  // agent B of the same person: open ₦1,000
  ins.run(3, "0xb", String(1_000n * N), "requested", null, null, ref);
  // the person's own MiniPay wallet, not tagged: repaid on time
  ins.run(4, "0xhuman", String(500n * N), "closed", 100, 90, null);
  // a stranger
  ins.run(5, "0xc", String(2_000n * N), "active", 10_000, null, null);
  return db;
}

test("all of a person's agents and wallets share one line", () => {
  const db = seed();
  const c = personCredit(db, ref, ["0xHuman"], 200);
  assert.deepEqual(c.history, { onTime: 2, late: 0 });
  assert.equal(c.bps, 3_000n);
  assert.equal(c.earned, 15_000n * N);
  assert.equal(c.limit, AT_ONCE);
  assert.equal(c.open, 4_000n * N, "agent A's ₦3,000 + agent B's ₦1,000");
  assert.equal(personCredit(db, ref, ["0xhuman"], 200, 3).open, 3_000n * N, "a loan can be left out of its own check");
});

test("someone not verified is judged on their wallet alone", () => {
  const db = seed();
  const c = personCredit(db, undefined, ["0xc"], 200);
  assert.equal(c.verified, false);
  assert.equal(c.open, 2_000n * N);
  assert.equal(c.limit, UNVERIFIED.limit);
});

test("an overdue loan by any of the person's agents freezes them all", () => {
  const db = seed();
  assert.equal(personCredit(db, ref, [], 10_000 + GRACE + 1).frozen, true);
});

test("a loan from a verified person's MiniPay wallet uses their shared record", async () => {
  const { rememberPerson, creditForLoan } = await import("./credit.ts");
  const db = seed();
  rememberPerson(db, "0xHuman", ref, 258n, "human");
  const c = creditForLoan(db, { id: 99, borrower: "0xhuman" }, 200);
  assert.equal(c.verified, true);
  assert.equal(c.open, 4_000n * N);
  const stranger = creditForLoan(db, { id: 98, borrower: "0xc" }, 200);
  assert.equal(stranger.verified, false);
});

test("the at-once cap is the agent key's daily naira cap", async () => {
  const { AGENT_LIMITS } = await import("./grant.ts");
  assert.equal(AT_ONCE, BigInt(AGENT_LIMITS.cngnPerDay) * N);
});
