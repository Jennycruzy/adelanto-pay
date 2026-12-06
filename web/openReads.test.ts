import { test } from "node:test";
import assert from "node:assert/strict";
import { askerKey, askerLog, openRead } from "./openReads.ts";
import type { Asker } from "./self.ts";

const none: Asker = { ok: false, status: 401, code: "self_agent_required", reason: "no headers" };
const bad: Asker = { ok: false, status: 401, code: "self_agent_not_verified", reason: "bad signature" };
const screened: Asker = { ok: false, status: 403, code: "screening", reason: "sanctions" };
const agent: Asker = { ok: true, agent: "0x00000000000000000000000000000000000000aa", agentId: 258n, human: "0x00000000000000000000000000000000000000bb", personRef: "0x01" };

test("reads are open to a payer with no Self headers", () => {
  assert.equal(openRead(true, none), true);
});

test("borrowing and repaying stay Self-only", () => {
  assert.equal(openRead(false, none), false);
});

test("a request that carries Self headers is still checked, even for a read", () => {
  assert.equal(openRead(true, bad), false);
  assert.equal(openRead(true, screened), false);
});

test("open payers are logged by wallet, Self agents by their ID", () => {
  assert.equal(askerKey(agent), agent.ok && agent.agent);
  assert.equal(askerKey(none), "open");
  assert.deepEqual(askerLog(agent), { agentId: "258" });
  assert.deepEqual(askerLog(none, "0xabc"), { payer: "0xabc" });
  assert.deepEqual(askerLog(none), { payer: null });
});
