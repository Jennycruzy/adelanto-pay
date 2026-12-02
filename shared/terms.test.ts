import { test } from "node:test";
import assert from "node:assert/strict";
import { loanTerms, securityCovers, minSecurity, BOOK, RATE_SCALE } from "./terms.ts";

const RATE = 1_441_000_000n; // ₦1,441 per $

test("₦1,000 for 30 days: fee, security and auto-repay cap", () => {
  const t = loanTerms(1_000_000_000n, RATE, 30);
  assert.equal(t.fee, 15_000_000n); // ₦15
  assert.equal(t.debt, 1_015_000_000n);
  // 125% of ₦1,015 at ₦1,441 = $0.8805, plus 3% headroom
  assert.ok(t.security > 880_000n && t.security < 910_000n, `security ${t.security}`);
  assert.equal(t.floorRate, (RATE * 97n) / 100n);
  assert.ok(t.autoRepayMax * t.floorRate >= t.debt * RATE_SCALE);
  assert.equal(t.approve, t.security + t.autoRepayMax);
});

test("the security passes the contract's test at the quoted rate and after a 2% naira move", () => {
  for (const p of [BOOK.minLoan, 1_234_567_891n, BOOK.maxLoan]) {
    const t = loanTerms(p, RATE, 7);
    assert.ok(securityCovers(t.security, t.debt, RATE));
    assert.ok(securityCovers(t.security, t.debt, (RATE * 98n) / 100n));
    assert.ok(!securityCovers(minSecurity(t.debt, RATE) - 1n, t.debt, RATE));
  }
});

test("out-of-range amounts and terms are refused", () => {
  assert.throws(() => loanTerms(BOOK.minLoan - 1n, RATE, 30));
  assert.throws(() => loanTerms(BOOK.maxLoan + 1n, RATE, 30));
  assert.throws(() => loanTerms(BOOK.minLoan, RATE, 0));
  assert.throws(() => loanTerms(BOOK.minLoan, RATE, 31));
  assert.throws(() => loanTerms(BOOK.minLoan, 0n, 30));
});

test("settings match the deployed contract record", async () => {
  const { readFileSync } = await import("node:fs");
  const d = JSON.parse(readFileSync(new URL("../deployments/celo.json", import.meta.url), "utf8")).LoanBook.settings;
  assert.equal(BigInt(d.feeBps), BOOK.feeBps);
  assert.equal(BigInt(d.securityBps), BOOK.securityBps);
  assert.equal(BigInt(d.settleBelowBps), BOOK.settleBelowBps);
  assert.equal(d.minLoan, "500 cNGN");
  assert.equal(d.maxLoan, "3000 cNGN");
});
