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

// A stand-in for the Self registry: the real SDK signs the request, the stand-in answers as the chain would.
import { SelfAgent, HEADERS } from "@selfxyz/agent-sdk";
import { personRefOf } from "../agent/src/credit.ts";
import type { SelfDeps } from "./self.ts";

const KEY = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d";
const URL_ = "https://pay.adelanto.space/x402/advance";
const BODY = JSON.stringify({ recipient: "0x4528000000000000000000000000000000002bb5", naira: 1000 });
const HUMAN = "0x0D11E997aFCa7723e4216579c48Bf3842555ad46" as const;

async function signed() {
  const agent = new SelfAgent({ privateKey: KEY, network: "mainnet" });
  return (await agent.signRequest("POST", URL_, BODY)) as Record<string, string>;
}
function registry(answer: Partial<Awaited<ReturnType<SelfDeps["verify"]>>>, nullifier = 777n): SelfDeps & { seen: any[] } {
  const seen: any[] = [];
  return {
    seen,
    verify: async (req) => {
      seen.push(req);
      return { valid: true, agentAddress: "0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65", agentId: 258n, credentials: { ofac: [false, true, true] }, ...answer };
    },
    nullifierOf: async () => nullifier,
    ownerOf: async () => HUMAN,
  };
}

test("a valid signed request is served as its agent, keyed to a one-way hash of its human's nullifier", async () => {
  const headers = await signed();
  const reg = registry({});
  const r = await whoIsAsking(headers, "POST", URL_, BODY, reg);
  assert.equal(r.ok, true);
  assert.ok(r.ok);
  assert.equal(r.agentId, 258n);
  assert.equal(r.human, HUMAN);
  assert.equal(r.personRef, personRefOf(777n));
  assert.notEqual(r.personRef, "0x" + (777n).toString(16).padStart(64, "0"), "the nullifier itself is never stored");
  // The verifier gets exactly what the agent signed.
  assert.equal(reg.seen[0].signature, headers[HEADERS.SIGNATURE]);
  assert.equal(reg.seen[0].timestamp, headers[HEADERS.TIMESTAMP]);
  assert.equal(reg.seen[0].method, "POST");
  assert.equal(reg.seen[0].url, URL_);
  assert.equal(reg.seen[0].body, BODY);
});

test("a human under 18 or with an expired proof is refused with 401 and Self's reason", async () => {
  const headers = await signed();
  for (const error of ["Agent's human does not meet minimum age (18)", "Agent's human proof has expired"]) {
    const r = await whoIsAsking(headers, "POST", URL_, BODY, registry({ valid: false, error }));
    assert.equal(r.ok, false);
    assert.ok(!r.ok);
    assert.equal(r.status, 401);
    assert.equal(r.code, "self_agent_not_verified");
    assert.match(r.reason, new RegExp(error.replace(/[()]/g, "\\$&")));
  }
});

test("a human who failed sanctions screening is refused with 403 screening, even with a valid proof", async () => {
  const headers = await signed();
  for (const ofac of [[false, false, true], [false, true, false], undefined]) {
    const r = await whoIsAsking(headers, "POST", URL_, BODY, registry({ credentials: { ofac } }));
    assert.ok(!r.ok);
    assert.equal(r.status, 403);
    assert.equal(r.code, "screening");
  }
});

test("an agent with no human proof behind it is refused with 401", async () => {
  const r = await whoIsAsking(await signed(), "POST", URL_, BODY, registry({}, 0n));
  assert.ok(!r.ok);
  assert.equal(r.status, 401);
});
