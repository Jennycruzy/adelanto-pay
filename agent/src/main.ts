// The ADELANTO agent. Every few seconds: copy new LoanBook events, read the pool
// and today's rate, and answer each open request through the agent's Altana
// session key (it can do nothing else). Every decision is written down.
import { erc20Abi, type Address, type Hex } from "viem";
import { altana, altanaPreTagged } from "./altana.ts";
import { buyNaira, type Executor } from "./convert.ts";
import { loadSession } from "./session.ts";
import { chainClient } from "./chain.ts";
import { logAction, openDb, setMeta, type LoanRow } from "./db.ts";
import { syncOnce } from "./indexer.ts";
import { currentRate } from "./rate.ts";
import { decide } from "./decide.ts";
import { creditForLoan } from "./credit.ts";
import { runJobs } from "./jobs.ts";
import { answer } from "./answer.ts";
import { plan, toDollars } from "./treasury.ts";
import { collectInflows, syncInflows } from "./collect.ts";
import { settleOverdue } from "./settle.ts";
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
let nextPoolCheck = 0;
const POOL_EVERY_MS = 10 * 60_000;
let stopping = false;

const read = <T>(functionName: string, args: unknown[], address: Address = LOAN_BOOK, abi: any = loanBookAbi) =>
  chainClient.readContract({ address, abi, functionName, args } as any) as Promise<T>;

/** Sends one LoanBook call through the agent's Altana session key: the only key it has. */
function sendFor(loan: LoanRow, kind: string) {
  return async (data: Hex) => {
    busy.add(loan.id);
    try {
      const r = await altana.execute({ session, calls: [{ to: LOAN_BOOK, value: 0n, data }] });
      const ok = r.status === "CONFIRMED";
      if (ok) recent.set(loan.id, Date.now());
      console.log(`${kind} loan ${loan.id}: ${r.status} ${r.transactionHash}`);
      return { ok, tx: r.transactionHash, code: ok ? undefined : String(r.status) };
    } catch (e: any) {
      console.error(`${kind} loan ${loan.id} failed: ${e?.code ?? ""} ${String(e?.message ?? e).slice(0, 200)}`);
      return { ok: false, code: e?.code ?? "error", error: String(e?.message ?? e).slice(0, 300) };
    } finally {
      busy.delete(loan.id);
    }
  };
}

/** LoanBook calls for work agents paid for over x402 (jobs.ts). */
const sendJob = async (data: Hex) => {
  try {
    const r = await altana.execute({ session, calls: [{ to: LOAN_BOOK, value: 0n, data }] });
    const ok = r.status === "CONFIRMED";
    console.log(`x402 job: ${r.status} ${r.transactionHash}`);
    return { ok, tx: r.transactionHash, code: ok ? undefined : String(r.status) };
  } catch (e: any) {
    return { ok: false, code: e?.code ?? "error", error: String(e?.message ?? e).slice(0, 300) };
  }
};

/** Pool calls through the agent's session key. Textile swaps already carry our one merged tag. */
const execute: Executor = async (calls, preTagged) => {
  try {
    const r = await (preTagged ? altanaPreTagged : altana).execute({ session, calls });
    return { ok: r.status === "CONFIRMED", tx: r.transactionHash, code: r.status === "CONFIRMED" ? undefined : String(r.status) };
  } catch (e: any) {
    return { ok: false, code: e?.code ?? "error", error: String(e?.message ?? e).slice(0, 300) };
  }
};

async function tick() {
  await syncOnce(db);
  if (!stopping) await runJobs(db, sendJob);
  const open = db.prepare("SELECT * FROM loans WHERE status = 'requested' ORDER BY id").all() as LoanRow[];
  const rate = await currentRate();
  const now = Math.floor(Date.now() / 1000);
  if (rate && now - lastRateLog >= 60) {
    db.prepare("INSERT INTO rates (at, venue, rate, textile, uniswap) VALUES (?, ?, ?, ?, ?)").run(now, rate.venue, String(rate.rate), rate.textile?.toString() ?? null, rate.uniswap?.toString() ?? null);
    lastRateLog = now;
  }
  setMeta(db, "agent_tick", String(now));
  // Auto-repay: dollars that arrived in a borrower's wallet go toward their open loan.
  if (!stopping) {
    await syncInflows(db);
    await collectInflows(db, rate, (loan) => sendFor(loan, "collect"));
    // Still unpaid three days after the due date: closed from the security, the rest goes back.
    await settleOverdue(db, rate?.rate, (loan) => sendFor(loan, "settle"));
  }
  if (!open.length) return managePool(rate?.uniswap);

  const block = await chainClient.getBlock();
  const chainNow = Number(block.timestamp);
  const [poolCngn, poolUsdt, poolAllowance, dailyCap, paidToday] = await Promise.all([
    read<bigint>("balanceOf", [pool], TOKENS.cNGN, erc20Abi),
    read<bigint>("balanceOf", [pool], TOKENS.USDT, erc20Abi),
    read<bigint>("allowance", [pool, LOAN_BOOK], TOKENS.cNGN, erc20Abi),
    read<bigint>("dailyCap", []),
    read<bigint>("disbursedOnDay", [BigInt(Math.floor(chainNow / 86_400))]),
  ]);

  let committed = 0n; // naira this tick has already promised, so two requests cannot both take the last of the pool
  let usdtLeft = poolUsdt; // dollars this tick has not yet converted
  for (const loan of open) {
    if (busy.has(loan.id) || stopping) continue;
    if (Date.now() - (recent.get(loan.id) ?? 0) < RECENT_MS) continue;
    // One line per person: all their wallets and Self agents share it (credit.ts).
    const credit = creditForLoan(db, loan, chainNow);
    const ctx = {
      now: chainNow,
      rate: rate?.rate,
      poolCngn: poolCngn - committed,
      poolUsdt: usdtLeft,
      poolAllowance: poolAllowance - committed,
      paidToday: paidToday + committed,
      dailyCap,
      borrowerOpen: credit.open,
      personLimit: credit.limit,
      bps: credit.bps,
      frozen: credit.frozen,
    };
    const d = decide(loan, ctx);
    if (d.act === "wait") continue;
    const buy = async (naira: bigint, r: bigint) => {
      const b = await buyNaira(pool, naira, r, usdtLeft, execute);
      if (b.ok) usdtLeft -= b.sold;
      else committed += naira; // paid from naira on hand
      return b;
    };
    await answer(db, loan, ctx, { venue: rate?.venue, textile: rate?.textile, uniswap: rate?.uniswap }, sendFor(loan, d.act), buy);
  }
}

/** Between loans: keep a small naira buffer and turn the rest back into dollars on Textile FX. */
async function managePool(uniswap: bigint | undefined) {
  if (Date.now() < nextPoolCheck || stopping) return;
  nextPoolCheck = Date.now() + POOL_EVERY_MS;
  const dayStart = Math.floor(Date.now() / 86_400_000) * 86_400;
  const done = db.prepare("SELECT detail FROM actions WHERE kind = 'treasury' AND ok = 1 AND at >= ?").all(dayStart) as { detail: string }[];
  const convertedToday = done.reduce((t, r) => t + BigInt(JSON.parse(r.detail).sold ?? 0), 0n);
  const poolCngn = await read<bigint>("balanceOf", [pool], TOKENS.cNGN, erc20Abi);
  const naira = plan(poolCngn, convertedToday);
  if (!naira) return;
  const r = await toDollars(pool, naira, uniswap, execute);
  console.log(`pool: convert ₦${Number(naira) / 1e6} -> ${r.ok ? `$${Number(r.bought) / 1e6} ${r.tx}` : r.reason}`);
  if (r.ok) logAction(db, { kind: "treasury", ok: true, tx: r.tx, detail: { venue: "textile", sold: r.sold, bought: r.bought, rate: r.rate, uniswap: r.uniswap, rfqId: r.rfqId, poolCngn } });
  else {
    logAction(db, { kind: "treasury", ok: false, reason: r.reason, detail: { sold: r.sold, textile: r.textile, uniswap: r.uniswap, poolCngn, error: r.error } });
    // Textile holds a quoted amount for a few minutes; try again as soon as it says the hold ends.
    if (r.retryAfterMs) nextPoolCheck = Date.now() + r.retryAfterMs + 5_000;
    // The key's naira limit is per UTC day: wait for tomorrow rather than retrying today.
    if (r.error === "spend_limit_exceeded") nextPoolCheck = (Math.floor(Date.now() / 86_400_000) + 1) * 86_400_000 + 120_000;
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
