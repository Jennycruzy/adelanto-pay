// Local record. Loans and events are copied from the chain by the indexer
// (the chain stays the source of truth); actions are the agent's own
// decisions, including every refusal and its reason.
import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

export type Db = DatabaseSync;

export function openDb(path = process.env.DB_PATH ?? "data/adelanto.sqlite"): Db {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  // Wait for a lock before anything else: the web server and the agent open the
  // same file, and switching it to WAL needs a moment of exclusive access.
  db.exec("PRAGMA busy_timeout = 5000;");
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS events (
      tx TEXT NOT NULL, log_index INTEGER NOT NULL, block INTEGER NOT NULL, at INTEGER NOT NULL,
      name TEXT NOT NULL, loan_id INTEGER, args TEXT NOT NULL,
      PRIMARY KEY (tx, log_index)
    );
    CREATE TABLE IF NOT EXISTS loans (
      id INTEGER PRIMARY KEY, borrower TEXT NOT NULL, recipient TEXT NOT NULL,
      principal TEXT NOT NULL, fee TEXT NOT NULL, security TEXT NOT NULL, floor_rate TEXT NOT NULL, term INTEGER NOT NULL,
      status TEXT NOT NULL, repaid TEXT NOT NULL DEFAULT '0',
      requested_at INTEGER NOT NULL, requested_tx TEXT NOT NULL,
      paid_at INTEGER, paid_tx TEXT, paid_rate TEXT, due_at INTEGER,
      ended_at INTEGER, ended_tx TEXT, reason TEXT
    );
    CREATE INDEX IF NOT EXISTS loans_borrower ON loans (borrower);
    CREATE TABLE IF NOT EXISTS actions (
      id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, kind TEXT NOT NULL,
      loan_id INTEGER, ok INTEGER NOT NULL, tx TEXT, reason TEXT, detail TEXT
    );
    CREATE TABLE IF NOT EXISTS inflows (
      tx TEXT NOT NULL, log_index INTEGER NOT NULL, block INTEGER NOT NULL, at INTEGER NOT NULL,
      borrower TEXT NOT NULL, sender TEXT NOT NULL, amount TEXT NOT NULL,
      state TEXT NOT NULL DEFAULT 'new', tries INTEGER NOT NULL DEFAULT 0, next_try INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (tx, log_index)
    );
    CREATE TABLE IF NOT EXISTS rates (at INTEGER NOT NULL, venue TEXT NOT NULL, rate TEXT NOT NULL, textile TEXT, uniswap TEXT);
  `);
  // Credit by person: the Self person reference a loan was opened for, and the security level it was paid at.
  const cols = new Set((db.prepare("PRAGMA table_info(loans)").all() as { name: string }[]).map((c) => c.name));
  // Another process (web server or agent) may add the same column at the same moment.
  const addColumn = (sql: string) => {
    try {
      db.exec(sql);
    } catch (e: any) {
      if (!/duplicate column name/i.test(String(e?.message))) throw e;
    }
  };
  if (!cols.has("person_ref")) addColumn("ALTER TABLE loans ADD COLUMN person_ref TEXT");
  if (!cols.has("security_bps")) addColumn("ALTER TABLE loans ADD COLUMN security_bps INTEGER");
  db.exec("CREATE INDEX IF NOT EXISTS loans_person ON loans (person_ref)");
  // Wallets and agents checked against the Self registry: which person (one-way reference) each belongs to.
  db.exec(`CREATE TABLE IF NOT EXISTS people (
    wallet TEXT PRIMARY KEY, person_ref TEXT NOT NULL, agent_id INTEGER NOT NULL, kind TEXT NOT NULL, checked_at INTEGER NOT NULL
  )`);
  db.exec("CREATE INDEX IF NOT EXISTS people_person ON people (person_ref)");
  // Work agents paid for over x402, waiting for the lending agent to carry it out on Celo.
  db.exec(`CREATE TABLE IF NOT EXISTS agent_jobs (
    id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, kind TEXT NOT NULL,
    agent TEXT NOT NULL, agent_id INTEGER NOT NULL, person_ref TEXT NOT NULL,
    recipient TEXT, principal TEXT, security TEXT, floor_rate TEXT, term INTEGER, bps INTEGER,
    loan_id INTEGER, usdt TEXT NOT NULL, rate TEXT, pay_tx TEXT NOT NULL UNIQUE,
    state TEXT NOT NULL DEFAULT 'paid', tries INTEGER NOT NULL DEFAULT 0, result_tx TEXT, reason TEXT
  )`);
  return db;
}

export const getMeta = (db: Db, k: string) => (db.prepare("SELECT v FROM meta WHERE k = ?").get(k) as { v: string } | undefined)?.v;
export const setMeta = (db: Db, k: string, v: string) =>
  db.prepare("INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v").run(k, v);

export function logAction(
  db: Db,
  a: { kind: string; loanId?: number; ok: boolean; tx?: string; reason?: string; detail?: unknown },
) {
  db.prepare("INSERT INTO actions (at, kind, loan_id, ok, tx, reason, detail) VALUES (?, ?, ?, ?, ?, ?, ?)").run(
    Math.floor(Date.now() / 1000),
    a.kind,
    a.loanId ?? null,
    a.ok ? 1 : 0,
    a.tx ?? null,
    a.reason ?? null,
    a.detail === undefined ? null : JSON.stringify(a.detail, (_k, x) => (typeof x === "bigint" ? x.toString() : x)),
  );
}

export type LoanRow = {
  id: number; borrower: string; recipient: string; principal: string; fee: string; security: string;
  floor_rate: string; term: number; status: string; repaid: string; requested_at: number; requested_tx: string;
  paid_at: number | null; paid_tx: string | null; paid_rate: string | null; due_at: number | null;
  ended_at: number | null; ended_tx: string | null; reason: string | null;
  person_ref?: string | null; security_bps?: number | null;
};
