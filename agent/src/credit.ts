// Credit by person. A borrower verified with Self is one person however many
// wallets and agents they use: Self gives every agent of the same human the same
// nullifier, and we key the record by a one-way hash of it (personRef). Nothing
// about who they are is stored. Someone not verified is judged per wallet, at
// the contract's full 125% security.
//
// Rules (pure, tested):
//  - not verified: 125% security, ₦2,000 open at once, per wallet;
//  - verified: 50% security on the first loan, 10 points less for each loan
//    repaid on time (down to 0%); ₦5,000 open at once, ₦5,000 more for each
//    on-time repayment (up to ₦50,000);
//  - one person never has more open at once than the lender's agent may pay out
//    in a day (AT_ONCE, the Altana key's daily cNGN cap), whatever the record earned;
//  - a loan past its due date plus the grace period freezes that person on
//    every wallet and agent they have.
import { keccak256, encodeAbiParameters, type Hex } from "viem";
import type { Db } from "./db.ts";

export const GRACE = 3 * 24 * 3600; // seconds, as in LoanBook
const NAIRA = 1_000_000n;

export const UNVERIFIED = { bps: 12_500n, limit: 2_000n * NAIRA } as const;
export const VERIFIED = {
  firstBps: 5_000n,
  stepBps: 1_000n,
  firstLimit: 5_000n * NAIRA,
  stepLimit: 5_000n * NAIRA,
  maxLimit: 50_000n * NAIRA,
} as const;

/** The most one person may have open at once: the lending agent's Altana key may pay out ₦10,000 a day
 *  (grant.ts AGENT_LIMITS.cngnPerDay), so a line above it could never be paid. The record keeps growing
 *  (`earned`); what can be open follows the pool. */
export const AT_ONCE = 10_000n * NAIRA;

export type History = { onTime: number; late: number };
export type Credit = {
  verified: boolean;
  personRef?: Hex;
  bps: bigint; // security this person leaves, in basis points of the debt
  limit: bigint; // cNGN this person may have open at once (the earned line, at most AT_ONCE)
  earned: bigint; // the line their record has earned
  frozen: boolean;
  history: History;
};

/** A one-way reference to a Self nullifier: the same for all of a person's agents, and nothing more. */
export const personRefOf = (nullifier: bigint): Hex => keccak256(encodeAbiParameters([{ type: "uint256" }], [nullifier]));

export function creditFor(personRef: Hex | undefined, h: History): Credit {
  if (!personRef) return { verified: false, bps: UNVERIFIED.bps, limit: UNVERIFIED.limit, earned: UNVERIFIED.limit, frozen: false, history: h };
  const steps = BigInt(h.onTime);
  const down = VERIFIED.firstBps - VERIFIED.stepBps * steps;
  const up0 = VERIFIED.firstLimit + VERIFIED.stepLimit * steps;
  const earned = up0 < VERIFIED.maxLimit ? up0 : VERIFIED.maxLimit;
  return {
    verified: true,
    personRef,
    bps: down > 0n ? down : 0n,
    limit: earned < AT_ONCE ? earned : AT_ONCE,
    earned,
    frozen: h.late > 0,
    history: h,
  };
}

type HistRow = { status: string; due_at: number | null; ended_at: number | null };

/** On-time and late loans from rows of one person's (or one wallet's) loans. */
export function historyOf(rows: HistRow[], now: number): History {
  let onTime = 0;
  let late = 0;
  for (const r of rows) {
    if (r.due_at == null) continue; // never paid out
    const deadline = r.due_at + GRACE;
    if (r.status === "closed" && r.ended_at != null) {
      if (r.ended_at <= r.due_at) onTime++;
      else if (r.ended_at > deadline) late++;
    } else if (r.status === "settled") late++;
    else if (r.status === "active" && now > deadline) late++;
  }
  return { onTime, late };
}

/**
 * The person's record and how much they have open, read from the loan book copy.
 * A verified person's record covers loans their agents took (tagged with personRef)
 * and loans from their own wallets (the human wallet that owns their Self agents).
 */
export function personCredit(db: Db, personRef: Hex | undefined, wallets: string[], now: number, exceptLoan = 0): Credit & { open: bigint } {
  const ws = [...new Set(wallets.map((w) => w.toLowerCase()))];
  const inWallets = ws.length ? `borrower IN (${ws.map(() => "?").join(", ")})` : "0";
  const where = personRef ? `(person_ref = ? OR ${inWallets})` : inWallets;
  const keys = personRef ? [personRef.toLowerCase(), ...ws] : ws;
  const rows = db.prepare(`SELECT status, due_at, ended_at FROM loans WHERE ${where}`).all(...keys) as HistRow[];
  const c = creditFor(personRef, historyOf(rows, now));
  const open = BigInt(
    (db.prepare(`SELECT COALESCE(SUM(CAST(principal AS INTEGER)), 0) s FROM loans WHERE ${where} AND id != ? AND status IN ('requested', 'active')`).get(...keys, exceptLoan) as { s: number | bigint }).s,
  );
  return { ...c, open };
}

/** Remember that a wallet (a person's own, or one of their agents) belongs to a Self-verified person. */
export function rememberPerson(db: Db, wallet: string, personRef: Hex, agentId: bigint, kind: "human" | "agent", now = Math.floor(Date.now() / 1000)) {
  db.prepare(
    `INSERT INTO people (wallet, person_ref, agent_id, kind, checked_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (wallet) DO UPDATE SET person_ref = excluded.person_ref, agent_id = excluded.agent_id, kind = excluded.kind, checked_at = excluded.checked_at`,
  ).run(wallet.toLowerCase(), personRef.toLowerCase(), Number(agentId), kind, now);
}

/** The credit that applies to one loan: its person (from the loan or the borrower's wallet) or the wallet alone. */
export function creditForLoan(db: Db, loan: { id: number; borrower: string; person_ref?: string | null }, now: number) {
  const known = db.prepare("SELECT person_ref FROM people WHERE wallet = ?").get(loan.borrower.toLowerCase()) as { person_ref: string } | undefined;
  const ref = (loan.person_ref ?? known?.person_ref) as Hex | undefined;
  const wallets = ref
    ? [loan.borrower, ...(db.prepare("SELECT wallet FROM people WHERE person_ref = ?").all(ref.toLowerCase()) as { wallet: string }[]).map((r) => r.wallet)]
    : [loan.borrower];
  return personCredit(db, ref, wallets, now, loan.id);
}
