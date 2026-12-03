import { test } from "node:test";
import assert from "node:assert/strict";
import { decodeKeyUse } from "./facts.ts";
import { toRatings, feedbackCall, AGENT_ID } from "../shared/reputation.ts";

// The pool wallet's real spendInfos answer for the agent key on 3 Dec 2026 (period started 00:00 UTC).
const SPEND = "0x0000000000000000000000000000000000000000000000000000000000000020000000000000000000000000000000000000000000000000000000000000000200000000000000000000000048065fbbe25f71c9282ddf5e1cd6d6a887483d5e000000000000000000000000000000000000000000000000000000000000000200000000000000000000000000000000000000000000000000000000007a120000000000000000000000000000000000000000000000000000000000000f9355000000000000000000000000000000000000000000000000000000006b10b10000000000000000000000000000000000000000000000000000000000000f9355000000000000000000000000000000000000000000000000000000006b10b100000000000000000000000000f6829d7393dae24509eb1e52ee8e572e2e271a4f000000000000000000000000000000000000000000000000000000000000000200000000000000000000000000000000000000000000000000000002540be40000000000000000000000000000000000000000000000000000000002540be400000000000000000000000000000000000000000000000000000000006b10b10000000000000000000000000000000000000000000000000000000002540be400000000000000000000000000000000000000000000000000000000006b10b100";
const DEC3 = 1796256000;

test("key use: today's spending per token, as the wallet records it", () => {
  const [usdt, cngn] = decodeKeyUse(SPEND as any, DEC3 + 3600);
  assert.equal(usdt.token.toLowerCase(), "0x48065fbbe25f71c9282ddf5e1cd6d6a887483d5e");
  assert.equal(usdt.limit, 8_000_000n);
  assert.equal(usdt.spent, 1_020_757n);
  assert.equal(cngn.limit, 10_000_000_000n);
  assert.equal(cngn.spent, 10_000_000_000n);
});

test("key use: a period that began before today counts as nothing spent today", () => {
  for (const k of decodeKeyUse(SPEND as any, DEC3 + 86_400 + 60)) assert.equal(k.spent, 0n);
});

const B = "0x0d11e997afca7723e4216579c48bf3842555ad46";
const O = "0x1111111111111111111111111111111111111111";
test("a rating counts only from the closed loan's own borrower, tagged, in range, not revoked", () => {
  const cols = [[B, O, B, B, B], [1n, 1n, 2n, 3n, 4n], [100n, 100n, 80n, 100n, 100n], [0, 0, 0, 0, 0], ["closed-loan", "closed-loan", "closed-loan", "other", "closed-loan"], ["1", "1", "9", "1", "1"], [false, false, false, false, true]] as any;
  const r = toRatings(cols, new Map([[1, B]]));
  assert.deepEqual(r.map((x) => x.counts), [true, false, false, false, false]);
  assert.equal(r[0].stars, 5);
});

test("feedback call: 1 to 5 stars only", () => {
  assert.match(feedbackCall(1n, 5), /^0x/);
  assert.throws(() => feedbackCall(1n, 0));
  assert.throws(() => feedbackCall(1n, 6));
  assert.equal(AGENT_ID, 10212n);
});
