// Public proof page: every loan, every decision the agent made (refusals included),
// and the rate it used, each with its transaction on Celo.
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
