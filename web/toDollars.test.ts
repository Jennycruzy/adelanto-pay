import { test } from "node:test";
import assert from "node:assert/strict";
import { fromDataSuffix } from "@celo/attribution-tags";
import { openDb } from "../agent/src/db.ts";
import { withOurTag } from "../agent/src/textile.ts";
import { TAG } from "../shared/tag.ts";
import { paidView, toDollarsDone, toDollarsQuote } from "./toDollars.ts";

function db() {
  const d = openDb(":memory:");
  d.prepare(`INSERT INTO loans (id, borrower, recipient, principal, fee, security, floor_rate, term, status, requested_at, requested_tx, due_at, ended_at, paid_at, paid_tx)
     VALUES (?, ?, ?, ?, '0', '0', '0', 7, ?, 0, '0x', 0, NULL, ?, ?)`).run(
    102, "0x06cdf971646db5896591e2a505c736e082ee7730", "0xbfe63a9fa15efb058328fee16addd21f325e6af5", String(2_000n * 1_000_000n), "active", 1796428905, "0xcd97",
  );
  d.prepare(`INSERT INTO loans (id, borrower, recipient, principal, fee, security, floor_rate, term, status, requested_at, requested_tx, due_at, ended_at)
     VALUES (103, '0xa', '0xb', '1', '0', '0', '0', 7, 'requested', 0, '0x', 0, NULL)`).run();
  return d;
}

test("the recipient's page shows a paid loan: amount, wallet paid, proof", () => {
  const v = paidView(db(), 102);
  assert.equal(v.loan, 102);
  assert.equal(v.naira, String(2_000n * 1_000_000n));
  assert.equal(v.recipient, "0xBfE63A9FA15Efb058328fEe16adDd21f325E6Af5");
  assert.equal(v.paidTx, "0xcd97");
});

test("a loan not paid yet, or no loan, has no recipient page", () => {
  assert.throws(() => paidView(db(), 103), /no payment/);
  assert.throws(() => paidView(db(), 999), /no payment/);
  assert.throws(() => paidView(db(), -1), /loan/);
});

test("a recipient's own swap carries our tag but not Altana's: Altana is only the lending pool's key", () => {
  const swap = withOurTag("0x12345678", false);
  assert.deepEqual(fromDataSuffix(swap)?.codes, [TAG]);
  assert.ok(fromDataSuffix(withOurTag("0x12345678"))?.codes.includes("altana"), "the pool's own sends still say Altana");
});

test("the conversion endpoints check what they are given before touching the chain", async () => {
  await assert.rejects(toDollarsQuote({ taker: "nope" }), /taker/);
  await assert.rejects(toDollarsDone(db(), { taker: "0xBfE63A9FA15Efb058328fEe16adDd21f325E6Af5", tx: "0x12" }), /tx/);
});
