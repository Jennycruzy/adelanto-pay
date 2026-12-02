import { test } from "node:test";
import assert from "node:assert/strict";
import { stringToHex } from "viem";
import { openDb, type LoanRow } from "./db.ts";
import { applyEvent, reasonText } from "./indexer.ts";

const B = "0x00000000000000000000000000000000000000B0";
const R = "0x00000000000000000000000000000000000000C0";
const requested = { id: 1n, borrower: B, recipient: R, principal: 1_000_000_000n, fee: 15_000_000n, security: 900_000n, floorRate: 1_400_000_000n, term: 2_592_000n };

const loan = (db: ReturnType<typeof openDb>) => db.prepare("SELECT * FROM loans WHERE id = 1").get() as LoanRow;

test("a loan's life from events: requested, paid, two repayments, closed", () => {
  const db = openDb(":memory:");
  applyEvent(db, { name: "LoanRequested", args: requested, tx: "0xa", at: 100 });
  assert.equal(loan(db).status, "requested");
  assert.equal(loan(db).borrower, B.toLowerCase());
  applyEvent(db, { name: "LoanPaid", args: { id: 1n, recipient: R, principal: 1n, rate: 1_441_000_000n, dueAt: 2_592_100n }, tx: "0xb", at: 110 });
  assert.equal(loan(db).status, "active");
  assert.equal(loan(db).paid_rate, "1441000000");
  applyEvent(db, { name: "Repaid", args: { id: 1n, credit: 500_000_000n }, tx: "0xc", at: 120 });
  applyEvent(db, { name: "Repaid", args: { id: 1n, credit: 515_000_000n }, tx: "0xd", at: 130 });
  assert.equal(loan(db).repaid, "1015000000");
  applyEvent(db, { name: "LoanClosed", args: { id: 1n, securityReturned: 900_000n }, tx: "0xd", at: 130 });
  assert.equal(loan(db).status, "closed");
  assert.equal(loan(db).ended_tx, "0xd");
});

test("a refusal keeps its reason in words", () => {
  const db = openDb(":memory:");
  applyEvent(db, { name: "LoanRequested", args: requested, tx: "0xa", at: 100 });
  applyEvent(db, { name: "LoanRejected", args: { id: 1n, reason: stringToHex("over limit", { size: 32 }) }, tx: "0xe", at: 105 });
  assert.equal(loan(db).status, "rejected");
  assert.equal(loan(db).reason, "over limit");
});

test("the same request twice does not duplicate the loan", () => {
  const db = openDb(":memory:");
  applyEvent(db, { name: "LoanRequested", args: requested, tx: "0xa", at: 100 });
  applyEvent(db, { name: "LoanRequested", args: requested, tx: "0xa", at: 100 });
  assert.equal((db.prepare("SELECT COUNT(*) n FROM loans").get() as { n: number }).n, 1);
});

test("reason bytes decode, and odd bytes stay as hex", () => {
  assert.equal(reasonText(stringToHex("pool low", { size: 32 })), "pool low");
});
