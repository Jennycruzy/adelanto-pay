// Facts the agent page reads from the chain, refreshed once a minute: how much of today's limit the
// agent's Altana key has used (the wallet keeps this itself), and the agent's ERC-8004 ratings.
import { decodeAbiParameters, encodeFunctionData, parseAbi, type Address, type Hex } from "viem";
import { chainClient } from "../agent/src/chain.ts";
import type { Db } from "../agent/src/db.ts";
import { AGENT_ID, REPUTATION, reputationAbi, toRatings, type Rating } from "../shared/reputation.ts";

export const POOL: Address = "0xc6972969D87914DB0a2B5533b9f948dC5a139518";
/** keyHash of the agent's session key on the pool wallet (deployments/celo.json setup.agentKey). */
export const AGENT_KEY_HASH: Hex = "0xb5302415b6e684094418f116d8bb08a01d5ad9e0d9ce90fea1e79a5edfc8c15c";

export type KeyUse = { token: Address; limit: bigint; spent: bigint; periodStart: number };

const spendInfosCall = encodeFunctionData({ abi: parseAbi(["function spendInfos(bytes32 keyHash) view"]), functionName: "spendInfos", args: [AGENT_KEY_HASH] });
const SPEND_INFO = [{ type: "tuple[]", components: [
  { name: "token", type: "address" }, { name: "period", type: "uint8" }, { name: "limit", type: "uint256" }, { name: "spent", type: "uint256" },
  { name: "lastUpdated", type: "uint256" }, { name: "currentSpent", type: "uint256" }, { name: "current", type: "uint256" },
] }] as const;

/** Decode the wallet's spendInfos answer. A period that started before today means nothing is spent yet today. */
export function decodeKeyUse(data: Hex, nowSec: number): KeyUse[] {
  const [rows] = decodeAbiParameters(SPEND_INFO, data);
  const today = Math.floor(nowSec / 86_400) * 86_400;
  return rows.map((r) => ({ token: r.token, limit: r.limit, spent: Number(r.current) >= today ? r.currentSpent : 0n, periodStart: today }));
}

export async function readKeyUse(): Promise<KeyUse[]> {
  const r = await chainClient.call({ to: POOL, data: spendInfosCall });
  return decodeKeyUse(r.data!, Math.floor(Date.now() / 1000));
}

export async function readRatings(db: Db): Promise<Rating[]> {
  const clients = (await chainClient.readContract({ address: REPUTATION, abi: reputationAbi, functionName: "getClients", args: [AGENT_ID] })) as Address[];
  if (!clients.length) return [];
  const cols = (await chainClient.readContract({ address: REPUTATION, abi: reputationAbi, functionName: "readAllFeedback", args: [AGENT_ID, clients, "", "", true] })) as any;
  const closed = db.prepare("SELECT id, borrower FROM loans WHERE status = 'closed'").all() as { id: number; borrower: string }[];
  return toRatings(cols, new Map(closed.map((l) => [l.id, l.borrower])));
}

export type Facts = { keyUse?: KeyUse[]; ratings?: Rating[]; at?: number };
export const facts: Facts = {};

/** Keep `facts` fresh. A failed read keeps the last good value. */
export function watchFacts(db: Db, everyMs = 60_000) {
  const load = async () => {
    const [k, r] = await Promise.allSettled([readKeyUse(), readRatings(db)]);
    if (k.status === "fulfilled") facts.keyUse = k.value;
    if (r.status === "fulfilled") facts.ratings = r.value;
    facts.at = Date.now();
  };
  load();
  return setInterval(load, everyMs);
}
