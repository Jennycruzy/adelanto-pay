// Copies LoanBook events from the chain into the local record, in block order.
import { parseAbi, parseEventLogs, hexToString, type Log } from "viem";
import { chainClient } from "./chain.ts";
import { loanBookAbi } from "../../shared/abi.ts";
import { EARLIER_LOAN_BOOK, LOAN_BOOK } from "../../shared/celo.ts";
import { getMeta, setMeta, type Db } from "./db.ts";

export const DEPLOY_BLOCK = 84345560n;
const CHUNK = 5_000n;
/** Forno is several nodes behind one address; the newest block may not have reached the one that answers. */
const TIP_LAG = 3n;

type Parsed = ReturnType<typeof parseEventLogs<typeof loanBookAbi>>[number];

/** Both books' events: the earlier book's LoanPaid had no security level (it was always 125%). */
const earlierLoanPaid = parseAbi(["event LoanPaid(uint256 indexed id, address indexed recipient, uint256 principal, uint256 rate, uint256 dueAt)"]);
const eventsAbi = [...loanBookAbi, ...earlierLoanPaid] as const;
export const BOOKS = [...new Set([EARLIER_LOAN_BOOK, LOAN_BOOK])];

const s = (v: unknown) => JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x));

/** Apply one event to the loans table. Pure database work, so tests can feed it events directly. */
export function applyEvent(db: Db, e: { name: string; args: any; tx: string; at: number }) {
  const a = e.args;
  const id = a.id !== undefined ? Number(a.id) : null;
  switch (e.name) {
    case "LoanRequested":
      db.prepare(
        `INSERT OR IGNORE INTO loans (id, borrower, recipient, principal, fee, security, floor_rate, term, status, requested_at, requested_tx)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'requested', ?, ?)`,
      ).run(id, a.borrower.toLowerCase(), a.recipient.toLowerCase(), String(a.principal), String(a.fee), String(a.security), String(a.floorRate), Number(a.term), e.at, e.tx);
      break;
    case "LoanPaid":
      db.prepare("UPDATE loans SET status = 'active', paid_at = ?, paid_tx = ?, paid_rate = ?, due_at = ?, security_bps = ? WHERE id = ?").run(e.at, e.tx, String(a.rate), Number(a.dueAt), a.securityBps !== undefined ? Number(a.securityBps) : 12_500, id);
      break;
    case "OpenedFor":
      db.prepare("UPDATE loans SET person_ref = ? WHERE id = ?").run(String(a.person).toLowerCase(), id);
      break;
    case "LoanRejected":
      db.prepare("UPDATE loans SET status = 'rejected', ended_at = ?, ended_tx = ?, reason = ? WHERE id = ?").run(e.at, e.tx, reasonText(a.reason), id);
      break;
    case "LoanCancelled":
      db.prepare("UPDATE loans SET status = 'cancelled', ended_at = ?, ended_tx = ? WHERE id = ?").run(e.at, e.tx, id);
      break;
    case "Repaid":
      db.prepare("UPDATE loans SET repaid = CAST(CAST(repaid AS INTEGER) + ? AS TEXT) WHERE id = ?").run(String(a.credit), id);
      break;
    case "LoanClosed":
      db.prepare("UPDATE loans SET status = 'closed', ended_at = ?, ended_tx = ? WHERE id = ?").run(e.at, e.tx, id);
      break;
    case "LoanSettled":
      db.prepare("UPDATE loans SET status = 'settled', ended_at = ?, ended_tx = ? WHERE id = ?").run(e.at, e.tx, id);
      break;
  }
}

export function reasonText(b: `0x${string}`): string {
  try {
    return hexToString(b, { size: 32 }).replace(/\0+$/, "");
  } catch {
    return b;
  }
}

/** Read new events up to the latest block. Returns how many were stored. */
export async function syncOnce(db: Db): Promise<number> {
  const latest = (await chainClient.getBlockNumber()) - TIP_LAG;
  let from = BigInt(getMeta(db, "indexed_block") ?? String(DEPLOY_BLOCK - 1n)) + 1n;
  let stored = 0;
  const times = new Map<bigint, number>();
  while (from <= latest) {
    const to = from + CHUNK - 1n < latest ? from + CHUNK - 1n : latest;
    const logs = await chainClient.getLogs({ address: BOOKS, fromBlock: from, toBlock: to });
    const parsed = parseEventLogs({ abi: eventsAbi, logs: logs as Log[] }) as unknown as Parsed[];
    db.exec("BEGIN");
    try {
      for (const p of parsed) {
        if (!times.has(p.blockNumber)) times.set(p.blockNumber, Number((await chainClient.getBlock({ blockNumber: p.blockNumber })).timestamp));
        const at = times.get(p.blockNumber)!;
        const r = db
          .prepare("INSERT OR IGNORE INTO events (tx, log_index, block, at, name, loan_id, args) VALUES (?, ?, ?, ?, ?, ?, ?)")
          .run(p.transactionHash, p.logIndex, Number(p.blockNumber), at, p.eventName, (p.args as any).id !== undefined ? Number((p.args as any).id) : null, s(p.args));
        if (r.changes) {
          applyEvent(db, { name: p.eventName, args: p.args, tx: p.transactionHash, at });
          stored++;
        }
      }
      setMeta(db, "indexed_block", String(to));
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
    from = to + 1n;
  }
  return stored;
}
