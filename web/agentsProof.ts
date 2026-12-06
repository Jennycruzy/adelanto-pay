// The agent page's section on AI agents that borrow over x402: every x402 payment with
// its settlement on Celo, the credit line of each person (all their agents together),
// and every refusal. A person is shown only by a short one-way reference: no names,
// no documents, nothing from their Self proof.
import type { Hex } from "viem";
import { personCredit } from "../agent/src/credit.ts";
import type { Db } from "../agent/src/db.ts";
import { limitOf } from "./myAgents.ts";
import { naira, dollars } from "../shared/terms.ts";

const EXPLORER = "https://celo.blockscout.com";
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const tx = (h?: string | null) => (h ? `<a href="${EXPLORER}/tx/${esc(h)}">${esc(h.slice(0, 10))}…</a>` : "");
const when = (t?: number | null) => (t ? new Date(t * 1000).toISOString().replace("T", " ").slice(0, 16) + " UTC" : "");
const SELF_REGISTRY = "0xaC3DF9ABf80d0F5c020C06B04Cced27763355944";
const payerCell = (w: string) => `<a href="${EXPLORER}/address/${esc(w)}">${esc(w.slice(0, 6))}…${esc(w.slice(-4))}</a> <span class="muted">(no Self ID)</span>`;
const selfAgent = (id?: string | number | null) => (id ? `<a href="${EXPLORER}/token/${SELF_REGISTRY}/instance/${esc(id)}">Self #${esc(id)}</a>` : `<span class="muted">no Self ID</span>`);

export const REFUSED: Record<string, string> = {
  self_agent_required: "No Self Agent ID on the request",
  self_agent_not_verified: "Self Agent ID check failed",
  screening: "Did not pass sanctions screening",
  person_frozen: "Person frozen: a loan is past due",
  over_person_line: "Over the person's credit line",
  not_your_loan: "Tried to repay another person's loan",
  agent_blocked: "Blocked by its human",
  person_stopped_agents: "All agents stopped by their human",
  over_agent_cap: "Over the limit its human set for this agent",
};

type Act = { id: number; at: number; kind: string; loan_id: number | null; ok: number; tx: string | null; reason: string | null; detail: string | null };

export function agentsSection(db: Db, nowSec = Math.floor(Date.now() / 1000)): string {
  const acts = db.prepare("SELECT * FROM actions WHERE kind LIKE 'x402_%' ORDER BY id DESC LIMIT 300").all() as Act[];
  const jobs = new Map((db.prepare("SELECT pay_tx, loan_id, result_tx, kind FROM agent_jobs").all() as any[]).map((j) => [String(j.pay_tx).toLowerCase(), j]));

  const payments = acts.filter((a) => ["x402_rate", "x402_standing", "x402_advance", "x402_repaid"].includes(a.kind));
  const refusals = acts.filter((a) => a.kind === "x402_refused");
  const paidUsdt = payments.reduce((s, a) => s + BigInt(JSON.parse(a.detail ?? "{}").usdt ?? JSON.parse(a.detail ?? "{}").security ?? 0), 0n);
  const agentsServed = new Set(payments.map((a) => { const d = JSON.parse(a.detail ?? "{}"); return d.agentId ?? d.payer; })).size;

  const payRows = payments
    .map((a) => {
      const d = JSON.parse(a.detail ?? "{}");
      const j = jobs.get(String(a.tx).toLowerCase());
      const what =
        a.kind === "x402_rate" ? "Rate read"
        : a.kind === "x402_standing" ? `Standing check of ${selfAgent(d.subject)}: ${esc(d.standing)}`
        : a.kind === "x402_advance" ? `Security for ${naira(BigInt(d.naira ?? 0))}${j?.loan_id ? `, loan <a href="#loan-${j.loan_id}">#${j.loan_id}</a>` : ""} (${Number(d.bps ?? 0) / 100}% for this person)`
        : `Repaid loan <a href="#loan-${a.loan_id}">#${a.loan_id}</a>; security returned`;
      const usdt = BigInt(d.usdt ?? d.security ?? 0);
      return `<tr><td>${when(a.at)}</td><td>${d.agentId || !d.payer ? selfAgent(d.agentId) : payerCell(d.payer)}</td><td>${what}</td><td class="num">$${(Number(usdt) / 1e6).toFixed(usdt < 10_000n ? 3 : 2)}</td><td>${tx(a.tx)}</td><td>${tx(j?.result_tx)}</td></tr>`;
    })
    .join("");

  const refusalRows = refusals
    .slice(0, 30)
    .map((a) => {
      const d = JSON.parse(a.detail ?? "{}");
      return `<tr><td>${when(a.at)}</td><td>${selfAgent(d.agentId)}</td><td><code>${esc(d.path)}</code></td><td>${esc(d.status)} ${esc(REFUSED[a.reason ?? ""] ?? a.reason)}</td></tr>`;
    })
    .join("");

  const people = db
    .prepare(
      `SELECT person_ref, MIN(checked_at) first, GROUP_CONCAT(DISTINCT CASE WHEN kind = 'agent' THEN agent_id END) agents
       FROM people GROUP BY person_ref ORDER BY first`,
    )
    .all() as { person_ref: string; agents: string | null }[];
  const personRows = people
    .map((p, i) => {
      const wallets = (db.prepare("SELECT wallet FROM people WHERE person_ref = ?").all(p.person_ref) as { wallet: string }[]).map((r) => r.wallet);
      const c = personCredit(db, p.person_ref as Hex, wallets, nowSec);
      const agents = (p.agents ?? "").split(",").filter(Boolean).map((id) => {
        const l = limitOf(db, Number(id));
        const own = !l ? "" : l.blocked ? " (blocked by its human)" : l.cap != null ? ` (up to ${naira(l.cap)}, set by its human)` : "";
        return selfAgent(id) + (own ? `<span class="muted">${own}</span>` : "");
      }).join(", ");
      return `<tr><td>Person ${i + 1} <span class="muted">${esc(p.person_ref.slice(0, 8))}…</span></td><td>${agents}</td>
        <td class="num">${c.history.onTime}</td><td class="num">${c.history.late}</td>
        <td class="num">${c.frozen ? "frozen" : `${Number(c.bps) / 100}%`}</td><td class="num">${naira(c.limit)}${c.earned > c.limit ? ` <span class="muted">(${naira(c.earned)} earned)</span>` : ""}</td><td class="num">${naira(c.open)}</td></tr>`;
    })
    .join("");

  return `<h2>Agents borrowing over x402</h2>
<p class="muted">An AI agent that pays someone in naira for its human gets the naira here and pays back in USD₮, over x402, settled on Celo by Celo's x402 facilitator into the lending wallet. Only agents with a Self Agent ID are served. Self gives all the agents of one person the same anonymous reference, so they share one credit line: the security starts at 50% and falls 10 points with each loan repaid on time; the line starts at ₦5,000 and grows ₦5,000 with each, up to ₦50,000, with at most ₦10,000 open at once (what the lending agent may pay out in a day); one late loan freezes the person on every agent. In the app, the person sees all their agents and can give each its own limit, block it, or stop all of them at once (including agents they register later; repaying stays open), signed with their wallet. How to call it: <a href="/x402">/x402</a>.</p>
<section class="stats">
  <div><b>${payments.length}</b><span>x402 payments</span></div>
  <div><b>${dollars(paidUsdt)}</b><span>paid over x402</span></div>
  <div><b>${agentsServed}</b><span>Self agents served</span></div>
  <div><b>${people.length}</b><span>people</span></div>
  <div><b>${refusals.length}</b><span>refused</span></div>
</section>
<h3>Credit by person</h3>
<div class="scroll"><table><thead><tr><th>Person</th><th>Agents</th><th>Repaid on time</th><th>Late</th><th>Security now</th><th>Line</th><th>Open</th></tr></thead>
<tbody>${personRows || `<tr><td colspan="7" class="muted">No verified agents yet.</td></tr>`}</tbody></table></div>
<h3>x402 payments</h3>
<div class="scroll"><table><thead><tr><th>When</th><th>Agent</th><th>For</th><th>USD₮</th><th>x402 settlement</th><th>Agent's action</th></tr></thead>
<tbody>${payRows || `<tr><td colspan="6" class="muted">No x402 payments yet.</td></tr>`}</tbody></table></div>
<h3>Refused</h3>
<div class="scroll"><table><thead><tr><th>When</th><th>Agent</th><th>Endpoint</th><th>Answer</th></tr></thead>
<tbody>${refusalRows || `<tr><td colspan="4" class="muted">No refusals yet.</td></tr>`}</tbody></table></div>`;
}
