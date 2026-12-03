// The MiniPay app. Connects on load inside MiniPay (or with a button in any Celo
// wallet). Every transaction goes only to LoanBook or USDT, carries the app's
// attribution tag, and has its receipt checked before the next step.
import { encodeFunctionData, decodeFunctionResult, erc20Abi, concatHex, getAddress, isAddress, type Address, type Hex } from "viem";
import { toDataSuffix } from "@celo/attribution-tags";
import { loanBookAbi } from "../../shared/abi.ts";
import { naira, dollars } from "../../shared/terms.ts";

type Status = {
  rpc: string;
  pool: Address; loanBook: Address; usdt: Address; cngn: Address; tag: string;
  rate?: { rate: string; venue: string; textile?: string; uniswap?: string };
  poolCngn: string; paidToday: string; dailyCap: string;
  limits: { minLoan: string; maxLoan: string; person: string; maxTermDays: number; requestTtl: number };
};
type Loan = {
  id: number; borrower: string; recipient: string; principal: string; fee: string; security: string; status: string;
  repaid: string; requested_at: number; requested_tx: string; paid_at: number | null; paid_tx: string | null; due_at: number | null; ended_tx: string | null; reason: string | null;
};
type Check = { key: string; ok: boolean; text: string };
type AgentAction = { id: number; at: number; kind: string; ok: boolean; tx: string | null; reason: string | null; detail: { checks?: Check[]; decision?: string } | null };
type AgentView = { loan: Loan | null; actions: AgentAction[]; agent: { id: number; key: string; lastTick: number } };
type Me = { usdt: string; cngn: string; allowance: string; open: string; available: string; borrowed: Loan[]; received: Loan[] };
type Terms = { principal: string; fee: string; debt: string; security: string; floorRate: string; autoRepayMax: string; approve: string; rate: string; termDays: number; venue: string };

const EXPLORER = "https://celo.blockscout.com";
const eth = (window as any).ethereum;

// Four JSON-RPC calls are all the page needs; a full client would triple the download.
let rpcId = 0;
async function rpc<T>(method: string, params: unknown[]): Promise<T> {
  const r = await fetch(cfg?.rpc ?? "https://forno.celo.org", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params }),
  });
  const j = await r.json();
  if (j.error) throw new Error(j.error.message ?? "RPC error");
  return j.result as T;
}
const pub = {
  async estimateGas(a: { account: Address; to: Address; data: Hex }) {
    return BigInt(await rpc<string>("eth_estimateGas", [{ from: a.account, to: a.to, data: a.data }]));
  },
  async allowance(token: Address, owner: Address, spender: Address) {
    const data = encodeFunctionData({ abi: erc20Abi, functionName: "allowance", args: [owner, spender] });
    const out = await rpc<Hex>("eth_call", [{ to: token, data }, "latest"]);
    return decodeFunctionResult({ abi: erc20Abi, functionName: "allowance", data: out });
  },
  async waitForTransactionReceipt({ hash, timeout }: { hash: Hex; timeout: number }) {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      const r = await rpc<{ status: Hex } | null>("eth_getTransactionReceipt", [hash]).catch(() => null);
      if (r) return { status: r.status === "0x1" ? "success" : "reverted" };
      await new Promise((res) => setTimeout(res, 1_500));
    }
    throw new Error(`No receipt yet for ${hash}. Check it on the explorer.`);
  },
};
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

let cfg: Status;
let account: Address | null = null;
let me: Me | null = null;
let pending: { terms: Terms; recipient: Address } | null = null;

const api = async <T>(path: string): Promise<T> => {
  const r = await fetch(path, { cache: "no-store" });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
  return j as T;
};
const short = (a: string) => {
  const c = isAddress(a, { strict: false }) ? getAddress(a) : a;
  return `${c.slice(0, 6)}…${c.slice(-4)}`;
};
const txLink = (h: string, text = "transaction") => `<a href="${EXPLORER}/tx/${h}" target="_blank" rel="noopener">${text}</a>`;
const perDollar = (r: string) => `₦${(Number(r) / 1e6).toLocaleString("en-NG", { maximumFractionDigits: 2 })} per $1`;
const say = (id: string, text: string, kind: "" | "ok" | "warn" | "bad" = "") => {
  const el = $(id);
  el.className = `status ${kind}`;
  el.innerHTML = text;
};
const isRejection = (e: any) => e?.code === 4001 || /reject|denied|cancel/i.test(String(e?.message ?? ""));

// ---------------------------------------------------------------- wallet

async function connect(): Promise<Address> {
  if (!eth) throw new Error("Open this page in MiniPay or a browser with a Celo wallet.");
  const accounts: string[] = await eth.request({ method: "eth_requestAccounts" });
  if (!accounts?.[0]) throw new Error("No account from the wallet.");
  const chainId = Number(await eth.request({ method: "eth_chainId" }));
  if (chainId !== 42220) {
    try {
      await eth.request({ method: "wallet_switchEthereumChain", params: [{ chainId: "0xa4ec" }] });
    } catch {
      throw new Error("Switch your wallet to Celo and try again.");
    }
  }
  account = getAddress(accounts[0]);
  return account;
}

/** One tagged transaction to LoanBook or USDT; waits for the receipt. */
async function send(to: Address, data: Hex, step: string): Promise<Hex> {
  if (![cfg.loanBook, cfg.usdt].map((a) => a.toLowerCase()).includes(to.toLowerCase())) throw new Error("unexpected destination");
  const from = account ?? (await connect());
  const input = concatHex([data, toDataSuffix(cfg.tag) as Hex]);
  // An estimate that reverts stops here, before anything is signed. The margin covers
  // paying the network fee in a stablecoin, as MiniPay does; only gas used is charged.
  const est = await pub.estimateGas({ account: from, to, data: input });
  const gas = (est * 125n) / 100n + 80_000n;
  say("pay-status", `${step}: confirm in your wallet…`);
  const hash: Hex = await eth.request({ method: "eth_sendTransaction", params: [{ from, to, data: input, gas: `0x${gas.toString(16)}` }] });
  say("pay-status", `${step}: waiting for Celo…`);
  const receipt = await pub.waitForTransactionReceipt({ hash, timeout: 120_000 });
  if (receipt.status !== "success") throw new Error(`${step} failed on chain (${txLink(hash)})`);
  return hash;
}

// ---------------------------------------------------------------- screens

function renderMe() {
  if (!me || !cfg) return;
  $("usdt").textContent = dollars(BigInt(me.usdt));
  $("cngn").textContent = naira(BigInt(me.cngn));
  $("available").textContent = naira(BigInt(me.available));
  $("rate").textContent = cfg.rate ? `${perDollar(cfg.rate.rate)} · ${cfg.rate.venue === "textile" ? "Textile FX" : "Uniswap"}` : "unavailable";
  $("cngn-note").textContent = BigInt(me.cngn) > 0n ? "MiniPay lists dollars only, so your naira (cNGN) shows here." : "";
  const max = BigInt(me.available) < BigInt(cfg.limits.maxLoan) ? BigInt(me.available) : BigInt(cfg.limits.maxLoan);
  $("amount-note").textContent =
    max >= BigInt(cfg.limits.minLoan)
      ? `Between ${naira(BigInt(cfg.limits.minLoan))} and ${naira(max)}.`
      : `You have ${naira(BigInt(me.open))} in open loans. Repay one to borrow again.`;
  ($("amount") as HTMLInputElement).max = String(Number(max) / 1e6);

  $("loans").innerHTML = me.borrowed.length
    ? me.borrowed.map(loanLine).join("")
    : `<li class="muted">No loans yet.</li>`;
  $("loans").querySelectorAll<HTMLDetailsElement>("details.checks").forEach((d) =>
    d.addEventListener("toggle", async () => {
      if (!d.open || d.dataset.loaded) return;
      d.dataset.loaded = "1";
      const v = await api<AgentView>(`/api/agent?tx=${d.dataset.tx}`).catch(() => null);
      const checks = v?.actions.find((a) => a.kind === "checked")?.detail?.checks ?? [];
      d.querySelector("ol")!.innerHTML = checks.length
        ? checks.map((c) => `<li class="${c.ok ? "ok" : "bad"}"><span class="mark">${c.ok ? "✓" : "✗"}</span><span>${esc(c.text)}</span></li>`).join("")
        : `<li><span></span><span class="muted">No working recorded for this loan.</span></li>`;
    }),
  );
  $("received").innerHTML = me.received.length
    ? me.received
        .map((l) => `<li><b>${naira(BigInt(l.principal))}</b> from ${short(l.borrower)} · ${l.paid_tx ? txLink(l.paid_tx) : ""}</li>`)
        .join("")
    : `<li class="muted">Nothing received through ADELANTO yet.</li>`;
}

function loanLine(l: Loan): string {
  const owed = BigInt(l.principal) + BigInt(l.fee) - BigInt(l.repaid);
  const due = l.due_at ? new Date(l.due_at * 1000).toLocaleDateString("en-NG", { day: "numeric", month: "short" }) : "";
  const words: Record<string, string> = {
    requested: "Waiting for the agent",
    active: `Paid. ${naira(owed)} left to repay by ${due}`,
    closed: "Repaid. Security returned.",
    rejected: `Not paid${l.reason ? `: ${l.reason}` : ""}. Security returned.`,
    cancelled: "Cancelled. Security returned.",
    settled: "Closed from security.",
  };
  const links = [txLink(l.requested_tx, "asked"), l.paid_tx && txLink(l.paid_tx, "paid"), l.ended_tx && txLink(l.ended_tx, "ended")].filter(Boolean).join(" · ");
  const working = l.status === "requested" ? "" : `<details class="checks" data-tx="${l.requested_tx}"><summary>What the agent checked</summary><ol class="agent-lines"></ol></details>`;
  return `<li><b>${naira(BigInt(l.principal))}</b> to ${short(l.recipient)}<br><span class="muted">${words[l.status] ?? l.status}</span><br><span class="note">Loan #${l.id} · ${links}</span>${working}</li>`;
}

async function refresh() {
  if (!account) return;
  [cfg, me] = await Promise.all([api<Status>("/api/status"), api<Me>(`/api/me?address=${account}`)]);
  renderMe();
}

function showTab(name: string) {
  document.querySelectorAll<HTMLButtonElement>("[data-tab]").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.tab === name)));
  document.querySelectorAll<HTMLElement>("[data-panel]").forEach((p) => p.classList.toggle("hidden", p.dataset.panel !== name));
}

// ---------------------------------------------------------------- pay someone

async function review(ev: Event) {
  ev.preventDefault();
  say("pay-status", "");
  const recipientRaw = ($("recipient") as HTMLInputElement).value.trim();
  const amount = Number(($("amount") as HTMLInputElement).value);
  const days = Number(($("days") as HTMLSelectElement).value);
  if (!isAddress(recipientRaw, { strict: false })) return alert("That address does not look right. It starts with 0x and has 42 characters.");
  const recipient = getAddress(recipientRaw);
  if (recipient === account) return alert("Pay someone else: the loan goes to the person you owe.");
  const terms = await api<Terms>(`/api/terms?amount=${amount}&days=${days}`).catch((e) => {
    alert(e.message);
    return null;
  });
  if (!terms || !me) return;
  if (BigInt(terms.principal) > BigInt(me.available)) return alert(`You can borrow up to ${naira(BigInt(me.available))} right now.`);
  if (BigInt(me.usdt) < BigInt(terms.security))
    return alert(`This loan needs ${dollars(BigInt(terms.security))} of USDT as security. You have ${dollars(BigInt(me.usdt))}.`);
  pending = { terms, recipient };
  const p = BigInt(terms.principal);
  $("review-lines").innerHTML = [
    `<b>${naira(p)}</b> goes to ${short(recipient)} now.`,
    `We hold <b>${dollars(BigInt(terms.security))}</b> of your USDT as security (125% of the loan, plus a little for rate moves). It comes back when the loan closes.`,
    `Fee: ${naira(BigInt(terms.fee))} (1.5%). You owe ${naira(BigInt(terms.debt))}, due within ${terms.termDays} days of payment.`,
    `Auto-repay: when new dollars arrive in this wallet, the agent can take up to <b>${dollars(BigInt(terms.autoRepayMax))}</b> to close this loan, never more, and never at a rate worse than ${perDollar(terms.floorRate)}. You can repay yourself any time.`,
    `Rate now: ${perDollar(terms.rate)} (${terms.venue === "textile" ? "Textile FX" : "Uniswap"}).`,
    `Two steps in your wallet: allow the USDT, then ask for the loan.`,
  ]
    .map((t) => `<li>${t}</li>`)
    .join("");
  $("pay-form").classList.add("hidden");
  $("review").classList.remove("hidden");
}

async function confirmPay() {
  if (!pending || !account) return;
  const { terms, recipient } = pending;
  const btn = $<HTMLButtonElement>("confirm-btn");
  btn.disabled = true;
  try {
    const allowance = await pub.allowance(cfg.usdt, account, cfg.loanBook);
    if (allowance < BigInt(terms.approve)) {
      await send(cfg.usdt, encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [cfg.loanBook, BigInt(terms.approve)] }), "Step 1 of 2, allow USDT");
    }
    const hash = await send(
      cfg.loanBook,
      encodeFunctionData({
        abi: loanBookAbi,
        functionName: "openLoan",
        args: [recipient, BigInt(terms.principal), BigInt(terms.security), BigInt(terms.floorRate), terms.termDays * 86_400],
      }),
      "Step 2 of 2, ask for the loan",
    );
    await waitForAnswer(hash);
  } catch (e: any) {
    say("pay-status", isRejection(e) ? "Cancelled in the wallet. Nothing was sent." : String(e?.shortMessage ?? e?.message ?? e), isRejection(e) ? "warn" : "bad");
  } finally {
    btn.disabled = false;
  }
}

// ---------------------------------------------------------------- the agent at work

type Line = { key: string; cls: string; mark: string; html: string };
const esc = (t: string) => t.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** Lines for one request, from what is on chain and what the agent wrote down. */
function agentLines(v: AgentView, terms: Terms, recipient: Address, requestTx: string): { lines: Line[]; done: boolean; paid: boolean } {
  const lines: Line[] = [
    { key: "asked", cls: "ok", mark: "✓", html: `You asked for ${naira(BigInt(terms.principal))} to ${short(recipient)} · ${txLink(requestTx)}` },
  ];
  const l = v.loan;
  if (!l) {
    lines.push({ key: "seen", cls: "work", mark: "", html: "Waiting for the agent to see your request on Celo…" });
    return { lines, done: false, paid: false };
  }
  lines.push({ key: "seen", cls: "ok", mark: "✓", html: `The agent picked up loan #${l.id}` });
  const checked = v.actions.find((a) => a.kind === "checked");
  const result = [...v.actions].reverse().find((a) => a.kind === "disburse" || a.kind === "reject");
  if (!checked && l.status === "requested") {
    lines.push({ key: "checking", cls: "work", mark: "", html: "Checking the rate, your security, your limit and the pool…" });
    return { lines, done: false, paid: false };
  }
  for (const c of checked?.detail?.checks ?? []) {
    lines.push({ key: `c-${c.key}`, cls: c.ok ? "ok" : "bad", mark: c.ok ? "✓" : "✗", html: esc(c.text) });
  }
  const paying = checked?.detail?.decision === "disburse" || !!l.paid_tx;
  const convert = v.actions.find((a) => a.kind === "convert");
  if (paying && convert) {
    const c = convert.detail as any;
    lines.push(
      convert.ok
        ? { key: "convert", cls: "ok", mark: "✓", html: `Bought ${naira(BigInt(c.bought))} for ${dollars(BigInt(c.sold))} on Textile FX for this loan · ${txLink(convert.tx!)}` }
        : { key: "convert", cls: "ok", mark: "✓", html: `Textile FX could not fill this size (${esc(convert.reason ?? "")}). ${c?.fallback === "naira on hand" ? "Paying from naira already in the pool." : "No naira on hand to pay from."}` },
    );
  } else if (paying && !l.paid_tx) {
    lines.push({ key: "convert", cls: "work", mark: "", html: `Buying ${naira(BigInt(l.principal))} on Textile FX for this loan…` });
    return { lines, done: false, paid: false };
  }
  if (l.paid_tx) {
    lines.push({ key: "act", cls: "ok", mark: "✓", html: `Paid ${short(l.recipient)} from the lending pool through the agent's Altana key · ${txLink(l.paid_tx)}` });
  } else if (l.status === "rejected" || l.status === "cancelled") {
    lines.push({ key: "act", cls: "ok", mark: "✓", html: `Sent your security back${l.ended_tx ? ` · ${txLink(l.ended_tx)}` : ""}` });
  } else if (result && !result.ok) {
    lines.push({ key: "act", cls: "work", mark: "", html: "The first try did not go through. The agent is trying again…" });
  } else {
    lines.push({
      key: "act",
      cls: "work",
      mark: "",
      html: paying
        ? `Paying ${naira(BigInt(l.principal))} to ${short(l.recipient)} through the agent's Altana key (it can call LoanBook, Textile FX and Uniswap, nothing else)…`
        : `Refusing: ${esc(checked?.reason ?? "")}. Sending your security back…`,
    });
  }
  const done = l.status !== "requested";
  if (done) {
    const secs = l.paid_at ? Math.max(1, l.paid_at - l.requested_at) : 0;
    lines.push(
      l.paid_tx
        ? { key: "final", cls: "final ok", mark: "✓", html: `Paid ✓ ${naira(BigInt(l.principal))} reached ${short(l.recipient)}${secs ? ` ${secs} s after you asked` : ""}.` }
        : { key: "final", cls: "final bad", mark: "!", html: `Not paid: ${esc(l.reason ?? l.status)}. Your security is back in your wallet.` },
    );
  }
  return { lines, done, paid: !!l.paid_tx };
}

/** Shows lines one after another, so each step can be read as it lands. */
function lineRenderer(el: HTMLElement) {
  let shown: Line[] = [];
  let queue: Line[] = [];
  let timer: number | undefined;
  const draw = () => {
    el.innerHTML = shown.map((x) => `<li class="${x.cls}" data-key="${x.key}"><span class="mark">${x.mark}</span><span>${x.html}</span></li>`).join("");
  };
  const step = () => {
    const next = queue.shift();
    if (next) {
      shown.push(next);
      draw();
    }
    timer = queue.length ? window.setTimeout(step, 380) : undefined;
  };
  return (lines: Line[]) => {
    // Lines already on screen update in place; new ones join the queue.
    const known = new Set(shown.map((x) => x.key));
    shown = shown.map((x) => lines.find((y) => y.key === x.key) ?? x).filter((x) => lines.some((y) => y.key === x.key));
    queue = lines.filter((x) => !known.has(x.key));
    draw();
    if (queue.length && timer === undefined) timer = window.setTimeout(step, 120);
  };
}

async function waitForAnswer(requestTx: string) {
  if (!pending) return;
  const { terms, recipient } = pending;
  const panel = $("agent");
  // The request is on chain: the review has done its job, and the agent's work is now the screen.
  $("review").classList.add("hidden");
  panel.classList.remove("hidden");
  say("pay-status", "");
  const render = lineRenderer($("agent-lines"));
  const started = Date.now();
  const clock = window.setInterval(() => ($("agent-clock").textContent = `${Math.round((Date.now() - started) / 1000)} s`), 500);
  panel.scrollIntoView({ behavior: "smooth", block: "start" });
  try {
    for (let i = 0; i < 240; i++) {
      const v = await api<AgentView>(`/api/agent?tx=${requestTx}`).catch(() => null);
      if (v) {
        const r = agentLines(v, terms, recipient, requestTx);
        render(r.lines);
        if (r.done) {
          pending = null;
          finished();
          refresh().catch(() => {});
          return;
        }
      }
      await new Promise((res) => setTimeout(res, 1_500));
    }
    $("agent-lines").insertAdjacentHTML("beforeend", `<li class="final bad"><span class="mark">!</span><span>Still waiting for the agent. Check My loans in a minute.</span></li>`);
    finished();
  } finally {
    window.clearInterval(clock);
  }
}

/** After an answer: the review gives way to one button that starts a new payment. */
function finished() {
  $("again-btn").classList.remove("hidden");
}

function resetPay() {
  $("review").classList.add("hidden");
  $("pay-form").classList.remove("hidden");
  $("confirm-btn").classList.remove("hidden");
  $("back-btn").textContent = "Change";
  if (!pending) ($("pay-form") as HTMLFormElement).reset();
  $("agent").classList.add("hidden");
  $("again-btn").classList.add("hidden");
  $("agent-lines").innerHTML = "";
  say("pay-status", "");
}

// ---------------------------------------------------------------- start

async function start() {
  try {
    await connect();
    $("who").textContent = short(account!);
    $("connect").classList.add("hidden");
    $("connect-proof").classList.add("hidden");
    $("app").classList.remove("hidden");
    await refresh();
  } catch (e: any) {
    say("connect-status", String(e?.message ?? e), "bad");
  }
}

$("connect-btn").addEventListener("click", start);
$("pay-form").addEventListener("submit", review);
$("confirm-btn").addEventListener("click", confirmPay);
$("back-btn").addEventListener("click", resetPay);
$("again-btn").addEventListener("click", () => {
  pending = null;
  resetPay();
});
document.querySelectorAll<HTMLButtonElement>("[data-tab]").forEach((b) => b.addEventListener("click", () => showTab(b.dataset.tab!)));

// MiniPay connects on load, without a button.
if (eth?.isMiniPay) {
  $("connect-btn").classList.add("hidden");
  start();
}
