// Naira for AI agents, paid over x402 and limited per human by Self Agent ID.
//
//   GET  /x402                 what this is and how to call it (free)
//   GET  /x402/rate            today's naira rate the lending agent uses ($0.001)
//   POST /x402/advance         {recipient, naira, days}: pay the security, the recipient gets cNGN
//   GET  /x402/advance?job=ID  where that advance is (free)
//   POST /x402/repay           {loan}: pay what is owed; the loan closes and the security comes back
//   GET  /x402/standing?agent=ID  is the human behind Self agent ID in good standing here? ($0.001, never who)
//
// Borrowing and repaying must be signed by an agent registered in Self Agent ID (self.ts); the two reads (rate, standing) are open to any x402 payer.
// All the agents of one human share one credit line (agent/src/credit.ts), and the
// human can give each agent its own limit or block it, in the app (myAgents.ts):
//   401 no or bad Self Agent ID · 403 sanctions or a late loan · 429 over the person's line.
import type { IncomingMessage, ServerResponse } from "node:http";
import { getAddress, isAddress, type Address } from "viem";
import { chainClient } from "../agent/src/chain.ts";
import { creditForLoan, personCredit, rememberPerson, type Credit } from "../agent/src/credit.ts";
import { logAction, type Db, type LoanRow } from "../agent/src/db.ts";
import { currentRate } from "../agent/src/rate.ts";
import { loanBookAbi } from "../shared/abi.ts";
import { EARLIER_LOAN_BOOK, LOAN_BOOK } from "../shared/celo.ts";
import { BOOK, loanTerms, naira } from "../shared/terms.ts";
import { PUBLIC_URL } from "../shared/config.ts";
import { personOfAgent, whoIsAsking, type Asker } from "./self.ts";
import { agentLimitRefusal, agentOpen, limitOf, personStopped, stoppedRefusal } from "./myAgents.ts";
import { charge, forgetQuote, requirementsFor, X402_NETWORK, payTo } from "./x402.ts";
import { askerKey, askerLog, openRead } from "./openReads.ts";

/** Price of a rate read: $0.001. */
export const RATE_PRICE = 1_000n;
/** Price of a standing check: $0.001. */
export const STANDING_PRICE = 1_000n;
/** The least an advance charges as security, so a person with a perfect record still makes one real payment. */
export const MIN_SECURITY = 10_000n; // $0.01
const MAX_BODY = 4_096;

type Reply = { status: number; body: unknown; headers?: Record<string, string> };

async function readBody(req: IncomingMessage): Promise<string> {
  let size = 0;
  const parts: Buffer[] = [];
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > MAX_BODY) throw Object.assign(new Error("body too large"), { status: 413 });
    parts.push(c as Buffer);
  }
  return Buffer.concat(parts).toString("utf8");
}

function refuse(db: Db, path: string, a: Extract<Asker, { ok: false }> | { status: number; code: string; reason: string }, agentId?: bigint, extra?: object): Reply {
  logAction(db, { kind: "x402_refused", ok: false, reason: a.code, detail: { path, status: a.status, agentId: agentId?.toString(), text: a.reason, ...extra } });
  return { status: a.status, body: { error: a.code, reason: a.reason } };
}

export function describe() {
  return {
    name: "ADELANTO naira for agents",
    what: "Your agent pays someone in naira (cNGN on Celo) now and pays back in USD₮ later. The lender is an AI agent with a capped Altana wallet.",
    who: "To borrow or repay, an agent must be registered in Self Agent ID (verified human, 18+, clear of sanctions screening); others get 401 (403 if the sanctions screen fails) before paying anything. All the agents of one human share one credit line. The human can stop all their agents at once in the app (403 person_stopped_agents, also for agents registered later; repaying stays open), block one agent (403) or give it its own limit (429). People borrowing in the app itself do not need Self; it only lowers their security. The two reads, GET /x402/rate and GET /x402/standing, are open to any x402 payer: send no Self headers and just pay.",
    payment: { protocol: "x402 v2", network: X402_NETWORK, asset: "USD₮ 0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e", payTo: safePayTo(), facilitator: "https://api.x402.celo.org" },
    terms: {
      fee: `${Number(BOOK.feeBps) / 100}% of the naira, added to what is owed`,
      security: "Paid over x402 when you ask, returned when the loan closes. 50% of the debt for a new verified person, 10 points less for each loan repaid on time (never below $0.01).",
      line: "₦5,000 open at once for a new verified person, ₦5,000 more for each loan repaid on time, up to ₦50,000 earned; at most ₦10,000 open at once (what the lending agent may pay out in a day). One loan is ₦500–₦3,000.",
      late: "A loan past its due date plus 3 days freezes the person on all their agents until it is repaid.",
    },
    endpoints: {
      "GET /x402/rate": "naira per dollar the lending agent uses; $0.001",
      "POST /x402/advance": '{"recipient":"0x…","naira":1000,"days":7}; price = your security',
      "GET /x402/advance?job=ID": "where your advance is; free",
      "POST /x402/repay": '{"loan":ID}; price = what you owe at today\'s rate',
      "GET /x402/standing?agent=ID": "for any seller: is the human behind Self agent ID in good standing with ADELANTO (late or not, loans repaid on time, a loan open now)? Covers all that person's agents and wallets, says nothing about who they are; $0.001",
    },
    refusals: { 401: "no Self Agent ID, or the signature or human proof failed", 403: "sanctions screening, a late loan, or the agent's human blocked it", 429: "over the person's credit line, or over the limit the human set for this agent" },
  };
}

const safePayTo = () => {
  try {
    return payTo();
  } catch {
    return null;
  }
};

export async function handleAgents(db: Db, req: IncomingMessage, res: ServerResponse, url: URL): Promise<Reply | undefined> {
  const path = url.pathname;
  if (path === "/x402" && req.method === "GET") return { status: 200, body: describe() };
  if (path === "/x402/advance" && req.method === "GET") return advanceStatus(db, url);
  if (!["/x402/rate", "/x402/standing", "/x402/advance", "/x402/repay"].includes(path)) return undefined;
  const getOnly = path === "/x402/rate" || path === "/x402/standing";
  if (getOnly !== (req.method === "GET") || (req.method !== "GET" && req.method !== "POST")) return { status: 405, body: { error: "method" } };

  const body = req.method === "POST" ? await readBody(req) : "";
  const signedUrl = `${PUBLIC_URL}${req.url ?? path}`;
  const who = await whoIsAsking(req.headers, req.method!, signedUrl, body);
  if (!who.ok && !openRead(getOnly, who)) return refuse(db, path, who);
  // The agent joins its person's record. Its owner's wallet joins only when that wallet signs a link in the app (selfVerify.ts).
  if (who.ok) rememberPerson(db, who.agent, who.personRef, who.agentId, "agent");
  const pay = (req.headers["payment-signature"] ?? req.headers["x-payment"]) as string | undefined;

  if (path === "/x402/rate") return rate(db, who, pay, signedUrl);
  if (path === "/x402/standing") return standing(db, who, url, pay, signedUrl);
  let input: any;
  try {
    input = JSON.parse(body || "{}");
  } catch {
    return { status: 400, body: { error: "bad_json" } };
  }
  if (path === "/x402/advance") return who.ok ? advance(db, who, input, pay, signedUrl) : refuse(db, path, who);
  return who.ok ? repay(db, who, input, pay, signedUrl) : refuse(db, path, who);
}

async function rate(db: Db, who: Asker, pay: string | undefined, url: string): Promise<Reply> {
  const r = await currentRate(30_000);
  if (!r) return { status: 503, body: { error: "no_rate", reason: "no naira rate right now; try again in a minute" } };
  const reqs = await requirementsFor(`rate:${askerKey(who)}`, RATE_PRICE);
  const c = await charge(pay, reqs, { url, description: "Naira per dollar the ADELANTO lending agent uses" });
  if (!c.paid) return { status: c.status, body: c.body, headers: c.headers };
  forgetQuote(`rate:${askerKey(who)}`);
  logAction(db, { kind: "x402_rate", ok: true, tx: c.tx, detail: { ...askerLog(who, c.payer), usdt: c.amount } });
  return { status: 200, headers: c.headers, body: { nairaPerDollar: Number(r.rate) / 1e6, venue: r.venue, textile: r.textile && Number(r.textile) / 1e6, uniswap: r.uniswap && Number(r.uniswap) / 1e6, at: r.at, paid: c.tx } };
}

/** What a standing check says about a person: their record with ADELANTO, nothing about who they are. */
export function standingView(c: Credit & { open: bigint }) {
  const state = c.frozen ? "frozen" : c.history.onTime === 0 && c.open === 0n ? "new" : "good";
  return { standing: state, repaidOnTime: c.history.onTime, late: c.history.late, loanOpenNow: c.open > 0n };
}

async function standing(db: Db, who: Asker, url: URL, pay: string | undefined, signed: string): Promise<Reply> {
  const raw = url.searchParams.get("agent") ?? "";
  if (!/^\d{1,12}$/.test(raw)) return { status: 400, body: { error: "agent", reason: "agent=<Self Agent ID number>, e.g. agent=258" } };
  const subject = BigInt(raw);
  const ref = await personOfAgent(subject);
  if (!ref) return { status: 404, body: { error: "no_human", reason: `Self agent #${subject} has no human proof, so it has no standing here` } };
  const reqs = await requirementsFor(`standing:${askerKey(who)}:${subject}`, STANDING_PRICE);
  const c = await charge(pay, reqs, { url: signed, description: `Standing of the human behind Self agent #${subject} with ADELANTO` });
  if (!c.paid) return { status: c.status, body: c.body, headers: c.headers };
  forgetQuote(`standing:${askerKey(who)}:${subject}`);
  const wallets = (db.prepare("SELECT wallet FROM people WHERE person_ref = ?").all(ref.toLowerCase()) as { wallet: string }[]).map((r) => r.wallet);
  const view = standingView(personCredit(db, ref, wallets, Math.floor(Date.now() / 1000)));
  logAction(db, { kind: "x402_standing", ok: true, tx: c.tx, detail: { ...askerLog(who, c.payer), subject: subject.toString(), usdt: c.amount, standing: view.standing } });
  return {
    status: 200,
    headers: c.headers,
    body: { agent: Number(subject), humanVerified: true, ...view, covers: "every agent and wallet of this person, through Self's per-person nullifier", source: `ADELANTO loans on Celo (LoanBook ${LOAN_BOOK} and the earlier book ${EARLIER_LOAN_BOOK})`, at: new Date().toISOString(), paid: c.tx },
  };
}

export async function advance(db: Db, who: Extract<Asker, { ok: true }>, input: any, pay: string | undefined, url: string): Promise<Reply> {
  const path = "/x402/advance";
  const recipient = String(input?.recipient ?? "");
  const amount = Number(input?.naira);
  const days = Number(input?.days ?? 7);
  if (!isAddress(recipient, { strict: false })) return { status: 400, body: { error: "recipient", reason: "recipient must be a Celo address" } };
  const to = getAddress(recipient);
  if (to.toLowerCase() === who.agent.toLowerCase() || to.toLowerCase() === safePayTo()?.toLowerCase()) return { status: 400, body: { error: "recipient", reason: "pay someone other than yourself or the pool" } };
  if (!Number.isFinite(amount) || amount <= 0) return { status: 400, body: { error: "naira", reason: "naira amount, e.g. 1000" } };
  const principal = BigInt(Math.round(amount * 100)) * 10_000n;

  const now = Math.floor(Date.now() / 1000);
  const credit = creditForLoan(db, { id: 0, borrower: who.agent, person_ref: who.personRef }, now);
  const agentId = who.agentId;
  if (credit.frozen) return refuse(db, path, { status: 403, code: "person_frozen", reason: "A loan by this person (on one of their agents or wallets) is past its due date and grace period. New advances wait until it is repaid." }, agentId);
  const own = personStopped(db, who.personRef) ? stoppedRefusal(agentId) : agentLimitRefusal(limitOf(db, agentId), agentOpen(db, who.agent), principal, agentId);
  if (own) return refuse(db, path, own, agentId, { asked: principal.toString() });
  if (credit.open + principal > credit.limit) {
    return refuse(db, path, { status: 429, code: "over_person_line", reason: `This person's line is ${naira(credit.limit)} across all their agents and wallets; ${naira(credit.open)} is already open.` }, agentId, { open: credit.open.toString(), limit: credit.limit.toString(), asked: principal.toString() });
  }
  const r = await currentRate(30_000);
  if (!r) return { status: 503, body: { error: "no_rate", reason: "no naira rate right now; try again in a minute" } };
  let t;
  try {
    t = loanTerms(principal, r.rate, days, credit.bps);
  } catch (e: any) {
    return { status: 400, body: { error: "terms", reason: e.message } };
  }
  const security = t.security > MIN_SECURITY ? t.security : MIN_SECURITY;
  const key = `advance:${who.agent}:${to}:${principal}:${days}`;
  const reqs = await requirementsFor(key, security);
  const c = await charge(pay, reqs, { url, description: `Security for ${naira(principal)} paid to ${to} now (${Number(credit.bps) / 100}% for this person), returned when the loan closes` });
  if (!c.paid) {
    // What the agent is about to agree to, alongside the payment request.
    return { status: 402, headers: c.headers, body: { ...(c.body as object), quote: quoteView(t, security, credit) } };
  }
  forgetQuote(key);
  const job = db
    .prepare(
      `INSERT INTO agent_jobs (at, kind, agent, agent_id, person_ref, recipient, principal, security, floor_rate, term, bps, usdt, rate, pay_tx)
       VALUES (?, 'open', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(now, who.agent.toLowerCase(), Number(agentId), who.personRef.toLowerCase(), to.toLowerCase(), String(principal), String(security), String(t.floorRate), days, Number(credit.bps), String(security), String(r.rate), c.tx);
  const id = Number(job.lastInsertRowid);
  logAction(db, { kind: "x402_advance", ok: true, tx: c.tx, detail: { job: id, agentId: agentId.toString(), naira: principal.toString(), security: security.toString(), bps: Number(credit.bps) } });
  return { status: 202, headers: c.headers, body: { job: id, status: `${PUBLIC_URL}/x402/advance?job=${id}`, paid: c.tx, quote: quoteView(t, security, credit) } };
}

function quoteView(t: ReturnType<typeof loanTerms>, security: bigint, credit: ReturnType<typeof creditForLoan>) {
  return {
    naira: Number(t.principal) / 1e6,
    fee: Number(t.fee) / 1e6,
    owe: Number(t.debt) / 1e6,
    securityUsdt: Number(security) / 1e6,
    securityPercent: Number(credit.bps) / 100,
    nairaPerDollar: Number(t.rate) / 1e6,
    days: t.termDays,
    person: { line: Number(credit.limit) / 1e6, earned: Number(credit.earned) / 1e6, open: Number(credit.open) / 1e6, repaidOnTime: credit.history.onTime },
  };
}

function advanceStatus(db: Db, url: URL): Reply {
  const id = Number(url.searchParams.get("job"));
  const j = db.prepare("SELECT id, at, kind, state, loan_id, pay_tx, result_tx, reason, principal, security, bps FROM agent_jobs WHERE id = ? AND kind = 'open'").get(id) as any;
  if (!j) return { status: 404, body: { error: "job" } };
  const loan = j.loan_id ? (db.prepare("SELECT * FROM loans WHERE id = ?").get(j.loan_id) as LoanRow | undefined) : undefined;
  const actions = j.loan_id ? (db.prepare("SELECT at, kind, ok, tx, reason FROM actions WHERE loan_id = ? ORDER BY id").all(j.loan_id) as any[]) : [];
  return {
    status: 200,
    body: {
      job: j.id,
      state: loan?.status ?? j.state, // paid -> sent -> requested -> active (recipient paid) -> closed
      paid: j.pay_tx,
      opened: j.result_tx,
      loan: loan && { id: loan.id, status: loan.status, paidTx: loan.paid_tx, dueAt: loan.due_at, owe: (Number(loan.principal) + Number(loan.fee) - Number(loan.repaid)) / 1e6, reason: loan.reason, recipientLink: loan.paid_tx ? `${PUBLIC_URL}/paid/${loan.id}` : null },
      steps: actions.map((a) => ({ at: a.at, kind: a.kind, ok: !!a.ok, tx: a.tx, reason: a.reason })),
      reason: j.reason,
    },
  };
}

async function repay(db: Db, who: Extract<Asker, { ok: true }>, input: any, pay: string | undefined, url: string): Promise<Reply> {
  const id = Number(input?.loan);
  const loan = Number.isInteger(id) ? (db.prepare("SELECT * FROM loans WHERE id = ?").get(id) as LoanRow | undefined) : undefined;
  if (!loan) return { status: 404, body: { error: "loan" } };
  if ((loan.person_ref ?? "").toLowerCase() !== who.personRef.toLowerCase()) return refuse(db, "/x402/repay", { status: 403, code: "not_your_loan", reason: "This loan belongs to another person" }, who.agentId);
  if (loan.status !== "active") return { status: 409, body: { error: "not_active", reason: `loan is ${loan.status}` } };
  const pending = db.prepare("SELECT id FROM agent_jobs WHERE kind = 'repay' AND loan_id = ? AND state = 'paid'").get(id);
  if (pending) return { status: 409, body: { error: "repayment_pending", reason: "a repayment for this loan is being recorded" } };
  const r = await currentRate(30_000);
  if (!r) return { status: 503, body: { error: "no_rate" } };
  const rate = r.rate < BigInt(loan.floor_rate) ? BigInt(loan.floor_rate) : r.rate; // never charged at worse than the floor
  const owe = (await chainClient.readContract({ address: LOAN_BOOK, abi: loanBookAbi, functionName: "usdtToClose", args: [BigInt(id), rate] })) as bigint;
  if (owe === 0n) return { status: 409, body: { error: "nothing_owed" } };
  const key = `repay:${id}`;
  const reqs = await requirementsFor(key, owe);
  const c = await charge(pay, reqs, { url, description: `Close ADELANTO loan ${id}: what is owed at ${Number(rate) / 1e6} naira per dollar; the security comes back in the same step` });
  if (!c.paid) return { status: 402, headers: c.headers, body: { ...(c.body as object), owe: Number(owe) / 1e6, nairaPerDollar: Number(rate) / 1e6 } };
  forgetQuote(key);
  const now = Math.floor(Date.now() / 1000);
  const job = db
    .prepare(`INSERT INTO agent_jobs (at, kind, agent, agent_id, person_ref, loan_id, usdt, rate, pay_tx) VALUES (?, 'repay', ?, ?, ?, ?, ?, ?, ?)`)
    .run(now, who.agent.toLowerCase(), Number(who.agentId), who.personRef.toLowerCase(), id, String(owe), String(rate), c.tx);
  logAction(db, { kind: "x402_repaid", loanId: id, ok: true, tx: c.tx, detail: { job: Number(job.lastInsertRowid), agentId: who.agentId.toString(), usdt: owe.toString() } });
  return { status: 202, headers: c.headers, body: { loan: id, paid: c.tx, usdt: Number(owe) / 1e6, status: "the lending agent records it on Celo within a few seconds; the security comes back in that step" } };
}

export type { Address };
