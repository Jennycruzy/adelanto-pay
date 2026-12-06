import { test } from "node:test";
import assert from "node:assert/strict";
import { fromDataSuffix } from "@celo/attribution-tags";
import { openDb } from "../agent/src/db.ts";
import { withOurTag } from "../agent/src/textile.ts";
import { TAG } from "../shared/tag.ts";
import { paidView, quoteFor, toDollarsDone, toDollarsQuote, whenMs } from "./toDollars.ts";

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

const fakeQuote = (sell: bigint, expiresAt: string) => ({
  rfqId: "rfq_1", status: "firm",
  quote: { sellAmount: sell.toString(), buyAmount: "1370953", feeAmount: "0", takerPays: "0", rateRay: "0", expiresAt, reactor: "0x0000000000000000000000000000000000000001", taker: "0x0000000000000000000000000000000000000002" },
  transactions: { swap: { to: "0x0000000000000000000000000000000000000001", data: "0x12345678", value: "0", chainId: 42220 } },
}) as any;

test("a second tap gets the same firm quote back while it is still good, instead of a held-funds failure", async () => {
  const taker = "0x00000000000000000000000000000000000000a1" as const;
  const now = Date.parse("2026-12-06T07:00:00Z");
  let asked = 0;
  const get = (async () => { asked++; return { ok: true as const, quote: fakeQuote(2_000_000_000n, "2026-12-06T07:02:00Z") }; }) as any;
  const a = await quoteFor(taker, 2_000_000_000n, undefined, now, get);
  const b = await quoteFor(taker, 2_000_000_000n, undefined, now + 60_000, get);
  assert.equal(a.status, 200);
  assert.equal(b.status, 200);
  assert.equal(asked, 1, "Textile is asked once");
  await quoteFor(taker, 2_000_000_000n, undefined, now + 110_000, get); // under 20 s left: ask again
  assert.equal(asked, 2);
  await quoteFor(taker, 1_000_000_000n, undefined, now, get); // a different amount: ask again
  assert.equal(asked, 3);
});

test("naira held by an earlier quote we do not have says how long to wait, not 'no price'", async () => {
  const now = Date.parse("2026-12-06T07:00:00Z");
  const get = (async () => ({ ok: false as const, status: 400, needProof: false, error: { details: { reason: "insufficient_funds", required: "2000000000", available: "2000000000", committed: "2000000000", reservedUntil: "2026-12-06T07:00:45Z" } } })) as any;
  const r = await quoteFor("0x00000000000000000000000000000000000000b2", 2_000_000_000n, undefined, now, get);
  assert.equal(r.status, 409);
  assert.match((r.body as any).reason, /45 seconds/);
  const none = (async () => ({ ok: false as const, status: 503, needProof: false, error: { code: "no_liquidity" } })) as any;
  assert.equal((await quoteFor("0x00000000000000000000000000000000000000b3", 2_000_000_000n, undefined, now, none)).status, 503);
});

test("Textile times read as seconds, milliseconds or ISO", () => {
  assert.equal(whenMs(1796428905), 1796428905000);
  assert.equal(whenMs(1796428905000), 1796428905000);
  assert.equal(whenMs("2026-12-06T07:00:45Z"), Date.parse("2026-12-06T07:00:45Z"));
});
