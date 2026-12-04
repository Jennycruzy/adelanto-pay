import { test } from "node:test";
import assert from "node:assert/strict";
import { decide, explain, PERSON_LIMIT, REQUEST_TTL, SEND_MARGIN, type Context } from "./decide.ts";
import { loanTerms } from "../../shared/terms.ts";

const RATE = 1_441_000_000n;
const t = loanTerms(1_000_000_000n, RATE, 30);
const loan = { principal: String(t.principal), fee: String(t.fee), security: String(t.security), floor_rate: String(t.floorRate), requested_at: 1_000, status: "requested" };
const ctx: Context = { now: 1_010, rate: RATE, poolCngn: 13_000_000_000n, poolAllowance: 50_000_000_000n, paidToday: 0n, dailyCap: 10_000_000_000n, borrowerOpen: 0n, personLimit: PERSON_LIMIT };

test("a good request is paid at the current rate", () => {
  assert.deepEqual(decide(loan, ctx), { act: "disburse", rate: RATE, bps: 12_500n });
});

test("a verified person's lower security is enough, and is paid at their level", () => {
  const half = loanTerms(1_000_000_000n, RATE, 30, 5_000n);
  const l = { ...loan, security: String(half.security) };
  assert.deepEqual(decide(l, ctx), { act: "reject", reason: "security short" }, "125% for someone not verified");
  assert.deepEqual(decide(l, { ...ctx, bps: 5_000n }), { act: "disburse", rate: RATE, bps: 5_000n });
  const sec = explain(l, { ...ctx, bps: 5_000n }).find((c) => c.key === "security")!;
  assert.ok(sec.ok && sec.text.includes("50% of") && sec.text.includes("Self record"), sec.text);
});

test("a frozen person is refused, whatever else is fine", () => {
  assert.deepEqual(decide(loan, { ...ctx, frozen: true }), { act: "reject", reason: "person frozen" });
  assert.ok(explain(loan, { ...ctx, frozen: true }).some((c) => c.key === "frozen" && !c.ok));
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

test("the working shows every check with real numbers, in rule order", () => {
  const checks = explain(loan, ctx, { venue: "textile", textile: RATE, uniswap: 1_439_000_000n });
  assert.deepEqual(checks.map((c) => c.key), ["fresh", "rate", "floor", "security", "person", "daily", "pool", "amount"]);
  assert.ok(checks.every((c) => c.ok));
  assert.match(checks[1].text, /Textile FX ₦1,441\/\$, Uniswap ₦1,439\/\$\. Using Textile FX/);
  assert.match(checks.find((c) => c.key === "person")!.text, /₦0 \+ this ₦1,000 = ₦1,000; your limit is ₦2,000/);
});

test("a refused request shows what failed and what passed", () => {
  const checks = explain(loan, { ...ctx, paidToday: 9_500_000_000n });
  assert.equal(checks.find((c) => c.key === "daily")!.ok, false);
  assert.equal(checks.find((c) => c.key === "pool")!.ok, true);
  // The working agrees with the decision.
  assert.deepEqual(decide(loan, { ...ctx, paidToday: 9_500_000_000n }), { act: "reject", reason: "over daily cap" });
});

test("every refusal reason has a failing check", () => {
  const cases: [Partial<Context>, string][] = [
    [{ now: 1_000 + REQUEST_TTL }, "fresh"],
    [{ borrowerOpen: PERSON_LIMIT }, "person"],
    [{ paidToday: 9_500_000_000n }, "daily"],
    [{ poolCngn: 1n }, "pool"],
    [{ rate: t.floorRate - 1n }, "floor"],
  ];
  for (const [c, key] of cases) assert.equal(explain(loan, { ...ctx, ...c }).find((x) => x.key === key)!.ok, false, key);
});

test("a pool holding dollars can fund a loan it will convert", () => {
  assert.equal(decide(loan, { ...ctx, poolCngn: 0n, poolUsdt: 1_000_000n }).act, "disburse");
  assert.deepEqual(decide(loan, { ...ctx, poolCngn: 0n, poolUsdt: 100_000n }), { act: "reject", reason: "pool low" });
});
