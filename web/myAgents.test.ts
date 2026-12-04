import { test } from "node:test";
import assert from "node:assert/strict";
import { privateKeyToAccount } from "viem/accounts";
import { openDb } from "../agent/src/db.ts";
import { agentLimitRefusal, agentOpen, ensureAgentLimits, limitMessage, limitOf, setLimit } from "./myAgents.ts";

const N = 1_000_000n;
const human = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");

function db() {
  const d = openDb(":memory:");
  ensureAgentLimits(d);
  const ins = d.prepare(`INSERT INTO loans (id, borrower, recipient, principal, fee, security, floor_rate, term, status, requested_at, requested_tx, due_at, ended_at)
     VALUES (?, ?, 'r', ?, '0', '0', '0', 7, ?, 0, '0x', ?, ?)`);
  ins.run(1, "0xa", String(2_000n * N), "active", 10_000, null);
  ins.run(2, "0xa", String(1_000n * N), "closed", 100, 50);
  return d;
}

test("the message the person signs says exactly what they set", () => {
  const w = human.address;
  assert.equal(limitMessage(w, 261, 3000, false, 9), `ADELANTO: limits for my AI agent Self #261.\nIt may have at most ₦3,000 open at once.\nWallet: ${w}\nTime: 9`);
  assert.match(limitMessage(w, 261, null, true, 9), /Blocked: it may not borrow\./);
  assert.match(limitMessage(w, 261, null, false, 9), /No limit of its own/);
});

test("an agent's own limit refuses before the person's line: blocked 403, over its cap 429", () => {
  const d = db();
  assert.equal(agentOpen(d, "0xA"), 2_000n * N, "only loans not closed count");
  assert.equal(agentLimitRefusal(undefined, 0n, 500n * N, 1), undefined);
  assert.equal(agentLimitRefusal({ cap: null, blocked: true }, 0n, 500n * N, 261)?.status, 403);
  const over = agentLimitRefusal({ cap: 2_000n * N, blocked: false }, 2_000n * N, 500n * N, 261);
  assert.equal(over?.status, 429);
  assert.equal(over?.code, "over_agent_cap");
  assert.match(over!.reason, /at most ₦2,000 open; ₦2,000 is already open/);
  assert.equal(agentLimitRefusal({ cap: 3_000n * N, blocked: false }, 2_000n * N, 500n * N, 261), undefined);
  assert.equal(limitOf(d, 261), undefined);
});

test("a limit needs the wallet's own signature, a fresh time and a linked wallet", async () => {
  const d = db();
  const at = 1_000_000;
  const signature = await human.signMessage({ message: limitMessage(human.address, 261, 3000, false, at) });
  await assert.rejects(setLimit(d, { address: human.address, agentId: 261, cap: 3000, at, signature }, at + 601), /expired/);
  await assert.rejects(setLimit(d, { address: human.address, agentId: 261, cap: 2500, at, signature }, at), /signature/);
  await assert.rejects(setLimit(d, { address: human.address, agentId: 261, cap: 3100, at, signature }, at), /cap/);
  await assert.rejects(setLimit(d, { address: human.address, agentId: 261, cap: 3000, at, signature }, at), /Verify with Self/, "the wallet must be linked to a Self record");
  assert.equal(limitOf(d, 261), undefined, "nothing stored");
});
