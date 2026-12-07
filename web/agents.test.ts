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

import { openDb } from "../agent/src/db.ts";
import { rememberPerson, VERIFIED } from "../agent/src/credit.ts";
import { ensureAgentLimits, ensurePersonStops } from "./myAgents.ts";
import { advance } from "./agents.ts";

const AGENT_258 = "0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65" as const;
const AGENT_261 = "0x9965507D1a55bcC2695C58ba16FB37d819B0A4dc" as const;
const OWNER = "0x0D11E997aFCa7723e4216579c48Bf3842555ad46" as const;
const PAID_TO = "0x4528000000000000000000000000000000002bb5";

function personWithTwoAgents() {
  const d = openDb(":memory:");
  ensureAgentLimits(d);
  ensurePersonStops(d);
  rememberPerson(d, AGENT_258, ref, 258n, "agent");
  rememberPerson(d, AGENT_261, ref, 261n, "agent");
  // Agent #258 already has the person's whole first line open.
  d.prepare(`INSERT INTO loans (id, borrower, recipient, principal, fee, security, floor_rate, term, status, requested_at, requested_tx, due_at, ended_at, person_ref)
     VALUES (101, ?, ?, ?, '0', '0', '0', 7, 'active', 0, '0x', ?, NULL, ?)`).run(AGENT_258.toLowerCase(), PAID_TO, String(VERIFIED.firstLimit), Math.floor(Date.now() / 1000) + 86_400, ref);
  return d;
}
const asked = (agent: `0x${string}`, agentId: bigint) => ({ ok: true as const, agent, agentId, human: OWNER, personRef: ref });

test("a second agent of the same person shares the line: over it, 429 over_person_line before any payment", async () => {
  const d = personWithTwoAgents();
  const r = await advance(d, asked(AGENT_261, 261n), { recipient: PAID_TO, naira: 1000 }, undefined, "https://pay.adelanto.space/x402/advance");
  assert.equal(r.status, 429);
  assert.equal((r.body as any).error, "over_person_line");
  assert.match((r.body as any).reason, /across all their agents and wallets/);
  const logged = d.prepare("SELECT kind, reason, detail FROM actions").all() as { kind: string; reason: string; detail: string }[];
  assert.deepEqual(logged.map((a) => [a.kind, a.reason]), [["x402_refused", "over_person_line"]], "logged for the agent page; nothing else happened");
  assert.match(logged[0].detail, /"agentId":"261"/);
});

test("when the person taps Stop all, every agent of theirs gets 403 person_stopped_agents", async () => {
  const d = personWithTwoAgents();
  // The signed Stop all (checked in myAgents.test.ts) is stored like this.
  d.prepare("INSERT INTO person_stops (person_ref, stopped, set_by, set_at, signature) VALUES (?, 1, ?, 1, '0x')").run(ref.toLowerCase(), OWNER.toLowerCase());
  const r = await advance(d, asked(AGENT_261, 261n), { recipient: PAID_TO, naira: 100 }, undefined, "https://pay.adelanto.space/x402/advance");
  assert.equal(r.status, 403);
  assert.equal((r.body as any).error, "person_stopped_agents");
});
