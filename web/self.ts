// Self Agent ID: who is asking. Every request to the x402 endpoints is signed by
// an agent key registered in the Self Agent registry on Celo. The registry ties it
// to one real human (passport or ID scanned in the Self app, nothing revealed),
// and gives every agent of that human the same nullifier. We keep only a one-way
// hash of the nullifier (personRef), which is what the credit line is keyed on.
import { SelfAgentVerifier, HEADERS } from "@selfxyz/agent-sdk";
import { createPublicClient, http, parseAbi, type Address, type Hex } from "viem";
import { celo } from "viem/chains";
import { personRefOf } from "../agent/src/credit.ts";
import { PUBLIC_RPC } from "../shared/config.ts";

export const SELF_REGISTRY: Address = "0xaC3DF9ABf80d0F5c020C06B04Cced27763355944";
const registryAbi = parseAbi([
  "function getHumanNullifier(uint256 agentId) view returns (uint256)",
  "function ownerOf(uint256 agentId) view returns (address)",
]);
const client = createPublicClient({ chain: celo, transport: http(PUBLIC_RPC) });

// Signature, registration, proof freshness, 18+ and credentials are checked by the SDK.
// sybilLimit(0): one person may run many agents; they share one credit line instead (credit.ts).
const verifier = SelfAgentVerifier.create().network("mainnet").requireAge(18).includeCredentials().sybilLimit(0).build();

export type Asker =
  | { ok: true; agent: Address; agentId: bigint; human: Address; personRef: Hex; proofExpiresAt?: Date }
  | { ok: false; status: 401 | 403; code: string; reason: string };

/** Sanctions screening: Self reports three OFAC matches (document number, name + date of birth, name + year of birth).
 *  The name-based checks must both be clear; the document-number check is not run for every document type. */
export const ofacClear = (ofac: readonly boolean[] | undefined) => !!ofac && ofac[1] === true && ofac[2] === true;

type Headers = Record<string, string | string[] | undefined>;
const h = (hs: Headers, k: string) => {
  const v = hs[k];
  return Array.isArray(v) ? v[0] : v;
};

/** The one-way person reference of any Self agent, or undefined if it has no human proof. */
export async function personOfAgent(agentId: bigint): Promise<Hex | undefined> {
  const n = await client.readContract({ address: SELF_REGISTRY, abi: registryAbi, functionName: "getHumanNullifier", args: [agentId] }).catch(() => 0n);
  return n ? personRefOf(n) : undefined;
}

export async function whoIsAsking(headers: Headers, method: string, url: string, body: string): Promise<Asker> {
  const signature = h(headers, HEADERS.SIGNATURE);
  const timestamp = h(headers, HEADERS.TIMESTAMP);
  if (!signature || !timestamp) {
    return { ok: false, status: 401, code: "self_agent_required", reason: "This endpoint serves only agents with a Self Agent ID. Sign the request with your Self agent key (x-self-agent-signature, x-self-agent-timestamp)." };
  }
  const r = await verifier.verify({ signature, timestamp, method, url, body, keytype: h(headers, HEADERS.KEYTYPE), agentKey: h(headers, HEADERS.KEY) });
  if (!r.valid) return { ok: false, status: 401, code: "self_agent_not_verified", reason: `Self Agent ID check failed: ${r.error ?? "unknown"}` };
  if (!ofacClear(r.credentials?.ofac)) return { ok: false, status: 403, code: "screening", reason: "This agent's human did not pass sanctions screening" };
  const [nullifier, human] = await Promise.all([
    client.readContract({ address: SELF_REGISTRY, abi: registryAbi, functionName: "getHumanNullifier", args: [r.agentId] }),
    client.readContract({ address: SELF_REGISTRY, abi: registryAbi, functionName: "ownerOf", args: [r.agentId] }),
  ]);
  if (!nullifier) return { ok: false, status: 401, code: "self_agent_not_verified", reason: "No human proof for this agent" };
  return { ok: true, agent: r.agentAddress as Address, agentId: r.agentId, human, personRef: personRefOf(nullifier), proofExpiresAt: r.proofExpiresAt };
}
