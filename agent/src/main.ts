// The ADELANTO agent. Every few seconds: copy new LoanBook events, read the pool
// and today's rate, and answer each open request through the agent's Altana
// session key (it can do nothing else). Every decision is written down.
import { encodeFunctionData, erc20Abi, stringToHex, type Address, type Hex } from "viem";
import { altana } from "./altana.ts";
import { loadSession } from "./session.ts";
import { chainClient } from "./chain.ts";
import { openDb, logAction, setMeta, type LoanRow } from "./db.ts";
import { syncOnce } from "./indexer.ts";
import { currentRate } from "./rate.ts";
import { decide, PERSON_LIMIT } from "./decide.ts";
import { loanBookAbi } from "../../shared/abi.ts";
import { LOAN_BOOK, TOKENS } from "../../shared/celo.ts";

const TICK_MS = Number(process.env.TICK_MS ?? 4_000);
const db = openDb();
const session = loadSession();
const pool = session.walletAddress as Address;
const busy = new Set<number>();
/** Loans acted on recently. The indexer runs a few blocks behind the tip, so a paid loan can still read as
 *  open for a tick or two; without this the agent would send a second payout that can only fail. */
const recent = new Map<number, number>();
const RECENT_MS = 90_000;
let lastRateLog = 0;
let stopping = false;

const read = <T>(functionName: string, args: unknown[], address: Address = LOAN_BOOK, abi: any = loanBookAbi) =>
  chainClient.readContract({ address, abi, functionName, args } as any) as Promise<T>;

async function act(loan: LoanRow, kind: "disburse" | "reject", data: Hex, detail: Record<string, unknown>) {
  busy.add(loan.id);
  try {
    const r = await altana.execute({ session, calls: [{ to: LOAN_BOOK, value: 0n, data }] });
    logAction(db, { kind, loanId: loan.id, ok: r.status === "CONFIRMED", tx: r.transactionHash, detail });
    if (r.status === "CONFIRMED") recent.set(loan.id, Date.now());
    console.log(`${kind} loan ${loan.id}: ${r.status} ${r.transactionHash}`);
  } catch (e: any) {
    logAction(db, { kind, loanId: loan.id, ok: false, reason: e?.code ?? "error", detail: { ...detail, error: String(e?.message ?? e).slice(0, 300) } });
    console.error(`${kind} loan ${loan.id} failed: ${e?.code ?? ""} ${String(e?.message ?? e).slice(0, 200)}`);
  } finally {
    busy.delete(loan.id);
  }
}

async function tick() {
  await syncOnce(db);
  const open = db.prepare("SELECT * FROM loans WHERE status = 'requested' ORDER BY id").all() as LoanRow[];
  const rate = await currentRate();
  const now = Math.floor(Date.now() / 1000);
  if (rate && now - lastRateLog >= 60) {
    db.prepare("INSERT INTO rates (at, venue, rate, textile, uniswap) VALUES (?, ?, ?, ?, ?)").run(now, rate.venue, String(rate.rate), rate.textile?.toString() ?? null, rate.uniswap?.toString() ?? null);
    lastRateLog = now;
  }
  setMeta(db, "agent_tick", String(now));
  if (!open.length) return;

  const block = await chainClient.getBlock();
  const chainNow = Number(block.timestamp);
  const [poolCngn, poolAllowance, dailyCap, paidToday] = await Promise.all([
    read<bigint>("balanceOf", [pool], TOKENS.cNGN, erc20Abi),
    read<bigint>("allowance", [pool, LOAN_BOOK], TOKENS.cNGN, erc20Abi),
    read<bigint>("dailyCap", []),
    read<bigint>("disbursedOnDay", [BigInt(Math.floor(chainNow / 86_400))]),
  ]);

  let committed = 0n; // naira this tick has already promised, so two requests cannot both take the last of the pool
  for (const loan of open) {
    if (busy.has(loan.id) || stopping) continue;
    if (Date.now() - (recent.get(loan.id) ?? 0) < RECENT_MS) continue;
    const borrowerOpen = BigInt(
      (db.prepare("SELECT COALESCE(SUM(CAST(principal AS INTEGER)), 0) s FROM loans WHERE borrower = ? AND id != ? AND status IN ('requested', 'active')").get(loan.borrower, loan.id) as { s: number | bigint }).s,
    );
    const d = decide(loan, {
      now: chainNow,
      rate: rate?.rate,
      poolCngn: poolCngn - committed,
      poolAllowance: poolAllowance - committed,
      paidToday: paidToday + committed,
      dailyCap,
      borrowerOpen,
      personLimit: PERSON_LIMIT,
    });
    const detail = { rate: rate?.rate, venue: rate?.venue, textile: rate?.textile, uniswap: rate?.uniswap, poolCngn, borrowerOpen };
    if (d.act === "disburse") {
      committed += BigInt(loan.principal);
      await act(loan, "disburse", encodeFunctionData({ abi: loanBookAbi, functionName: "disburse", args: [BigInt(loan.id), d.rate] }), detail);
    } else if (d.act === "reject") {
      await act(loan, "reject", encodeFunctionData({ abi: loanBookAbi, functionName: "reject", args: [BigInt(loan.id), stringToHex(d.reason, { size: 32 })] }), { ...detail, reason: d.reason });
    }
  }
}

async function run() {
  console.log(`agent on: pool ${pool}, LoanBook ${LOAN_BOOK}, key expires ${new Date(session.expiry * 1000).toISOString()}`);
  while (!stopping) {
    try {
      await tick();
    } catch (e: any) {
      console.error("tick failed:", String(e?.message ?? e).slice(0, 300));
    }
    await new Promise((r) => setTimeout(r, TICK_MS));
  }
  console.log("agent stopped");
}

for (const sig of ["SIGTERM", "SIGINT"] as const) process.on(sig, () => (stopping = true));
await run();
