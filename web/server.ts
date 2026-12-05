// pay.adelanto.space: the MiniPay app, its API, and the public proof page.
// Reads the same record the agent writes; reads balances and limits from the chain.
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { erc20Abi, getAddress, isAddress, type Address } from "viem";
import { chainClient } from "../agent/src/chain.ts";
import { openDb, getMeta, type LoanRow } from "../agent/src/db.ts";
import { currentRate } from "../agent/src/rate.ts";
import { PERSON_LIMIT, REQUEST_TTL } from "../agent/src/decide.ts";
import { loanBookAbi } from "../shared/abi.ts";
import { LOAN_BOOK, TOKENS } from "../shared/celo.ts";
import { TAG } from "../shared/tag.ts";
import { BOOK, loanTerms } from "../shared/terms.ts";
import { PORT, PUBLIC_RPC, PUBLIC_URL } from "../shared/config.ts";
import { proofPage } from "./proof.ts";
import { facts, watchFacts } from "./facts.ts";
import { handleAgents } from "./agents.ts";
import { creditView, link, selfStatus } from "./selfVerify.ts";
import { myAgents, setLimit, setStopAll } from "./myAgents.ts";
import { paidView, toDollarsDone, toDollarsQuote } from "./toDollars.ts";

const POOL: Address = "0xc6972969D87914DB0a2B5533b9f948dC5a139518";
const AGENT_ID = 10212;
const AGENT_KEY: Address = "0xE8cB20215Ce47196B7f1A4AF2E86b9B231e9e2Bd";
const PUBLIC_DIR = new URL("./public/", import.meta.url).pathname;
const db = openDb();

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".json": "application/json",
  ".txt": "text/plain; charset=utf-8",
};

const big = (_k: string, v: unknown) => (typeof v === "bigint" ? v.toString() : v);
function send(res: ServerResponse, status: number, body: unknown, type = "application/json") {
  const text = type === "application/json" ? JSON.stringify(body, big) : String(body);
  res.writeHead(status, { "content-type": type, "cache-control": "no-store" });
  res.end(text);
}

const balance = (token: Address, who: Address) =>
  chainClient.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [who] });

async function status() {
  const rate = await currentRate(30_000);
  const day = BigInt(Math.floor(Date.now() / 1000 / 86_400));
  const [poolCngn, poolUsdt, paidToday, dailyCap] = await Promise.all([
    balance(TOKENS.cNGN, POOL),
    balance(TOKENS.USDT, POOL),
    chainClient.readContract({ address: LOAN_BOOK, abi: loanBookAbi, functionName: "disbursedOnDay", args: [day] }),
    chainClient.readContract({ address: LOAN_BOOK, abi: loanBookAbi, functionName: "dailyCap" }),
  ]);
  const tick = Number(getMeta(db, "agent_tick") ?? 0);
  return {
    pool: POOL,
    loanBook: LOAN_BOOK,
    usdt: TOKENS.USDT,
    cngn: TOKENS.cNGN,
    tag: TAG,
    rpc: PUBLIC_RPC,
    agentId: AGENT_ID,
    rate: rate && { rate: rate.rate, venue: rate.venue, textile: rate.textile, uniswap: rate.uniswap, at: rate.at },
    poolCngn,
    poolUsdt,
    paid: paidStats(),
    paidToday,
    dailyCap,
    limits: { minLoan: BOOK.minLoan, maxLoan: BOOK.maxLoan, person: PERSON_LIMIT, maxTermDays: BOOK.maxTermDays, requestTtl: REQUEST_TTL },
    agent: { lastTick: tick, live: Date.now() / 1000 - tick < 60 },
  };
}

/** Loans paid so far and the median seconds from request to payout, from the record. */
function paidStats() {
  const rows = db.prepare("SELECT paid_at - requested_at AS s FROM loans WHERE paid_at IS NOT NULL ORDER BY s").all() as { s: number }[];
  return { loans: rows.length, medianSeconds: rows.length ? rows[Math.floor(rows.length / 2)].s : null };
}

async function terms(url: URL) {
  const amount = Number(url.searchParams.get("amount"));
  const days = Number(url.searchParams.get("days") ?? 30);
  if (!Number.isFinite(amount) || amount <= 0) throw new HttpError(400, "amount in naira, e.g. ?amount=1000");
  const rate = await currentRate(30_000);
  if (!rate) throw new HttpError(503, "no rate right now; try again in a minute");
  // A wallet linked to a Self-verified person leaves the security its record allows; anyone else 125%.
  const who = url.searchParams.get("address");
  const bps = who && isAddress(who, { strict: false }) ? BigInt(Math.round(creditView(db, who).securityPercent * 100)) : BOOK.securityBps;
  try {
    return { ...loanTerms(BigInt(Math.round(amount * 100)) * 10_000n, rate.rate, days, bps), securityPercent: Number(bps) / 100, venue: rate.venue };
  } catch (e: any) {
    throw new HttpError(400, e.message);
  }
}

async function me(url: URL) {
  const a = url.searchParams.get("address") ?? "";
  if (!isAddress(a, { strict: false })) throw new HttpError(400, "address");
  const who = getAddress(a);
  const lower = who.toLowerCase();
  const [usdt, cngn, allowance] = await Promise.all([
    balance(TOKENS.USDT, who),
    balance(TOKENS.cNGN, who),
    chainClient.readContract({ address: TOKENS.USDT, abi: erc20Abi, functionName: "allowance", args: [who, LOAN_BOOK] }),
  ]);
  const borrowed = db.prepare("SELECT * FROM loans WHERE borrower = ? ORDER BY id DESC").all(lower) as LoanRow[];
  const received = db.prepare("SELECT * FROM loans WHERE recipient = ? AND paid_tx IS NOT NULL ORDER BY id DESC").all(lower) as LoanRow[];
  const open = borrowed.filter((l) => l.status === "requested" || l.status === "active").reduce((s, l) => s + BigInt(l.principal), 0n);
  const actions = borrowed.length
    ? (db.prepare(`SELECT * FROM actions WHERE loan_id IN (${borrowed.map(() => "?").join(",")}) ORDER BY id DESC`).all(...borrowed.map((l) => l.id)) as any[])
    : [];
  const rated = (facts.ratings ?? []).filter((r) => r.counts && r.client.toLowerCase() === lower).map((r) => r.loanId);
  const credit = creditView(db, who);
  return { address: who, usdt, cngn, allowance, open: credit.open, available: credit.frozen ? 0n : credit.available, credit, borrowed, received, actions, rated };
}

/**
 * The agent's answer to one request, for the live view in the app: the loan as
 * indexed from the chain, then each thing the agent wrote down about it.
 */
function agentView(url: URL) {
  const tx = (url.searchParams.get("tx") ?? "").toLowerCase();
  if (!/^0x[0-9a-f]{64}$/.test(tx)) throw new HttpError(400, "tx");
  const loan = db.prepare("SELECT * FROM loans WHERE lower(requested_tx) = ?").get(tx) as LoanRow | undefined;
  const actions = loan
    ? (db.prepare("SELECT id, at, kind, ok, tx, reason, detail FROM actions WHERE loan_id = ? ORDER BY id").all(loan.id) as any[]).map((a) => ({
        ...a,
        ok: !!a.ok,
        detail: a.detail ? JSON.parse(a.detail) : null,
      }))
    : [];
  return { loan: loan ?? null, actions, agent: { id: AGENT_ID, key: AGENT_KEY, lastTick: Number(getMeta(db, "agent_tick") ?? 0) } };
}

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function serveStatic(path: string, res: ServerResponse) {
  const file = normalize(join(PUBLIC_DIR, path === "/" ? "index.html" : path));
  if (!file.startsWith(PUBLIC_DIR)) return send(res, 404, "not found", "text/plain");
  try {
    const body = await readFile(file);
    res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream", "cache-control": "no-cache" });
    res.end(body);
  } catch {
    send(res, 404, "not found", "text/plain");
  }
}

async function handle(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? "/", PUBLIC_URL);
  if (url.pathname === "/x402" || url.pathname.startsWith("/x402/")) {
    const r = await handleAgents(db, req, res, url);
    if (r) {
      res.writeHead(r.status, { "content-type": "application/json", "cache-control": "no-store", ...(r.headers ?? {}) });
      return res.end(JSON.stringify(r.body, big));
    }
  }
  if (url.pathname === "/api/agents/limit" && req.method === "POST") {
    let raw = "";
    for await (const c of req) {
      raw += c;
      if (raw.length > 4_096) throw new HttpError(413, "body too large");
    }
    let body: any;
    try {
      body = JSON.parse(raw);
    } catch {
      throw new HttpError(400, "bad json");
    }
    return send(res, 200, await setLimit(db, body));
  }
  if (url.pathname === "/api/agents/stop" && req.method === "POST") {
    let raw = "";
    for await (const c of req) {
      raw += c;
      if (raw.length > 4_096) throw new HttpError(413, "body too large");
    }
    let body: any;
    try {
      body = JSON.parse(raw);
    } catch {
      throw new HttpError(400, "bad json");
    }
    return send(res, 200, await setStopAll(db, body));
  }
  if ((url.pathname === "/api/to-dollars" || url.pathname === "/api/to-dollars/done") && req.method === "POST") {
    let raw = "";
    for await (const c of req) {
      raw += c;
      if (raw.length > 4_096) throw new HttpError(413, "body too large");
    }
    let body: any;
    try {
      body = JSON.parse(raw);
    } catch {
      throw new HttpError(400, "bad json");
    }
    if (url.pathname === "/api/to-dollars/done") return send(res, 200, await toDollarsDone(db, body));
    const r = await toDollarsQuote(body);
    return send(res, r.status, r.body);
  }
  if (url.pathname === "/api/self/link" && req.method === "POST") {
    let raw = "";
    for await (const c of req) {
      raw += c;
      if (raw.length > 4_096) throw new HttpError(413, "body too large");
    }
    let body: any;
    try {
      body = JSON.parse(raw);
    } catch {
      throw new HttpError(400, "bad json");
    }
    return send(res, 200, await link(db, body));
  }
  if (req.method !== "GET" && req.method !== "HEAD") return send(res, 405, { error: "method" });
  switch (url.pathname) {
    case "/api/status":
      return send(res, 200, await status());
    case "/api/terms":
      return send(res, 200, await terms(url));
    case "/api/agents":
      return send(res, 200, await myAgents(db, url.searchParams.get("address") ?? ""));
    case "/api/self":
      return send(res, 200, selfStatus(db, url.searchParams.get("address") ?? ""));
    case "/api/me":
      return send(res, 200, await me(url));
    case "/api/agent":
      return send(res, 200, agentView(url));
    case "/api/health":
      return send(res, 200, { ok: true, agentTick: Number(getMeta(db, "agent_tick") ?? 0) });
    case "/agent":
    case "/proof":
      return send(res, 200, proofPage(db, facts), "text/html; charset=utf-8");
    default:
      if (/^\/api\/paid\/\d+$/.test(url.pathname)) return send(res, 200, paidView(db, Number(url.pathname.split("/").pop())));
      // A recipient's "You've been paid" link opens the app, which shows that payment first.
      if (/^\/paid\/\d+$/.test(url.pathname)) return serveStatic("/", res);
      return serveStatic(url.pathname, res);
  }
}

watchFacts(db);

createServer((req, res) => {
  handle(req, res).catch((e) => {
    if (e instanceof HttpError) return send(res, e.status, { error: e.message });
    if (typeof e?.status === "number") return send(res, e.status, { error: e.message });
    console.error(req.url, e);
    send(res, 500, { error: "server error" });
  });
}).listen(PORT, "127.0.0.1", () => console.log(`web on 127.0.0.1:${PORT} (${PUBLIC_URL})`));
