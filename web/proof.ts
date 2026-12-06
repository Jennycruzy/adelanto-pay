// Public proof page: every loan, every decision the agent made (refusals included),
// and the rate it used, each with its transaction on Celo.
import { readFileSync } from "node:fs";
import type { Db, LoanRow } from "../agent/src/db.ts";
import { EARLIER_LOAN_BOOK, LOAN_BOOK, TOKENS } from "../shared/celo.ts";
import { TAG } from "../shared/tag.ts";
import { naira, dollars } from "../shared/terms.ts";
import { AGENT_ID } from "../shared/reputation.ts";
import type { Facts } from "./facts.ts";

const POOL = "0xc6972969D87914DB0a2B5533b9f948dC5a139518";
const AGENT_KEY = "0xE8cB20215Ce47196B7f1A4AF2E86b9B231e9e2Bd";
const EXPLORER = "https://celo.blockscout.com";

const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const addr = (a: string) => `<a href="${EXPLORER}/address/${esc(a)}">${esc(short(a))}</a>`;
const tx = (h?: string | null) => (h ? `<a href="${EXPLORER}/tx/${esc(h)}">${esc(h.slice(0, 10))}…</a>` : "");
const when = (t?: number | null) => (t ? new Date(t * 1000).toISOString().replace("T", " ").slice(0, 16) + " UTC" : "");
const rateText = (r?: string | null) => (r ? `₦${(Number(r) / 1e6).toLocaleString("en-NG", { maximumFractionDigits: 2 })}` : "");

/** The agent key's grant and the revoke run, as recorded in deployments/celo.json. */
import { agentsSection } from "./agentsProof.ts";
const SETUP = JSON.parse(readFileSync(new URL("../deployments/celo.json", import.meta.url), "utf8")).setup;

const REFUSAL: Record<string, string> = {
  call_not_permitted: "Refused by the wallet: not on the key's list of allowed calls",
  spend_limit_exceeded: "Refused by the wallet: over the key's daily limit",
  "key unknown": "Refused by the wallet: the key no longer exists",
};

/** What the agent's Altana key may do, what it was refused, and a key revoked in one transaction. */
export function keySection(db: Db): string {
  const k = SETUP.agentKey;
  const capped = db
    .prepare("SELECT at, kind, reason FROM actions WHERE ok = 0 AND reason LIKE '%limit is used up%' ORDER BY id DESC LIMIT 5")
    .all() as any[];
  const live = [
    `<tr><td>Key granted by the lender</td><td>Done</td><td>${tx(k.firstGrantTx ?? k.grantTx)}</td></tr>`,
    ...(k.firstGrantTx ? [`<tr><td>Same key re-granted for the new LoanBook: open loans for Self-verified agents, record their x402 repayments; old permissions replaced</td><td>Done</td><td>${tx(k.grantTx)}</td></tr>`] : []),
    `<tr><td>Allowed call: approve USD₮ to Textile FX</td><td>Done</td><td>${tx(k.allowedCallTx)}</td></tr>`,
    `<tr><td>Send cNGN out of the pool to any other address</td><td>${REFUSAL.call_not_permitted}</td><td class="muted">nothing sent</td></tr>`,
    ...capped.map(
      (a) => `<tr><td>${when(a.at)}: ${a.kind === "treasury" ? "pool sale" : "naira purchase"} past the day's limit</td><td>${REFUSAL.spend_limit_exceeded}</td><td class="muted">nothing sent; retried after the daily reset</td></tr>`,
    ),
  ].join("");
  const run = SETUP.revokeRun.steps
    .map((s: any) => `<tr><td>${esc(s.step)}</td><td>${s.ok ? "Done" : (REFUSAL[s.code] ?? esc(s.code))}</td><td>${s.tx ? tx(s.tx) : `<span class="muted">nothing sent</span>`}</td></tr>`)
    .join("");
  return `<h2>The agent's key</h2>
<p class="muted">The agent never holds the lender's wallet. It signs with an Altana session key that the lender granted: allowed calls only, a daily limit per token, an expiry date, and the lender can revoke it in one transaction. The wallet itself refuses anything outside the key, before anything is sent.</p>
<div class="scroll"><table><thead><tr><th>Production key ${addr(k.signer)}, expires ${esc(k.expires.slice(0, 10))}</th><th>Result</th><th>Tx</th></tr></thead><tbody>${live}</tbody></table></div>
<div class="scroll"><table><thead><tr><th>Revoke run on the same wallet, ${esc(SETUP.revokeRun.at.slice(0, 10))} (${esc(SETUP.revokeRun.key)})</th><th>Result</th><th>Tx</th></tr></thead><tbody>${run}</tbody></table></div>`;
}

const STATUS: Record<string, string> = {
  requested: "Waiting for the agent",
  active: "Paid, being repaid",
  closed: "Repaid",
  rejected: "Refused, security returned",
  cancelled: "Cancelled by borrower",
  settled: "Closed from security",
};

/** The agent at a glance: alive, today's work, how much of today's key limit it used, and its ratings. */
export function agentSection(db: Db, facts: Facts, nowSec = Math.floor(Date.now() / 1000)): string {
  const day = Math.floor(nowSec / 86_400) * 86_400;
  const tick = Number((db.prepare("SELECT v FROM meta WHERE k = 'agent_tick'").get() as any)?.v ?? 0);
  const ago = tick ? nowSec - tick : null;
  const alive = ago !== null && ago < 120;
  const today = db.prepare("SELECT kind, ok, detail FROM actions WHERE at >= ? AND kind != 'checked'").all(day) as any[];
  const sum = (rows: any[], f: string) => rows.reduce((t, a) => t + BigInt(JSON.parse(a.detail ?? "{}")[f] ?? 0), 0n);
  const paidLoans = db.prepare("SELECT principal FROM loans WHERE paid_at >= ?").all(day) as any[];
  const paidNaira = paidLoans.reduce((t, l) => t + BigInt(l.principal), 0n);
  const refused = today.filter((a) => a.kind === "reject" && a.ok).length;
  const collected = sum(today.filter((a) => a.kind === "collect" && a.ok), "collected");
  const bought = today.filter((a) => (a.kind === "convert" || a.kind === "treasury") && a.ok).length;
  const exp = SETUP.agentKey.expires as string;
  const daysLeft = Math.max(0, Math.ceil((Date.parse(exp) / 1000 - nowSec) / 86_400));
  const name: Record<string, [string, (v: bigint) => string]> = {
    [TOKENS.USDT.toLowerCase()]: ["USD₮", dollars],
    [TOKENS.cNGN.toLowerCase()]: ["cNGN", naira],
  };
  const bars = (facts.keyUse ?? [])
    .map((k) => {
      const [label, fmt] = name[k.token.toLowerCase()] ?? [short(k.token), String];
      const pct = k.limit ? Math.min(100, Number((k.spent * 1000n) / k.limit) / 10) : 0;
      return `<div class="use"><div class="use-top"><b>${label}</b><span>${fmt(k.spent)} of ${fmt(k.limit)} today</span></div><div class="bar"><i style="width:${pct}%"></i></div></div>`;
    })
    .join("");
  const ratings = (facts.ratings ?? []).filter((r) => r.counts);
  const avg = ratings.length ? ratings.reduce((t, r) => t + r.stars, 0) / ratings.length : 0;
  const ratingRows = ratings
    .map((r) => `<tr><td><a href="#loan-${r.loanId}">#${r.loanId}</a></td><td>${addr(r.client)}</td><td class="stars">${"★".repeat(r.stars)}${"☆".repeat(5 - r.stars)}</td></tr>`)
    .join("");
  return `<section class="agent-card rise">
  <div class="agent-head"><span class="pill"><i class="${alive ? "live" : "idle"}"></i>${alive ? `Working · last check ${ago} s ago` : "Not checking right now"}</span>
  <a href="https://8004scan.io/agents/celo/${AGENT_ID}">ERC-8004 agent #${AGENT_ID}</a></div>
  <div class="stats">
    <div><b>${paidLoans.length}</b><span>loans paid today (${naira(paidNaira)})</span></div>
    <div><b>${refused}</b><span>requests refused today</span></div>
    <div><b>${dollars(collected)}</b><span>auto-repaid today</span></div>
    <div><b>${bought}</b><span>Textile FX conversions today</span></div>
  </div>
  <h3>Today's limit on the agent's key</h3>
  <p class="muted">The lender's wallet counts what the key spends and refuses anything over the limit. Resets at 00:00 UTC. The key expires ${esc(exp.slice(0, 10))} (${daysLeft} day${daysLeft === 1 ? "" : "s"} left).</p>
  ${bars || `<p class="muted">Reading the wallet…</p>`}
  <h3>What the key may do</h3>
  <ul class="powers">
    <li>Pay a loan's recipient, collect a repayment, close an overdue loan from its security, or refuse a request: LoanBook ${addr(LOAN_BOOK)} only</li>
    <li>Open a loan that a Self-verified agent paid its security for over x402, and record that agent's x402 repayment, which closes the loan and returns its security: the same LoanBook only</li>
    <li>Swap on Textile FX ${addr("0xa9AA0a64769cBed4d3B1Ceb4Df01CdE915C235b3")} and, as a fallback, Uniswap</li>
    <li>Approve USD₮ and cNGN for those swaps, approved and spent in one transaction</li>
    <li>Nothing else: any other call, or anything over today's limit, is refused by the wallet</li>
  </ul>
  <h3>Ratings from borrowers</h3>
  <p class="muted">After a loan closes, its borrower can rate the agent on the ERC-8004 reputation registry. Only ratings from the loan's own borrower count.</p>
  ${ratings.length ? `<p><b class="stars">${avg.toFixed(1)} ★</b> from ${ratings.length} closed loan${ratings.length === 1 ? "" : "s"}</p><div class="scroll"><table><thead><tr><th>Loan</th><th>Borrower</th><th>Rating</th></tr></thead><tbody>${ratingRows}</tbody></table></div>` : `<p class="muted">No ratings yet.</p>`}
</section>`;
}

export function proofPage(db: Db, facts: Facts = {}): string {
  const loans = db.prepare("SELECT * FROM loans ORDER BY id DESC").all() as LoanRow[];
  // x402 payments and refusals have their own section (agentsProof.ts); the loan steps they lead to stay here.
  const actions = db.prepare("SELECT * FROM actions WHERE kind NOT IN ('checked', 'x402_rate', 'x402_standing', 'x402_advance', 'x402_repaid', 'x402_refused') ORDER BY id DESC LIMIT 200").all() as any[];
  const rate = db.prepare("SELECT * FROM rates ORDER BY at DESC LIMIT 1").get() as any;
  const paid = loans.filter((l) => l.paid_tx);
  const total = paid.reduce((s, l) => s + BigInt(l.principal), 0n);
  const borrowers = new Set(loans.map((l) => l.borrower)).size;
  const recipients = new Set(paid.map((l) => l.recipient)).size;
  const repaid = loans.filter((l) => l.status === "closed").length;

  const loanRows = loans
    .map(
      (l) => `<tr id="loan-${l.id}">
        <td>#${l.id}</td><td>${addr(l.borrower)}</td><td>${addr(l.recipient)}</td>
        <td class="num">${naira(BigInt(l.principal))}</td><td class="num">${dollars(BigInt(l.security))}</td>
        <td>${esc(STATUS[l.status] ?? l.status)}${l.reason ? `: ${esc(l.reason)}` : ""}</td>
        <td>${tx(l.requested_tx)}</td><td>${tx(l.paid_tx)}</td><td>${tx(l.ended_tx)}</td>
        <td>${when(l.requested_at)}</td></tr>`,
    )
    .join("");

  const actionRows = actions
    .map((a) => {
      const d = a.detail ? JSON.parse(a.detail) : {};
      const what =
        a.kind === "disburse" ? "Paid the recipient"
        : a.kind === "reject" ? `Refused: ${esc(d.reason ?? "")}`
        : a.kind === "convert" ? (a.ok ? `Bought ${naira(BigInt(d.bought ?? 0))} for ${dollars(BigInt(d.sold ?? 0))} on Textile FX` : `Textile FX could not fill: ${esc(a.reason ?? "")}; ${esc(d.fallback ?? "")}`)
        : a.kind === "treasury" ? (a.ok ? `Pool: sold ${naira(BigInt(d.sold ?? 0))} for ${dollars(BigInt(d.bought ?? 0))} on Textile FX, kept ₦3,000 for loans` : `Pool: held ${naira(BigInt(d.sold ?? 0))} in naira (${esc(a.reason ?? "")})`)
        : a.kind === "x402_open" ? `Opened the loan Self agent #${Number(d.agentId)} paid ${dollars(BigInt(d.usdt ?? 0))} of security for over x402`
        : a.kind === "self_linked" ? `A person verified with Self in the app; their wallet now shares the record of Self agent #${Number(d.agentId)}`
        : a.kind === "agent_limit" ? (() => { const d = JSON.parse(a.detail ?? "{}"); return `A person set their agent Self #${d.agentId}: ${d.blocked ? "blocked" : d.cap ? `at most ₦${Number(d.cap).toLocaleString("en-US")} open` : "no limit of its own"} (signed with their wallet)`; })()
        : a.kind === "x402_repay" ? "Recorded the agent's x402 repayment: loan closed, security back to the agent"
        : a.kind === "recipient_to_dollars" ? (() => {
            const l = loans.find((x) => x.paid_tx && x.recipient.toLowerCase() === String(d.taker ?? "").toLowerCase());
            const amounts = d.sold && d.bought ? `: ${naira(BigInt(d.sold))} into ${dollars(BigInt(d.bought))} USD₮` : " into USD₮";
            return `${l ? `The person paid in loan #${l.id}` : "A person paid"} turned their naira${amounts} on Textile FX, from their own wallet`;
          })()
        : a.kind === "collect" ? (a.ok ? `Auto-repay: ${dollars(BigInt(d.inflow ?? 0))} arrived, collected ${dollars(BigInt(d.collected ?? 0))}` : `Auto-repay: ${dollars(BigInt(d.inflow ?? 0))} arrived, nothing collected`)
        : esc(a.kind);
      return `<tr><td>${when(a.at)}</td><td>${a.loan_id ? `#${a.loan_id}` : a.kind === "recipient_to_dollars" ? "Recipient" : a.kind === "x402_open" ? `Agent #${Number(d.agentId)}` : a.kind === "self_linked" || a.kind === "agent_limit" ? "Person" : "Pool"}</td><td>${what}</td>
        <td>${a.ok ? "Done" : a.kind === "treasury" ? "Kept in naira, tried again later" : a.kind === "convert" ? "Paid from naira on hand" : a.kind === "collect" ? `Nothing taken${a.reason ? `: ${esc(a.reason)}` : ""}` : `Not done${a.reason ? ` (${esc(a.reason)})` : ""}`}</td>
        <td class="num">${rateText(d.rate)}${d.venue ? ` <span class="muted">${esc(d.venue)}</span>` : ""}</td><td>${tx(a.tx)}</td></tr>`;
    })
    .join("");

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>ADELANTO · The agent</title><meta name="theme-color" content="#0c2a1b">
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Archivo:wdth,wght@62..125,400..900&display=swap">
<link rel="stylesheet" href="/style.css"><link rel="icon" href="/icon.svg"></head>
<body class="proof"><main>
<header class="top"><a class="brand" href="/">ADELANTO</a><span class="pill"><i class="live"></i>Live from Celo</span></header>
<h1 class="rise">The ADELANTO agent</h1>
<p class="lede">It lends naira from a lender's dollars, pays the person you owe, and collects the repayment when dollars reach your wallet. Each loan, payout, refusal and repayment below is a transaction on Celo mainnet, read from the LoanBook contract. Every transaction from this app carries the attribution code <code>${esc(TAG)}</code>.</p>

${agentSection(db, facts)}

${agentsSection(db)}

<section class="stats rise d1">
  <div><b>${loans.length}</b><span>loan requests</span></div>
  <div><b>${naira(total)}</b><span>paid to recipients</span></div>
  <div><b>${borrowers}</b><span>borrowers</span></div>
  <div><b>${recipients}</b><span>people paid</span></div>
  <div><b>${repaid}</b><span>loans repaid</span></div>
</section>

<h2>Loans</h2>
<div class="scroll"><table><thead><tr><th>Loan</th><th>Borrower</th><th>Paid to</th><th>Naira</th><th>Security</th><th>Status</th><th>Asked</th><th>Paid</th><th>Ended</th><th>When</th></tr></thead>
<tbody>${loanRows || `<tr><td colspan="10" class="muted">No loans yet.</td></tr>`}</tbody></table></div>

<h2>Agent decisions</h2>
<p class="muted">The agent pays a request or refuses it with a reason. A refusal returns the borrower's security in the same transaction.</p>
<div class="scroll"><table><thead><tr><th>When</th><th>Loan</th><th>Decision</th><th>Result</th><th>Rate used</th><th>Tx</th></tr></thead>
<tbody>${actionRows || `<tr><td colspan="6" class="muted">No decisions yet.</td></tr>`}</tbody></table></div>

${keySection(db)}

<h2>Rate</h2>
<p>${rate ? `Last read ${when(rate.at)}: Textile FX ${rateText(rate.textile) || "no quote"}, Uniswap ${rateText(rate.uniswap) || "no quote"}. The agent uses ${esc(rate.venue === "textile" ? "Textile FX" : "Uniswap")}.` : "No reading yet."}</p>

<h2>Who acts</h2>
<table class="kv"><tbody>
<tr><th>LoanBook contract</th><td>${addr(LOAN_BOOK)} (source verified): sets each loan's security from the borrower's record, opens loans for Self-verified agents, records their x402 repayments. Loans #1–#100: earlier LoanBook ${addr(EARLIER_LOAN_BOOK)}</td></tr>
<tr><th>Self Agent ID</th><td>Registry ${addr("0xaC3DF9ABf80d0F5c020C06B04Cced27763355944")}: every agent request is checked against it (signature, a fresh human proof, 18+, sanctions screening)</td></tr>
<tr><th>Lending wallet (Altana)</th><td>${addr(POOL)}: the lender's own wallet. Keeps its money in dollars; for each loan the agent buys that loan's naira on Textile FX and pays it only to the borrower's recipient, through LoanBook</td></tr>
<tr><th>Agent session key</th><td>${addr(AGENT_KEY)}: may call LoanBook, Textile FX and Uniswap only; at most 8 USDT and ₦10,000 a day; expires ${esc(String(SETUP.agentKey.expires).slice(0, 10))}; the lender can revoke it in one transaction</td></tr>
<tr><th>Agent identity (ERC-8004)</th><td><a href="https://8004scan.io/agents/celo/10212">#10212</a></td></tr>
<tr><th>Tokens</th><td>USD₮ ${addr(TOKENS.USDT)}, cNGN ${addr(TOKENS.cNGN)}</td></tr>
</tbody></table>
</main></body></html>`;
}
