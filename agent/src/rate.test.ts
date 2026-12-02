import { test } from "node:test";
import assert from "node:assert/strict";
import { rateFrom } from "./rate.ts";

test("rate from a trade: ₦10,000 for $6.92 is about ₦1,445 per dollar", () => {
  assert.equal(rateFrom(10_000_000_000n, 6_920_000n), 1_445_086_705n);
});
