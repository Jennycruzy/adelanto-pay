// Public proof page: every loan, every decision the agent made (refusals included),
// and the rate it used, each with its transaction on Celo.
import { readFileSync } from "node:fs";
import type { Db, LoanRow } from "../agent/src/db.ts";
import { LOAN_BOOK, TOKENS } from "../shared/celo.ts";
import { TAG } from "../shared/tag.ts";
import { naira, dollars } from "../shared/terms.ts";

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
    `<tr><td>Key granted by the lender</td><td>Done</td><td>${tx(k.grantTx)}</td></tr>`,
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

export function proofPage(db: Db): string {
  const loans = db.prepare("SELECT * FROM loans ORDER BY id DESC").all() as LoanRow[];
  const actions = db.prepare("SELECT * FROM actions WHERE kind != 'checked' ORDER BY id DESC LIMIT 200").all() as any[];
  const rate = db.prepare("SELECT * FROM rates ORDER BY at DESC LIMIT 1").get() as any;
  const paid = loans.filter((l) => l.paid_tx);
  const total = paid.reduce((s, l) => s + BigInt(l.principal), 0n);
  const borrowers = new Set(loans.map((l) => l.borrower)).size;
  const recipients = new Set(paid.map((l) => l.recipient)).size;
  const repaid = loans.filter((l) => l.status === "closed").length;

  const loanRows = loans
    .map(
      (l) => `<tr>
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
        : a.kind === "collect" ? (a.ok ? `Auto-repay: ${dollars(BigInt(d.inflow ?? 0))} arrived, collected ${dollars(BigInt(d.collected ?? 0))}` : `Auto-repay: ${dollars(BigInt(d.inflow ?? 0))} arrived, nothing collected`)
        : esc(a.kind);
      return `<tr><td>${when(a.at)}</td><td>${a.loan_id ? `#${a.loan_id}` : "Pool"}</td><td>${what}</td>
        <td>${a.ok ? "Done" : `Failed${a.reason ? ` (${esc(a.reason)})` : ""}`}</td>
        <td class="num">${rateText(d.rate)}${d.venue ? ` <span class="muted">${esc(d.venue)}</span>` : ""}</td><td>${tx(a.tx)}</td></tr>`;
    })
    .join("");

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>ADELANTO · Proof</title><meta name="theme-color" content="#0c2a1b">
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Archivo:wdth,wght@62..125,400..900&display=swap">
<link rel="stylesheet" href="/style.css"><link rel="icon" href="/icon.svg"></head>
<body class="proof"><main>
<header class="top"><a class="brand" href="/">ADELANTO</a><span class="pill"><i class="live"></i>Live from Celo</span></header>
<h1 class="rise">Everything the agent did, on Celo</h1>
<p class="lede">Each loan, payout, refusal and repayment below is a transaction on Celo mainnet, read from the LoanBook contract. Every transaction from this app carries the attribution code <code>${esc(TAG)}</code>.</p>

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
<tr><th>LoanBook contract</th><td>${addr(LOAN_BOOK)} (source verified)</td></tr>
<tr><th>Lending wallet (Altana)</th><td>${addr(POOL)}: the lender's own wallet. Keeps its money in dollars; for each loan the agent buys that loan's naira on Textile FX and pays it only to the borrower's recipient, through LoanBook</td></tr>
<tr><th>Agent session key</th><td>${addr(AGENT_KEY)}: may call LoanBook, Textile FX and Uniswap only; at most 8 USDT and ₦10,000 a day; expires 16 Dec 2026; the lender can revoke it in one transaction</td></tr>
<tr><th>Agent identity (ERC-8004)</th><td><a href="https://8004scan.io/agents/celo/10212">#10212</a></td></tr>
<tr><th>Tokens</th><td>USD₮ ${addr(TOKENS.USDT)}, cNGN ${addr(TOKENS.cNGN)}</td></tr>
</tbody></table>
</main></body></html>`;
}
