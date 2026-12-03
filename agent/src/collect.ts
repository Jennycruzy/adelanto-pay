// Auto-repay. When dollars arrive in a borrower's wallet while a loan is open, the
// agent collects a repayment through LoanBook.collect: the contract pulls USD₮ only
// from the allowance the borrower gave when they borrowed, never more than is owed
// at today's rate, and never at a rate below the borrower's own floor.
import { encodeFunctionData, erc20Abi, parseAbiItem, type Address, type Hex } from "viem";
import { chainClient } from "./chain.ts";
import { getMeta, logAction, setMeta, type Db, type LoanRow } from "./db.ts";
import { loanBookAbi } from "../../shared/abi.ts";
import { LOAN_BOOK, TOKENS } from "../../shared/celo.ts";

const TRANSFER = parseAbiItem("event Transfer(address indexed from, address indexed to, uint256 value)");
const CHUNK = 5_000n;
const MAX_TRIES = 5;

export type CollectPlan = { act: "collect"; amount: bigint } | { act: "hold"; reason: string } | { act: "skip"; reason: string };

/**
 * What to collect after an inflow. `hold` waits and tries again (the rate may come back);
 * `skip` closes the inflow with a reason the borrower can read.
 */
export function planCollect(p: { inflow: bigint; balance: bigint; allowance: bigint; toClose: bigint; rate?: bigint; floor: bigint }): CollectPlan {
  if (!p.rate) return { act: "hold", reason: "no rate from Textile FX or Uniswap yet" };
  if (p.rate < p.floor) return { act: "hold", reason: "rate below your floor" };
  if (p.toClose === 0n) return { act: "skip", reason: "nothing owed" };
  if (p.allowance === 0n) return { act: "skip", reason: "no auto-repay allowance left; repay in the app" };
  let amount = p.inflow;
  for (const cap of [p.balance, p.allowance, p.toClose]) if (cap < amount) amount = cap;
  if (amount === 0n) return { act: "skip", reason: "the dollars already left the wallet" };
  return { act: "collect", amount };
}

/** Copy USD₮ transfers into wallets that have an open loan. LoanBook's own payments (security coming back) do not count. */
export async function syncInflows(db: Db): Promise<number> {
  const active = db.prepare("SELECT borrower, MIN(paid_at) paid FROM loans WHERE status = 'active' GROUP BY borrower").all() as { borrower: string; paid: number }[];
  // Read only as far as the loan record has been read, so a loan paid in a block is known before that block's transfers are.
  const latest = BigInt(getMeta(db, "indexed_block") ?? "0");
  let from = BigInt(getMeta(db, "inflow_block") ?? "0") + 1n;
  if (!active.length) {
    setMeta(db, "inflow_block", String(latest));
    return 0;
  }
  if (from === 1n) {
    // First run: start at the earliest open loan's payout.
    const first = db.prepare("SELECT MIN(e.block) b FROM events e JOIN loans l ON l.id = e.loan_id WHERE e.name = 'LoanPaid' AND l.status = 'active'").get() as { b: number | null };
    from = first.b ? BigInt(first.b) : latest;
  }
  const borrowers = active.map((a) => a.borrower as Address);
  let stored = 0;
  while (from <= latest) {
    const to = from + CHUNK - 1n < latest ? from + CHUNK - 1n : latest;
    const logs = await chainClient.getLogs({ address: TOKENS.USDT as Address, event: TRANSFER, args: { to: borrowers }, fromBlock: from, toBlock: to });
    const times = new Map<bigint, number>();
    for (const l of logs) {
      if (l.args.from!.toLowerCase() === LOAN_BOOK.toLowerCase()) continue;
      if (!times.has(l.blockNumber!)) times.set(l.blockNumber!, Number((await chainClient.getBlock({ blockNumber: l.blockNumber! })).timestamp));
      const at = times.get(l.blockNumber!)!;
      // Only dollars that arrive after the loan was paid repay it.
      const borrower = l.args.to!.toLowerCase();
      if (at < active.find((a) => a.borrower === borrower)!.paid) continue;
      const r = db
        .prepare("INSERT OR IGNORE INTO inflows (tx, log_index, block, at, borrower, sender, amount) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .run(l.transactionHash!, l.logIndex!, Number(l.blockNumber), at, borrower, l.args.from!.toLowerCase(), String(l.args.value));
      stored += Number(r.changes);
    }
    setMeta(db, "inflow_block", String(to));
    from = to + 1n;
  }
  return stored;
}

export type Send = (data: Hex) => Promise<{ ok: boolean; tx?: string; code?: string; error?: string }>;
type Inflow = { tx: string; log_index: number; borrower: string; amount: string; tries: number };

/** Answer each new inflow: collect, wait, or close it with a reason. Every outcome is written down. */
export async function collectInflows(db: Db, rate: { rate: bigint; venue: string } | undefined, send: (loan: LoanRow) => Send, now = Date.now()) {
  const pending = db.prepare("SELECT * FROM inflows WHERE state = 'new' AND next_try <= ? ORDER BY block, log_index").all(now) as Inflow[];
  for (const inf of pending) {
    const loan = db.prepare("SELECT * FROM loans WHERE borrower = ? AND status = 'active' ORDER BY id LIMIT 1").get(inf.borrower) as LoanRow | undefined;
    const done = (state: string) => db.prepare("UPDATE inflows SET state = ? WHERE tx = ? AND log_index = ?").run(state, inf.tx, inf.log_index);
    const later = (ms: number) => db.prepare("UPDATE inflows SET tries = tries + 1, next_try = ? WHERE tx = ? AND log_index = ?").run(now + ms, inf.tx, inf.log_index);
    if (!loan) {
      done("no loan");
      continue;
    }
    const owner = inf.borrower as Address;
    const [balance, allowance, toClose] = await Promise.all([
      chainClient.readContract({ address: TOKENS.USDT as Address, abi: erc20Abi, functionName: "balanceOf", args: [owner] }),
      chainClient.readContract({ address: TOKENS.USDT as Address, abi: erc20Abi, functionName: "allowance", args: [owner, LOAN_BOOK] }),
      rate ? (chainClient.readContract({ address: LOAN_BOOK, abi: loanBookAbi, functionName: "usdtToClose", args: [BigInt(loan.id), rate.rate] } as any) as Promise<bigint>) : Promise.resolve(0n),
    ]);
    const plan = planCollect({ inflow: BigInt(inf.amount), balance, allowance, toClose, rate: rate?.rate, floor: BigInt(loan.floor_rate) });
    const detail = { inflow: inf.amount, inflowTx: inf.tx, balance, allowance, toClose, rate: rate?.rate, venue: rate?.venue };
    if (plan.act === "hold") {
      if (inf.tries + 1 >= MAX_TRIES) {
        done("held");
        logAction(db, { kind: "collect", loanId: loan.id, ok: false, reason: plan.reason, detail });
      } else later(10 * 60_000);
      continue;
    }
    if (plan.act === "skip") {
      done("skipped");
      logAction(db, { kind: "collect", loanId: loan.id, ok: false, reason: plan.reason, detail });
      continue;
    }
    const data = encodeFunctionData({ abi: loanBookAbi, functionName: "collect", args: [BigInt(loan.id), plan.amount, rate!.rate] } as any);
    const r = await send(loan)(data);
    if (r.ok) {
      done("collected");
      logAction(db, { kind: "collect", loanId: loan.id, ok: true, tx: r.tx, detail: { ...detail, collected: plan.amount } });
    } else if (inf.tries + 1 >= MAX_TRIES) {
      done("failed");
      logAction(db, { kind: "collect", loanId: loan.id, ok: false, reason: r.code ?? "collect failed", detail: { ...detail, error: r.error } });
    } else later(2 * 60_000);
  }
}
