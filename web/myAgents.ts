// "My agents": a person sees every AI agent they registered with Self Agent ID,
// what each has open, and sets each one's own limit or blocks it. Every change
// is signed by one of the person's linked wallets (selfVerify.ts), and is kept
// only if the agent belongs to the same person (Self's per-person nullifier).
//
//   GET  /api/agents?address=W
//   POST /api/agents/limit {address, agentId, cap, blocked, at, signature}; /api/agents/stop {address, stopped, at, signature}
//
// The x402 endpoints (agents.ts) obey these: a blocked agent gets 403, an agent
// over its own cap gets 429, on top of the person's shared line. Stop all (below) refuses every agent of the person.
import { getAgentsForHuman } from "@selfxyz/agent-sdk";
import { createPublicClient, erc20Abi, getAddress, http, isAddress, verifyMessage, type Address, type Hex } from "viem";
import { celo } from "viem/chains";
import { PUBLIC_RPC } from "../shared/config.ts";
import { TOKENS } from "../shared/celo.ts";
import { logAction, type Db } from "../agent/src/db.ts";
import { personOfAgent } from "./self.ts";

const NAIRA = 1_000_000n;
export const CAP_STEP = 500; // caps are whole ₦500 steps
export const CAP_MAX = 10_000; // the most one person may have open at once (credit.ts AT_ONCE)
export const SIGN_WINDOW = 600;

export function ensureAgentLimits(db: Db) {
  db.exec(`CREATE TABLE IF NOT EXISTS agent_limits (
    agent_id INTEGER PRIMARY KEY, person_ref TEXT NOT NULL, cap TEXT, blocked INTEGER NOT NULL DEFAULT 0,
    set_by TEXT NOT NULL, set_at INTEGER NOT NULL, signature TEXT NOT NULL
  )`);
}

export const limitMessage = (wallet: Address, agentId: number, cap: number | null, blocked: boolean, at: number) =>
  `ADELANTO: limits for my AI agent Self #${agentId}.\n` +
  (blocked ? "Blocked: it may not borrow." : cap ? `It may have at most ₦${cap.toLocaleString("en-US")} open at once.` : "No limit of its own: it shares my credit line.") +
  `\nWallet: ${wallet}\nTime: ${at}`;

export type AgentLimit = { cap: bigint | null; blocked: boolean };

export function limitOf(db: Db, agentId: bigint | number): AgentLimit | undefined {
  ensureAgentLimits(db);
  const r = db.prepare("SELECT cap, blocked FROM agent_limits WHERE agent_id = ?").get(Number(agentId)) as { cap: string | null; blocked: number } | undefined;
  return r && { cap: r.cap == null ? null : BigInt(r.cap), blocked: !!r.blocked };
}

/** cNGN an agent has open now (loans it borrowed that are not closed). */
export function agentOpen(db: Db, agent: string): bigint {
  const r = db.prepare("SELECT COALESCE(SUM(CAST(principal AS INTEGER)), 0) s FROM loans WHERE borrower = ? AND status IN ('requested', 'active')").get(agent.toLowerCase()) as { s: number | bigint };
  return BigInt(r.s);
}

/** The refusal an agent's own limit gives for a new advance, if any. */
export function agentLimitRefusal(limit: AgentLimit | undefined, open: bigint, principal: bigint, agentId: bigint | number) {
  if (!limit) return undefined;
  if (limit.blocked) return { status: 403, code: "agent_blocked", reason: `The person behind Self agent #${agentId} has blocked this agent from borrowing.` };
  if (limit.cap != null && open + principal > limit.cap) {
    const n = (v: bigint) => `₦${(Number(v) / 1e6).toLocaleString("en-US")}`;
    return { status: 429, code: "over_agent_cap", reason: `The person behind Self agent #${agentId} lets this agent have at most ${n(limit.cap)} open; ${n(open)} is already open.` };
  }
  return undefined;
}

const bad = (m: string, status = 400) => Object.assign(new Error(m), { status });

function linkedPerson(db: Db, wallet: Address): string {
  const p = db.prepare("SELECT person_ref FROM people WHERE wallet = ? AND kind = 'human'").get(wallet.toLowerCase()) as { person_ref: string } | undefined;
  if (!p) throw bad("link this wallet with Verify with Self first", 403);
  return p.person_ref;
}

const reader = createPublicClient({ chain: celo, transport: http(PUBLIC_RPC) });
const usdtOf = (a: string) => reader.readContract({ address: TOKENS.USDT as Address, abi: erc20Abi, functionName: "balanceOf", args: [a as Address] }).catch(() => null);

const cache = new Map<string, { at: number; agents: any[] }>();
async function selfAgentsOf(w: Address) {
  const hit = cache.get(w);
  if (hit && Date.now() - hit.at < 60_000) return hit;
  const r = await getAgentsForHuman(w, { network: "mainnet" }).catch(() => undefined);
  const v = { at: Date.now(), agents: r?.agents ?? hit?.agents ?? [] };
  if (r) cache.set(w, v);
  return v;
}

export async function myAgents(db: Db, address: string) {
  if (!isAddress(address, { strict: false })) throw bad("address");
  const w = getAddress(address);
  ensureAgentLimits(db);
  const human = db.prepare("SELECT person_ref FROM people WHERE wallet = ? AND kind = 'human'").get(w.toLowerCase()) as { person_ref: string } | undefined;
  if (!human) return { address: w, linked: false, stopped: false, agents: [] };
  const fromSelf = (await selfAgentsOf(w)).agents
    .filter((a: any) => a.isOwner && a.isVerified)
    .map((a: any) => ({ agentId: Number(a.agentId), address: getAddress(a.agentAddress) as string }));
  const fromUse = (db.prepare("SELECT wallet, agent_id FROM people WHERE person_ref = ? AND kind = 'agent'").all(human.person_ref) as { wallet: string; agent_id: number }[]).map((r) => ({ agentId: r.agent_id, address: getAddress(r.wallet) as string }));
  const seen = new Map<number, string>();
  for (const a of [...fromSelf, ...fromUse]) if (!seen.has(a.agentId)) seen.set(a.agentId, a.address);
  const balances = await Promise.all([...seen.values()].map(usdtOf));
  const usdt = new Map([...seen.keys()].map((id, i) => [id, balances[i]]));
  const agents = [...seen].sort((a, b) => a[0] - b[0]).map(([agentId, addr]) => {
    const l = limitOf(db, agentId);
    const loans = db.prepare("SELECT COUNT(*) n FROM loans WHERE borrower = ?").get(addr.toLowerCase()) as { n: number };
    return { agentId, address: addr, usdt: usdt.get(agentId)?.toString() ?? null, open: agentOpen(db, addr).toString(), loans: Number(loans.n), cap: l?.cap == null ? null : Number(l.cap / NAIRA), blocked: !!l?.blocked };
  });
  return { address: w, linked: true, stopped: personStopped(db, human.person_ref), agents };
}

/** Stop all of the person's agents at once, or resume them; signed by one of the person's linked wallets. */
export async function setStopAll(db: Db, body: { address?: string; stopped?: boolean; at?: number; signature?: string }, now = Math.floor(Date.now() / 1000)) {
  if (!body.address || !isAddress(body.address, { strict: false })) throw bad("address");
  const w = getAddress(body.address);
  const stopped = body.stopped === true;
  const at = Number(body.at);
  if (!at || Math.abs(now - at) > SIGN_WINDOW) throw bad("message expired: sign again");
  const ok = await verifyMessage({ address: w, message: stopMessage(w, stopped, at), signature: body.signature as Hex }).catch(() => false);
  if (!ok) throw bad("signature does not match the wallet", 401);
  const person = linkedPerson(db, w).toLowerCase();
  ensurePersonStops(db);
  db.prepare(
    `INSERT INTO person_stops (person_ref, stopped, set_by, set_at, signature) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (person_ref) DO UPDATE SET stopped = excluded.stopped, set_by = excluded.set_by, set_at = excluded.set_at, signature = excluded.signature`,
  ).run(person, stopped ? 1 : 0, w.toLowerCase(), at, String(body.signature));
  logAction(db, { kind: stopped ? "agents_stopped" : "agents_resumed", ok: true, detail: { by: w } });
  return myAgents(db, w);
}

export async function setLimit(db: Db, body: { address?: string; agentId?: number; cap?: number | null; blocked?: boolean; at?: number; signature?: string }, now = Math.floor(Date.now() / 1000)) {
  if (!body.address || !isAddress(body.address, { strict: false })) throw bad("address");
  const w = getAddress(body.address);
  const agentId = Number(body.agentId);
  if (!Number.isInteger(agentId) || agentId <= 0) throw bad("agentId");
  const blocked = !!body.blocked;
  const cap = body.cap == null || blocked ? null : Number(body.cap);
  if (cap != null && (!Number.isInteger(cap) || cap < CAP_STEP || cap > CAP_MAX || cap % CAP_STEP)) throw bad(`cap: ₦${CAP_STEP} to ₦${CAP_MAX.toLocaleString("en-US")} in ₦${CAP_STEP} steps`);
  const at = Number(body.at);
  if (!at || Math.abs(now - at) > SIGN_WINDOW) throw bad("message expired: sign again");
  const message = limitMessage(w, agentId, cap, blocked, at);
  const ok = await verifyMessage({ address: w, message, signature: body.signature as Hex }).catch(() => false);
  if (!ok) throw bad("signature does not match the wallet", 401);
  const person = linkedPerson(db, w);
  const agentPerson = await personOfAgent(BigInt(agentId));
  if (!agentPerson || agentPerson.toLowerCase() !== person.toLowerCase()) throw bad(`Self agent #${agentId} is not yours`, 403);
  ensureAgentLimits(db);
  db.prepare(
    `INSERT INTO agent_limits (agent_id, person_ref, cap, blocked, set_by, set_at, signature) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (agent_id) DO UPDATE SET person_ref = excluded.person_ref, cap = excluded.cap, blocked = excluded.blocked, set_by = excluded.set_by, set_at = excluded.set_at, signature = excluded.signature`,
  ).run(agentId, person.toLowerCase(), cap == null ? null : (BigInt(cap) * NAIRA).toString(), blocked ? 1 : 0, w.toLowerCase(), at, String(body.signature));
  logAction(db, { kind: "agent_limit", ok: true, detail: { agentId, cap, blocked } });
  return myAgents(db, w);
}

// Stop all: kept on the person (Self nullifier), not on a list of agents, so it also covers agents the
// person registers later. Every agent then gets 403 from /x402/advance; repaying stays open.
export function ensurePersonStops(db: Db) {
  db.exec(`CREATE TABLE IF NOT EXISTS person_stops (
    person_ref TEXT PRIMARY KEY, stopped INTEGER NOT NULL, set_by TEXT NOT NULL, set_at INTEGER NOT NULL, signature TEXT NOT NULL
  )`);
}

export const stopMessage = (wallet: Address, stopped: boolean, at: number) =>
  (stopped
    ? "ADELANTO: stop all my AI agents.\nNone of my Self agents, now or any I register later, may borrow until I resume them. Repaying stays open."
    : "ADELANTO: resume my AI agents.\nMy Self agents may borrow again, each within its own limit and my credit line.") + `\nWallet: ${wallet}\nTime: ${at}`;

/** Whether the person has stopped all their agents. */
export function personStopped(db: Db, personRef: string): boolean {
  ensurePersonStops(db);
  const r = db.prepare("SELECT stopped FROM person_stops WHERE person_ref = ?").get(personRef.toLowerCase()) as { stopped: number } | undefined;
  return !!r?.stopped;
}

export const stoppedRefusal = (agentId: bigint | number) => ({
  status: 403,
  code: "person_stopped_agents",
  reason: `The person behind Self agent #${agentId} has stopped all their AI agents from borrowing. Repaying is still open.`,
});
