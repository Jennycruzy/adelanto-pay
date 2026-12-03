import { test } from "node:test";
import assert from "node:assert/strict";
import { planCollect } from "./collect.ts";

const base = { inflow: 500_000n, balance: 2_000_000n, allowance: 720_000n, toClose: 700_000n, rate: 1_448_000_000n, floor: 1_405_000_000n };

test("an inflow is collected in full when the allowance and the debt cover it", () => {
  assert.deepEqual(planCollect(base), { act: "collect", amount: 500_000n });
});

test("never more than the allowance, the debt, or what is still in the wallet", () => {
  assert.deepEqual(planCollect({ ...base, inflow: 5_000_000n }), { act: "collect", amount: 700_000n }); // debt
  assert.deepEqual(planCollect({ ...base, inflow: 5_000_000n, allowance: 300_000n }), { act: "collect", amount: 300_000n });
  assert.deepEqual(planCollect({ ...base, balance: 100_000n }), { act: "collect", amount: 100_000n });
});

test("a rate below the borrower's floor waits instead of collecting", () => {
  assert.deepEqual(planCollect({ ...base, rate: base.floor - 1n }), { act: "hold", reason: "rate below your floor" });
  assert.equal(planCollect({ ...base, rate: undefined }).act, "hold");
});

test("no allowance, nothing owed, or an emptied wallet each close the inflow with a reason", () => {
  assert.deepEqual(planCollect({ ...base, allowance: 0n }), { act: "skip", reason: "no auto-repay allowance left; repay in the app" });
  assert.deepEqual(planCollect({ ...base, toClose: 0n }), { act: "skip", reason: "nothing owed" });
  assert.deepEqual(planCollect({ ...base, balance: 0n }), { act: "skip", reason: "the dollars already left the wallet" });
});
