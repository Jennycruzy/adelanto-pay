import { test } from "node:test";
import assert from "node:assert/strict";
import { creditFor } from "../agent/src/credit.ts";
import { describe, standingView } from "./agents.ts";

const ref = "0x" + "ab".repeat(32) as `0x${string}`;
const N = 1_000_000n;

test("a standing check says how the person repays, never who they are", () => {
  assert.deepEqual(standingView({ ...creditFor(ref, { onTime: 0, late: 0 }), open: 0n }), { standing: "new", repaidOnTime: 0, late: 0, loanOpenNow: false });
  assert.deepEqual(standingView({ ...creditFor(ref, { onTime: 2, late: 0 }), open: 500n * N }), { standing: "good", repaidOnTime: 2, late: 0, loanOpenNow: true });
  assert.equal(standingView({ ...creditFor(ref, { onTime: 3, late: 1 }), open: 0n }).standing, "frozen");
  const keys = Object.keys(standingView({ ...creditFor(ref, { onTime: 1, late: 0 }), open: 0n }));
  assert.deepEqual(keys.sort(), ["late", "loanOpenNow", "repaidOnTime", "standing"]);
});

test("the service description lists the standing check, says borrowing needs Self and the reads are open", () => {
  const d = describe();
  assert.ok(Object.keys(d.endpoints).includes("GET /x402/standing?agent=ID"));
  assert.match(d.who, /^To borrow or repay, an agent must be registered in Self Agent ID/);
  assert.match(d.who, /open to any x402 payer/);
});
