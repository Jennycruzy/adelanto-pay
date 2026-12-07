// Self Agent ID: who is asking. Every request to the x402 endpoints is signed by
// an agent key registered in the Self Agent registry on Celo. The registry ties it
// to one real human (passport or ID scanned in the Self app, nothing revealed),
// and gives every agent of that human the same nullifier. We keep only a one-way
// hash of the nullifier (personRef), which is what the credit line is keyed on.
import { SelfAgentVerifier, HEADERS } from "@selfxyz/agent-sdk";
import { createPublicClient, http, parseAbi, type Address, type Hex } from "viem";
import { celo, celoSepolia } from "viem/chains";
import { personRefOf } from "../agent/src/credit.ts";
import { PUBLIC_RPC } from "../shared/config.ts";
export const SELF_NETWORK: "mainnet" | "testnet" = process.env.SELF_NETWORK === "testnet" ? "testnet" : "mainnet"; // testnet = Celo Sepolia, mock passports
export const SELF_REGISTRY: Address = SELF_NETWORK === "testnet" ? "0x043DaCac8b0771DD5b444bCC88f2f8BBDBEdd379" : "0xaC3DF9ABf80d0F5c020C06B04Cced27763355944";
const registryAbi = parseAbi([
  "function getHumanNullifier(uint256 agentId) view returns (uint256)",
  "function ownerOf(uint256 agentId) view returns (address)",
]);
const client = SELF_NETWORK === "testnet" ? createPublicClient({ chain: celoSepolia, transport: http(process.env.SELF_TESTNET_RPC ?? "https://forno.celo-sepolia.celo-testnet.org") }) : createPublicClient({ chain: celo, transport: http(PUBLIC_RPC) });

// The SDK checks signature, 5-min timestamp, replay, registration, proof freshness (expired proof = invalid) and 18+.
// sybilLimit(0): one person may run many agents; they share ONE credit line instead (credit.ts). OFAC: ofacClear below, for a 403.
const verifier = SelfAgentVerifier.create().network(SELF_NETWORK).requireAge(18).includeCredentials().sybilLimit(0).build();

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

export async function whoIsAsking(headers: Headers, method: string, url: string, body: string, deps: SelfDeps = realDeps): Promise<Asker> {
  const signature = h(headers, HEADERS.SIGNATURE);
  const timestamp = h(headers, HEADERS.TIMESTAMP);
  if (!signature || !timestamp) {
    return { ok: false, status: 401, code: "self_agent_required", reason: "This endpoint serves only agents with a Self Agent ID. Sign the request with your Self agent key (x-self-agent-signature, x-self-agent-timestamp)." };
  }
  const r = await deps.verify({ signature, timestamp, method, url, body, keytype: h(headers, HEADERS.KEYTYPE), agentKey: h(headers, HEADERS.KEY) });
  if (!r.valid) return { ok: false, status: 401, code: "self_agent_not_verified", reason: `Self Agent ID check failed: ${r.error ?? "unknown"}` };
  if (!ofacClear(r.credentials?.ofac)) return { ok: false, status: 403, code: "screening", reason: "This agent's human did not pass sanctions screening" };
  const [nullifier, human] = await Promise.all([deps.nullifierOf(r.agentId), deps.ownerOf(r.agentId)]);
  if (!nullifier) return { ok: false, status: 401, code: "self_agent_not_verified", reason: "No human proof for this agent" };
  return { ok: true, agent: r.agentAddress as Address, agentId: r.agentId, human, personRef: personRefOf(nullifier), proofExpiresAt: r.proofExpiresAt };
}

/** What whoIsAsking needs from Self; tests pass a stand-in registry. */
export type SelfDeps = {
  verify: (req: Parameters<typeof verifier.verify>[0]) => Promise<{ valid: boolean; error?: string; agentAddress: string; agentId: bigint; credentials?: { ofac?: readonly boolean[] }; proofExpiresAt?: Date }>;
  nullifierOf: (agentId: bigint) => Promise<bigint>;
  ownerOf: (agentId: bigint) => Promise<Address>;
};
const realDeps: SelfDeps = {
  verify: (r) => verifier.verify(r) as any,
  nullifierOf: (agentId) => client.readContract({ address: SELF_REGISTRY, abi: registryAbi, functionName: "getHumanNullifier", args: [agentId] }),
  ownerOf: (agentId) => client.readContract({ address: SELF_REGISTRY, abi: registryAbi, functionName: "ownerOf", args: [agentId] }),
};
