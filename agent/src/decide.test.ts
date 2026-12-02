import { test } from "node:test";
import assert from "node:assert/strict";
import { decide, PERSON_LIMIT, REQUEST_TTL, SEND_MARGIN, type Context } from "./decide.ts";
import { loanTerms } from "../../shared/terms.ts";

const RATE = 1_441_000_000n;
const t = loanTerms(1_000_000_000n, RATE, 30);
const loan = { principal: String(t.principal), fee: String(t.fee), security: String(t.security), floor_rate: String(t.floorRate), requested_at: 1_000, status: "requested" };
const ctx: Context = { now: 1_010, rate: RATE, poolCngn: 13_000_000_000n, poolAllowance: 50_000_000_000n, paidToday: 0n, dailyCap: 10_000_000_000n, borrowerOpen: 0n, personLimit: PERSON_LIMIT };

test("a good request is paid at the current rate", () => {
  assert.deepEqual(decide(loan, ctx), { act: "disburse", rate: RATE });
});

test("each rule refuses with its own reason", () => {
  const cases: [Partial<Context>, string][] = [
    [{ now: 1_000 + REQUEST_TTL - SEND_MARGIN + 1 }, "request expired"],
    [{ borrowerOpen: PERSON_LIMIT - 999_999_999n }, "over person limit"],
    [{ paidToday: 9_500_000_000n }, "over daily cap"],
    [{ poolCngn: 999_000_000n }, "pool low"],
    [{ poolAllowance: 0n }, "pool low"],
    [{ rate: t.floorRate - 1n }, "rate below floor"],
  ];
  for (const [c, reason] of cases) assert.deepEqual(decide(loan, { ...ctx, ...c }), { act: "reject", reason }, reason);
});

test("security that no longer covers the debt is refused", () => {
  const thin = { ...loan, security: String(t.security / 2n), floor_rate: "1" };
  assert.deepEqual(decide(thin, ctx), { act: "reject", reason: "security short" });
});

test("no rate yet: wait, unless the request is about to expire", () => {
  assert.equal(decide(loan, { ...ctx, rate: undefined }).act, "wait");
  assert.equal(decide(loan, { ...ctx, rate: undefined, now: 1_000 + REQUEST_TTL }).act, "reject");
});

test("loans that are not open requests are left alone", () => {
  assert.equal(decide({ ...loan, status: "active" }, ctx).act, "wait");
});

test("a person exactly at the limit is still served", () => {
  assert.equal(decide(loan, { ...ctx, borrowerOpen: PERSON_LIMIT - t.principal }).act, "disburse");
});
