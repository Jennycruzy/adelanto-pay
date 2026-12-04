import { test } from "node:test";
import assert from "node:assert/strict";
import { privateKeyToAccount } from "viem/accounts";
import { openDb } from "../agent/src/db.ts";
import { agentLimitRefusal, agentOpen, ensureAgentLimits, ensurePersonStops, limitMessage, limitOf, personStopped, setLimit, setStopAll, stopMessage, stoppedRefusal } from "./myAgents.ts";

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

test("stop all: the person signs one message that covers every agent, now and later, and leaves repaying open", () => {
  const w = human.address;
  const stop = stopMessage(w, true, 9);
  assert.equal(stop, `ADELANTO: stop all my AI agents.\nNone of my Self agents, now or any I register later, may borrow until I resume them. Repaying stays open.\nWallet: ${w}\nTime: 9`);
  assert.match(stopMessage(w, false, 9), /^ADELANTO: resume my AI agents\./);
  const r = stoppedRefusal(301);
  assert.equal(r.status, 403);
  assert.equal(r.code, "person_stopped_agents");
  assert.match(r.reason, /Self agent #301 .*stopped all their AI agents.*Repaying is still open/);
});

test("stop all is kept on the person, so an agent registered after the stop is refused too, until the person resumes", () => {
  const d = db();
  ensurePersonStops(d);
  const person = "0xPERSON";
  assert.equal(personStopped(d, person), false);
  d.prepare("INSERT INTO person_stops (person_ref, stopped, set_by, set_at, signature) VALUES (?, 1, 'w', 1, 's')").run(person.toLowerCase());
  assert.equal(personStopped(d, "0xperson"), true, "any agent whose Self nullifier maps to this person, whenever it was registered");
  assert.equal(personStopped(d, "0xsomeoneelse"), false, "other people are not touched");
  d.prepare("UPDATE person_stops SET stopped = 0 WHERE person_ref = ?").run(person.toLowerCase());
  assert.equal(personStopped(d, person), false);
});

test("stop all needs the wallet's own signature, a fresh time and a linked wallet", async () => {
  const d = db();
  const at = 1_000_000;
  const signature = await human.signMessage({ message: stopMessage(human.address, true, at) });
  await assert.rejects(setStopAll(d, { address: human.address, stopped: true, at, signature }, at + 601), /expired/);
  await assert.rejects(setStopAll(d, { address: human.address, stopped: false, at, signature }, at), /signature/, "a stop signature cannot be replayed as a resume");
  await assert.rejects(setStopAll(d, { address: human.address, stopped: true, at, signature }, at), /Verify with Self/);
});
