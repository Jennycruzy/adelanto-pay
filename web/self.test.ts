import { test } from "node:test";
import assert from "node:assert/strict";
import { ofacClear, whoIsAsking } from "./self.ts";

test("sanctions screening needs both name checks clear", () => {
  assert.equal(ofacClear([false, true, true]), true);
  assert.equal(ofacClear([true, true, true]), true);
  assert.equal(ofacClear([true, false, true]), false);
  assert.equal(ofacClear([true, true, false]), false);
  assert.equal(ofacClear(undefined), false);
});

test("an unsigned request is turned away before any chain read", async () => {
  const r = await whoIsAsking({}, "POST", "https://pay.adelanto.space/x402/advance", "{}");
  assert.equal(r.ok, false);
  assert.equal(!r.ok && r.status, 401);
  assert.equal(!r.ok && r.code, "self_agent_required");
});
