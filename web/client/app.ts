// The MiniPay app. Connects on load inside MiniPay (or with a button in any Celo
// wallet). Every transaction goes only to LoanBook or USDT, carries the app's
// attribution tag, and has its receipt checked before the next step.
import { encodeFunctionData, decodeFunctionResult, erc20Abi, concatHex, getAddress, isAddress, type Address, type Hex } from "viem";
import { toDataSuffix } from "@celo/attribution-tags";
import { loanBookAbi } from "../../shared/abi.ts";
import { naira, dollars, loanTerms } from "../../shared/terms.ts";
import { feedbackCall, REPUTATION } from "../../shared/reputation.ts";

type Status = {
  rpc: string;
  pool: Address; loanBook: Address; usdt: Address; cngn: Address; tag: string;
  rate?: { rate: string; venue: string; textile?: string; uniswap?: string };
  poolCngn: string; poolUsdt: string; paidToday: string; dailyCap: string;
  paid: { loans: number; medianSeconds: number | null };
  limits: { minLoan: string; maxLoan: string; person: string; maxTermDays: number; requestTtl: number };
};
type Loan = {
  id: number; borrower: string; recipient: string; principal: string; fee: string; security: string; status: string;
  repaid: string; requested_at: number; requested_tx: string; paid_at: number | null; paid_tx: string | null; due_at: number | null; ended_tx: string | null; reason: string | null;
};
type Check = { key: string; ok: boolean; text: string };
type AgentAction = { id: number; at: number; kind: string; ok: boolean; tx: string | null; reason: string | null; detail: { checks?: Check[]; decision?: string } | null };
type AgentView = { loan: Loan | null; actions: AgentAction[]; agent: { id: number; key: string; lastTick: number } };
type Credit = { verified: boolean; securityPercent: number; line: string; earned?: string; open: string; available: string; repaidOnTime: number; frozen: boolean };
type Me = { usdt: string; cngn: string; allowance: string; open: string; available: string; credit?: Credit; borrowed: Loan[]; received: Loan[]; rated: number[] };
type SelfStatus = { linked: boolean; agentId: number | null; credit: Credit; registration: { state: string; deepLink: string; scanUrl: string; expiresAt: string; error?: string } | null };
type Terms = { principal: string; fee: string; debt: string; security: string; floorRate: string; autoRepayMax: string; approve: string; rate: string; termDays: number; venue: string; securityPercent?: number };

const EXPLORER = "https://celo.blockscout.com";
const eth = (window as any).ethereum;
const CELO_CHAIN = {
  chainId: "0xa4ec",
  chainName: "Celo",
  nativeCurrency: { name: "CELO", symbol: "CELO", decimals: 18 },
  rpcUrls: ["https://forno.celo.org"],
  blockExplorerUrls: ["https://celo.blockscout.com"],
};
/** Phones without a wallet in the page: open this site inside the MetaMask app instead. */
const METAMASK_LINK = `https://metamask.app.link/dapp/${location.host}${location.pathname}`;
const isPhone = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);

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
  async celo(who: Address) {
    return BigInt(await rpc<string>("eth_getBalance", [who, "latest"]));
  },
  async gasPrice() {
    return BigInt(await rpc<string>("eth_gasPrice", []));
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

// ---------------------------------------------------------------- motion

const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
const tweens = new WeakMap<HTMLElement, number>();
/** Counts a number up (or down) to its new value, so a change is seen, not just shown. */
function countTo(el: HTMLElement, to: number, fmt: (n: number) => string, ms = 900) {
  const from = Number(el.dataset.value ?? 0);
  el.dataset.value = String(to);
  if (reduced || from === to) return void (el.textContent = fmt(to));
  cancelAnimationFrame(tweens.get(el) ?? 0);
  const t0 = performance.now();
  const step = (t: number) => {
    const k = Math.min(1, (t - t0) / ms);
    const e = 1 - Math.pow(1 - k, 4);
    el.textContent = fmt(from + (to - from) * e);
    if (k < 1) tweens.set(el, requestAnimationFrame(step));
  };
  tweens.set(el, requestAnimationFrame(step));
}
const fmtNaira = (n: number) => `₦${n.toLocaleString("en-NG", { maximumFractionDigits: n < 100 ? 2 : 0 })}`;
const fmtNaira2 = (n: number) => `₦${n.toLocaleString("en-NG", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const fmtDollars = (n: number) => `$${n.toFixed(2)}`;
const units = (v: string | bigint) => Number(v) / 1e6;

/** A ripple from where the finger landed, on every button. */
document.addEventListener("pointerdown", (e) => {
  const b = (e.target as HTMLElement).closest("button");
  if (!b || reduced || b.closest(".tabs")) return;
  const r = b.getBoundingClientRect();
  const d = Math.max(r.width, r.height);
  const dot = document.createElement("span");
  dot.className = "ripple";
  dot.style.cssText = `width:${d}px;height:${d}px;left:${e.clientX - r.left - d / 2}px;top:${e.clientY - r.top - d / 2}px`;
  b.appendChild(dot);
  setTimeout(() => dot.parentNode?.removeChild(dot), 650);
});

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
      await eth.request({ method: "wallet_switchEthereumChain", params: [{ chainId: CELO_CHAIN.chainId }] });
    } catch (e: any) {
      if (isRejection(e)) throw new Error("Celo is needed: approve the network switch in your wallet and try again.");
      // MetaMask and most wallets do not have Celo until it is added (error 4902).
      try {
        await eth.request({ method: "wallet_addEthereumChain", params: [CELO_CHAIN] });
        if (Number(await eth.request({ method: "eth_chainId" })) !== 42220)
          await eth.request({ method: "wallet_switchEthereumChain", params: [{ chainId: CELO_CHAIN.chainId }] });
      } catch (e2: any) {
        throw new Error(isRejection(e2) ? "Celo is needed: approve adding Celo in your wallet and try again." : "Add the Celo network to your wallet and try again.");
      }
    }
  }
  account = getAddress(accounts[0]);
  return account;
}

/** One tagged transaction to LoanBook or USDT; waits for the receipt. */
async function send(to: Address, data: Hex, step: string, status = "pay-status"): Promise<Hex> {
  if (![cfg.loanBook, cfg.usdt, REPUTATION].map((a) => a.toLowerCase()).includes(to.toLowerCase())) throw new Error("unexpected destination");
  const from = account ?? (await connect());
  const input = concatHex([data, toDataSuffix(cfg.tag) as Hex]);
  // An estimate that reverts stops here, before anything is signed. The margin covers
  // paying the network fee in a stablecoin, as MiniPay does; only gas used is charged.
  const est = await pub.estimateGas({ account: from, to, data: input });
  const gas = (est * 125n) / 100n + 80_000n;
  say(status, `${step}: confirm in your wallet…`);
  const hash: Hex = await eth.request({ method: "eth_sendTransaction", params: [{ from, to, data: input, gas: `0x${gas.toString(16)}` }] });
  say(status, `${step}: waiting for Celo…`);
  const receipt = await pub.waitForTransactionReceipt({ hash, timeout: 120_000 });
  if (receipt.status !== "success") throw new Error(`${step} failed on chain (${txLink(hash)})`);
  return hash;
}

// ---------------------------------------------------------------- screens

function renderMe() {
  if (!me || !cfg) return;
  countTo($("usdt"), units(me.usdt), fmtDollars, 1100);
  countTo($("cngn"), units(me.cngn), fmtNaira2);
  countTo($("available"), units(me.available), fmtNaira);
  $("rate").textContent = cfg.rate ? `${perDollar(cfg.rate.rate)} · ${cfg.rate.venue === "textile" ? "Textile FX" : "Uniswap"}` : "unavailable";
  $("cngn-note").textContent = BigInt(me.cngn) > 0n && eth?.isMiniPay ? "MiniPay lists dollars only, so your naira (cNGN) shows here." : "";
  const max = BigInt(me.available) < BigInt(cfg.limits.maxLoan) ? BigInt(me.available) : BigInt(cfg.limits.maxLoan);
  $("amount-note").textContent =
    max >= BigInt(cfg.limits.minLoan)
      ? `Between ${naira(BigInt(cfg.limits.minLoan))} and ${naira(max)}.`
      : `You have ${naira(BigInt(me.open))} in open loans. Repay one to borrow again.`;
  ($("amount") as HTMLInputElement).max = String(Number(max) / 1e6);

  $("loans").innerHTML = me.borrowed.length
    ? me.borrowed.map(loanLine).join("")
    : `<li class="muted">No loans yet.</li>`;
  $("loans").querySelectorAll<HTMLButtonElement>(".share-loan").forEach((b) =>
    b.addEventListener("click", () => shareLink(`${location.origin}/paid/${b.dataset.loan}`, naira(BigInt(b.dataset.amount!)), `share-status-${b.dataset.loan}`)),
  );
  $("loans").querySelectorAll<HTMLButtonElement>(".rate-agent .star").forEach((b) => {
    b.addEventListener("mouseenter", () => b.parentElement!.style.setProperty("--lit", b.dataset.stars!));
    b.addEventListener("click", () => rateAgent(b));
  });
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
    active: BigInt(l.repaid) > 0n ? `Paid. ${naira(BigInt(l.repaid))} repaid, ${naira(owed)} left by ${due}` : `Paid. ${naira(owed)} left to repay by ${due}`,
    closed: "Repaid from your dollars. Security returned; your savings stayed in dollars.",
    rejected: `Not paid${l.reason ? `: ${l.reason}` : ""}. Security returned.`,
    cancelled: "Cancelled. Security returned.",
    settled: "Closed from security.",
  };
  const links = [txLink(l.requested_tx, "asked"), l.paid_tx && txLink(l.paid_tx, "paid"), l.ended_tx && txLink(l.ended_tx, "ended")].filter(Boolean).join(" · ");
  const working = l.status === "requested" ? "" : `<details class="checks" data-tx="${l.requested_tx}"><summary>What the agent checked</summary><ol class="agent-lines"></ol></details>`;
  const label: Record<string, string> = { requested: "Waiting", active: "Paid", closed: "Repaid", rejected: "Not paid", cancelled: "Cancelled", settled: "Settled" };
  const rate =
    l.status === "closed" && !rated.has(l.id)
      ? `<div class="rate-agent" data-loan="${l.id}"><span class="muted">Rate the agent on ERC-8004:</span> ${[1, 2, 3, 4, 5].map((n) => `<button class="star" data-stars="${n}" aria-label="${n} star${n > 1 ? "s" : ""}">★</button>`).join("")}<span class="note" id="rate-status-${l.id}"></span></div>`
      : "";
  const share = l.paid_tx
    ? `<div class="share-row"><button class="secondary share-loan" data-loan="${l.id}" data-amount="${l.principal}">Send them the link</button> <span class="note">${esc(location.host)}/paid/${l.id}</span><span class="note" id="share-status-${l.id}"></span></div>`
    : "";
  return `<li class="loan"><div><span class="amt">${naira(BigInt(l.principal))}</span> <span class="muted">to ${short(l.recipient)}</span></div><div><span class="tag ${l.status}">${label[l.status] ?? l.status}</span> <span class="muted">${words[l.status] ?? l.status}</span></div><span class="note">Loan #${l.id} · ${links}</span>${share}${rate}${working}</li>`;
}

/** Loans this wallet has rated (from the chain, plus any rated in this visit). */
const rated = new Set<number>();

async function rateAgent(b: HTMLButtonElement) {
  const box = b.closest<HTMLElement>(".rate-agent")!;
  const id = Number(box.dataset.loan);
  const stars = Number(b.dataset.stars);
  box.querySelectorAll("button").forEach((x) => ((x as HTMLButtonElement).disabled = true));
  try {
    const hash = await send(REPUTATION, feedbackCall(BigInt(id), stars), "Rating", `rate-status-${id}`);
    rated.add(id);
    box.innerHTML = `<span class="muted">You rated the agent ${"★".repeat(stars)} on ERC-8004 · ${txLink(hash)}</span>`;
  } catch (e: any) {
    say(`rate-status-${id}`, isRejection(e) ? "Cancelled in the wallet." : String(e?.shortMessage ?? e?.message ?? e), isRejection(e) ? "warn" : "bad");
    box.querySelectorAll("button").forEach((x) => ((x as HTMLButtonElement).disabled = false));
  }
}

async function refresh() {
  if (!account) return;
  [cfg, me] = await Promise.all([api<Status>("/api/status"), api<Me>(`/api/me?address=${account}`)]);
  for (const id of me.rated ?? []) rated.add(id);
  renderMe();
  renderSelf();
  renderToDollars();
  renderPaidForMe();
}

// ---------------------------------------------------------------- Verify with Self

function renderSelf() {
  const c = me?.credit;
  if (!c) return;
  loadAgents().catch(() => {});
  $("self-card").classList.remove("hidden");
  const line = naira(BigInt(c.line));
  if (c.verified) {
    $("self-title").textContent = "Verified with Self";
    $("self-badge").textContent = "✓";
    $("self-text").textContent = c.frozen
      ? "A loan of yours is past its due date. New loans wait until it is repaid."
      : `Your security is ${c.securityPercent}% and your limit is ${line}, shared with your AI agents.${c.earned && BigInt(c.earned) > BigInt(c.line) ? ` Your record has earned ${naira(BigInt(c.earned))}; up to ${line} can be open at once, what the lender's agent may pay out in a day.` : ""} Each loan repaid on time lowers the security by 10 points and adds ₦5,000 to the limit.`;
    $("self-btn").classList.add("hidden");
    $("self-open").classList.add("hidden");
    $("self-qr").classList.add("hidden");
    say("self-status", "");
  } else {
    $("self-title").textContent = "Verify with Self";
    $("self-badge").textContent = "";
    $("self-text").textContent = `Prove you are a real adult once, with your passport or ID in the Self app: your security drops from 125% to 50% and your limit goes from ${line} to ₦5,000, shared with any AI agents you register. We never see or keep your document details.`;
    $("self-btn").classList.remove("hidden");
  }
}

type MyAgent = { agentId: number; address: string; usdt: string | null; open: string; loans: number; cap: number | null; blocked: boolean };
const CAPS = [null, 500, 1000, 2000, 3000, 5000, 10000];

let agentsAt = 0;
async function loadAgents(force = false) {
  if (!force && Date.now() - agentsAt < 30_000) return;
  agentsAt = Date.now();
  if (!account || !me?.credit?.verified) return $("agents-card").classList.add("hidden");
  const r = await fetch(`/api/agents?address=${account}`).then((x) => x.json()).catch(() => null);
  const list: MyAgent[] = r?.agents ?? [];
  if (!r?.linked || !list.length) return $("agents-card").classList.add("hidden");
  $("agents-card").classList.remove("hidden");
  $("agents-count").textContent = `${list.length} verified`;
  const stopped = !!r.stopped;
  $("agents-stopall").classList.toggle("on", stopped);
  $("agents-stop-text").textContent = stopped
    ? "All your agents are stopped: every one is refused, including any you register later. They can still repay."
    : "Stop every agent at once, including any you register later. They can still repay what they owe.";
  const stopBtn = $("agents-stop-btn") as HTMLButtonElement;
  stopBtn.textContent = stopped ? "Resume my agents" : "Stop all my agents";
  stopBtn.classList.toggle("resume", stopped);
  stopBtn.onclick = () => setStopAll(!stopped);
  const box = $("agents-list");
  box.replaceChildren(
    ...list.map((a) => {
      const row = document.createElement("div");
      row.className = `agent-row${a.blocked ? " blocked" : ""}`;
      const who = document.createElement("div");
      who.className = "who";
      const b = document.createElement("b");
      b.textContent = `Self agent #${a.agentId}`;
      const s = document.createElement("span");
      s.textContent = `${a.usdt != null ? `${dollars(BigInt(a.usdt))} USD₮ · ` : ""}${a.blocked ? "Blocked" : `${naira(BigInt(a.open))} open`} · ${a.loans} loan${a.loans === 1 ? "" : "s"} · ${a.address.slice(0, 6)}…${a.address.slice(-4)}`;
      who.append(b, s);
      const ctl = document.createElement("div");
      ctl.className = "ctl";
      const sel = document.createElement("select");
      sel.setAttribute("aria-label", `Limit for agent #${a.agentId}`);
      for (const c of CAPS) {
        const o = document.createElement("option");
        o.value = c == null ? "" : String(c);
        o.textContent = c == null ? "Shares my line" : `Up to ${naira(BigInt(c) * 1_000_000n)}`;
        if (c === a.cap) o.selected = true;
        sel.append(o);
      }
      sel.disabled = a.blocked;
      sel.onchange = () => setAgentLimit(a.agentId, sel.value ? Number(sel.value) : null, false);
      const btn = document.createElement("button");
      btn.className = "secondary";
      btn.textContent = a.blocked ? "Unblock" : "Block";
      btn.onclick = () => setAgentLimit(a.agentId, a.blocked ? a.cap : null, !a.blocked);
      ctl.append(sel, btn);
      const fund = document.createElement("div");
      fund.className = "ctl";
      const amt = document.createElement("input");
      amt.type = "number";
      amt.inputMode = "decimal";
      amt.min = "0.1";
      amt.step = "0.01";
      amt.placeholder = "$ amount";
      amt.setAttribute("aria-label", `Dollars to add to agent #${a.agentId}`);
      const add = document.createElement("button");
      add.className = "secondary";
      add.textContent = "Add dollars";
      add.onclick = () => fundAgent(a, amt.value, add);
      fund.append(amt, add);
      row.append(who, ctl, fund);
      return row;
    }),
  );
}

async function setAgentLimit(agentId: number, cap: number | null, blocked: boolean) {
  if (!account) return;
  try {
    const at = Math.floor(Date.now() / 1000);
    const message =
      `ADELANTO: limits for my AI agent Self #${agentId}.\n` +
      (blocked ? "Blocked: it may not borrow." : cap ? `It may have at most ₦${cap.toLocaleString("en-US")} open at once.` : "No limit of its own: it shares my credit line.") +
      `\nWallet: ${account}\nTime: ${at}`;
    say("agents-status", "Sign the message in your wallet. It costs nothing and sends nothing.");
    const hex = ("0x" + Array.from(new TextEncoder().encode(message), (x) => x.toString(16).padStart(2, "0")).join("")) as Hex;
    const signature: Hex = await eth.request({ method: "personal_sign", params: [hex, account] });
    const r = await fetch("/api/agents/limit", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ address: account, agentId, cap, blocked, at, signature }) });
    const out = await r.json();
    if (!r.ok) throw new Error(out.error ?? `HTTP ${r.status}`);
    say("agents-status", blocked ? `Agent #${agentId} is blocked. It is refused from its next request.` : `Saved. Agent #${agentId} ${cap ? `may have up to ${naira(BigInt(cap) * 1_000_000n)} open` : "shares your line"}.`, "ok");
  } catch (e: any) {
    say("agents-status", isRejection(e) ? "Cancelled. Nothing changed." : String(e?.message ?? e), isRejection(e) ? "warn" : "bad");
  }
  await loadAgents(true);
}

async function setStopAll(stopped: boolean) {
  if (!account) return;
  try {
    const at = Math.floor(Date.now() / 1000);
    const message =
      (stopped
        ? "ADELANTO: stop all my AI agents.\nNone of my Self agents, now or any I register later, may borrow until I resume them. Repaying stays open."
        : "ADELANTO: resume my AI agents.\nMy Self agents may borrow again, each within its own limit and my credit line.") + `\nWallet: ${account}\nTime: ${at}`;
    say("agents-status", "Sign the message in your wallet. It costs nothing and sends nothing.");
    const hex = ("0x" + Array.from(new TextEncoder().encode(message), (x) => x.toString(16).padStart(2, "0")).join("")) as Hex;
    const signature: Hex = await eth.request({ method: "personal_sign", params: [hex, account] });
    const r = await fetch("/api/agents/stop", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ address: account, stopped, at, signature }) });
    const out = await r.json();
    if (!r.ok) throw new Error(out.error ?? `HTTP ${r.status}`);
    say("agents-status", stopped ? "All your agents are stopped. Each is refused from its next request; repaying stays open." : "Your agents may borrow again, each within its own limit.", "ok");
  } catch (e: any) {
    say("agents-status", isRejection(e) ? "Cancelled. Nothing changed." : String(e?.message ?? e), isRejection(e) ? "warn" : "bad");
  }
  await loadAgents(true);
}

/** Send USD₮ from this wallet to one of the person's own agents, so it can pay its security over x402. */
async function fundAgent(a: MyAgent, value: string, btn: HTMLButtonElement) {
  const v = Number(value);
  if (!Number.isFinite(v) || v < 0.1 || v > 50) return say("agents-status", "Type how many dollars to add, between $0.10 and $50.", "warn");
  const amount = BigInt(Math.round(v * 1e6));
  if (me && BigInt(me.usdt) < amount) return say("agents-status", `You have ${dollars(BigInt(me.usdt))} of USD₮.`, "warn");
  btn.disabled = true;
  try {
    const hash = await send(cfg.usdt, encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [getAddress(a.address), amount] }), `Add ${dollars(amount)} to agent #${a.agentId}`, "agents-status");
    say("agents-status", `Done: ${dollars(amount)} of USD₮ is with agent #${a.agentId}. ${txLink(hash)}`, "ok");
    await refresh().catch(() => {});
  } catch (e: any) {
    say("agents-status", isRejection(e) ? "Cancelled. Nothing was sent." : String(e?.message ?? e), isRejection(e) ? "warn" : "bad");
  } finally {
    btn.disabled = false;
  }
  await loadAgents(true);
}

let selfPoll: number | undefined;
async function verifySelf() {
  if (!account) return;
  const btn = $<HTMLButtonElement>("self-btn");
  btn.disabled = true;
  try {
    const at = Math.floor(Date.now() / 1000);
    const message = `ADELANTO: link this wallet to my Self Agent ID, so my wallet and my AI agents share one credit record.\nWallet: ${account}\nTime: ${at}`;
    say("self-status", "Sign the message in your wallet. It costs nothing and sends nothing.");
    const hex = ("0x" + Array.from(new TextEncoder().encode(message), (b) => b.toString(16).padStart(2, "0")).join("")) as Hex;
    const signature: Hex = await eth.request({ method: "personal_sign", params: [hex, account] });
    const r = await fetch("/api/self/link", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ address: account, message, signature }) });
    const s = (await r.json()) as SelfStatus & { error?: string };
    if (!r.ok) throw new Error(s.error ?? `HTTP ${r.status}`);
    showSelf(s);
  } catch (e: any) {
    say("self-status", isRejection(e) ? "Cancelled. Nothing was linked." : String(e?.message ?? e), isRejection(e) ? "warn" : "bad");
  } finally {
    btn.disabled = false;
  }
}

function showSelf(s: SelfStatus) {
  if (s.linked) {
    clearInterval(selfPoll);
    say("self-status", "Linked. Your new terms apply from your next loan.", "ok");
    return refresh().catch(() => {});
  }
  const reg = s.registration;
  if (!reg) return;
  if (reg.state === "failed") {
    clearInterval(selfPoll);
    return say("self-status", `Self did not finish: ${reg.error ?? "try again"}`, "bad");
  }
  const open = $<HTMLAnchorElement>("self-open");
  open.href = reg.deepLink;
  open.classList.remove("hidden");
  $("self-btn").classList.add("hidden");
  if (!isPhone) {
    const qr = $<HTMLImageElement>("self-qr");
    qr.src = reg.scanUrl;
    qr.classList.remove("hidden");
  }
  say("self-status", isPhone ? "Open the Self app, scan your passport or ID, then come back here. This page updates by itself." : "Scan this with the Self app on your phone. This page updates by itself.");
  clearInterval(selfPoll);
  selfPoll = window.setInterval(async () => {
    const next = await api<SelfStatus>(`/api/self?address=${account}`).catch(() => null);
    if (next && (next.linked || next.registration?.state === "failed")) showSelf(next);
  }, 5_000);
}

function placeMarker() {
  const on = document.querySelector<HTMLButtonElement>('[data-tab][aria-selected="true"]');
  const m = $("tab-marker");
  if (!on || !m) return;
  m.style.width = `${on.offsetWidth}px`;
  m.style.transform = `translateX(${on.offsetLeft - 4}px)`;
}

function showTab(name: string) {
  document.querySelectorAll<HTMLButtonElement>("[data-tab]").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.tab === name)));
  document.querySelectorAll<HTMLElement>("[data-panel]").forEach((p) => {
    const on = p.dataset.panel === name;
    p.classList.toggle("hidden", !on);
    if (on) {
      p.classList.toggle("panel-in", false);
      void p.offsetWidth;
      p.classList.toggle("panel-in", true);
    }
  });
  placeMarker();
}
addEventListener("resize", placeMarker);

/** Live preview under the amount: what this loan holds and costs, before Review. */
function previewAmount() {
  const out = $("amount-preview");
  const amount = Number(($("amount") as HTMLInputElement).value);
  if (!cfg?.rate || !amount) return void (out.innerHTML = "");
  try {
    const bps = BigInt(Math.round((me?.credit?.securityPercent ?? 125) * 100));
    const t = loanTerms(BigInt(Math.round(amount * 100)) * 10_000n, BigInt(cfg.rate.rate), Number(($("days") as HTMLSelectElement).value), bps);
    out.innerHTML = `<span>Security <b>${dollars(t.security)}</b></span><span>Fee <b>${naira(t.fee)}</b></span><span>Repay <b>${naira(t.debt)}</b></span>`;
  } catch {
    // Out of range: the note above the field already gives this wallet's own range.
    out.innerHTML = "";
  }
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
  const terms = await api<Terms>(`/api/terms?amount=${amount}&days=${days}&address=${account}`).catch((e) => {
    alert(e.message);
    return null;
  });
  if (!terms || !me) return;
  if (BigInt(terms.principal) > BigInt(me.available)) return alert(`You can borrow up to ${naira(BigInt(me.available))} right now.`);
  if (BigInt(me.usdt) < BigInt(terms.security))
    return alert(`This loan needs ${dollars(BigInt(terms.security))} of USDT as security. You have ${dollars(BigInt(me.usdt))}.`);
  // Outside MiniPay the network fee is paid in CELO: check there is enough before anything is signed.
  if (!eth?.isMiniPay && account) {
    const [celo, price] = await Promise.all([pub.celo(account), pub.gasPrice()]).catch(() => [0n, 0n]);
    const need = price * 450_000n; // allow + ask for the loan, with room
    if (price > 0n && celo < need)
      return alert(`Your wallet pays Celo network fees in CELO. You need about ${(Number(need) / 1e18).toFixed(2)} CELO (under 1 US cent) and have ${(Number(celo) / 1e18).toFixed(3)}.`);
  }
  pending = { terms, recipient };
  const p = BigInt(terms.principal);
  $("review-lines").innerHTML = [
    `<b>${naira(p)}</b> goes to ${short(recipient)} now.`,
    `We hold <b>${dollars(BigInt(terms.security))}</b> of your USDT as security (${terms.securityPercent ?? 125}% of the loan${(terms.securityPercent ?? 125) < 125 ? ", set by your Self record" : ""}, plus a little for rate moves). It comes back when the loan closes.`,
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
  btn.classList.toggle("busy", true);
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
    btn.classList.toggle("busy", false);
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
        $("agent-progress").style.width = `${Math.min(100, r.done ? 100 : (r.lines.length / 14) * 100)}%`;
        if (r.done) {
          panel.classList.add("done");
          if (r.paid && v.loan) landed(v.loan, terms, Math.round((Date.now() - started) / 1000));
          pending = null;
          finished();
          refresh().catch(() => {});
          return;
        }
      }
      await new Promise((res) => setTimeout(res, 1_500));
    }
    $("agent-lines").insertAdjacentHTML("beforeend", `<li class="final bad"><span class="mark">!</span><span>Still waiting for the agent. Check My loans in a minute; once it is paid, "Send them the link" is there.</span></li>`);
    finished();
  } finally {
    window.clearInterval(clock);
  }
}

/** The payout reached the person: the big moment, with the numbers that matter. */
function landed(l: Loan, terms: Terms, secs: number) {
  $("agent").classList.add("paid");
  $("agent").querySelector(".agent-id b")!.textContent = "Done";
  $("landed-amount").dataset.value = "0";
  countTo($("landed-amount"), units(l.principal), fmtNaira, 1200);
  const took = l.paid_at ? l.paid_at - l.requested_at : secs;
  $("landed-to").innerHTML = `reached ${short(l.recipient)} in ${took} seconds`;
  const notSold = Number(terms.principal) / Number(terms.rate);
  $("landed-kept").textContent = `You kept ${fmtDollars(notSold)} in dollars instead of selling it`;
  const link = `${location.origin}/paid/${l.id}`;
  $("landed-share").classList.remove("hidden");
  ($("share-btn") as HTMLButtonElement).onclick = () => shareLink(link, naira(BigInt(l.principal)));
  setTimeout(() => $("landed").scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "center" }), 300);
}

/** The recipient's link: shared through the phone's share sheet (WhatsApp, SMS), or copied. */
async function shareLink(link: string, amount: string, statusId = "share-status") {
  const text = `I paid you ${amount} in naira through ADELANTO. Open this to see it and keep it or turn it into dollars in MiniPay:`;
  try {
    if (navigator.share) {
      await navigator.share({ title: "You've been paid", text, url: link });
      return say(statusId, "Sent.", "ok");
    }
    await navigator.clipboard.writeText(`${text} ${link}`);
    say(statusId, `Copied: ${esc(link)}`, "ok");
  } catch (e: any) {
    if (e?.name === "AbortError") return say(statusId, "");
    say(statusId, `Send them this link: ${esc(link)}`);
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
  $("agent").classList.toggle("done", false);
  $("agent").classList.toggle("paid", false);
  $("agent").querySelector(".agent-id b")!.textContent = "The agent is on it";
  $("agent-progress").style.width = "0";
  $("again-btn").classList.add("hidden");
  $("landed-share").classList.add("hidden");
  say("share-status", "");
  $("agent-lines").innerHTML = "";
  say("pay-status", "");
}

// ---------------------------------------------------------------- the recipient's side

type Paid = { loan: number; naira: string; recipient: string; from: string; paidTx: string; paidAt: number | null };
let paid: Paid | null = null;
const PAID_PATH = location.pathname.match(/^\/paid\/(\d+)$/);

/** A "You've been paid" link (/paid/ID) shows that payment first, before and after connecting. */
async function loadPaid() {
  if (!PAID_PATH) return;
  paid = await api<Paid>(`/api/paid/${PAID_PATH[1]}`).catch(() => null);
  if (!paid) return;
  $("paid-card").classList.remove("hidden");
  $("paid-amount").textContent = naira(BigInt(paid.naira));
  const when = paid.paidAt ? new Date(paid.paidAt * 1000).toLocaleString("en-NG", { dateStyle: "medium", timeStyle: "short" }) : "";
  $("paid-text").innerHTML = `Paid in naira (cNGN) to wallet <b>${short(paid.recipient)}</b>${when ? ` on ${esc(when)}` : ""} through ADELANTO, loan #${paid.loan}. ${txLink(paid.paidTx, "See it on Celo")}.`;
  renderPaidForMe();
}

function renderPaidForMe() {
  if (!paid || !account) return;
  const mine = account.toLowerCase() === paid.recipient.toLowerCase();
  $("paid-note").textContent = mine
    ? (eth?.isMiniPay
      ? "This is your wallet. Your naira shows below; MiniPay lists dollar coins only. Keep it as naira, or turn it into dollars and it shows in your MiniPay balance."
      : "This is your wallet. Your naira shows below. Keep it as naira, or turn it into dollars. Tap \u201cShow in my wallet\u201d below to see either coin in your wallet app.")
    : `This payment went to ${short(paid.recipient)}, not to the wallet connected here (${short(account)}).`;
}

function renderToDollars() {
  if (!me) return;
  // MiniPay lists its own coins; any other wallet may need USD₮ and cNGN added once.
  $("add-tokens").classList.toggle("hidden", !!eth?.isMiniPay);
  const has = BigInt(me.cngn) >= 100n * 1_000_000n;
  $("to-dollars").classList.toggle("hidden", !has);
  if (has) $("to-dollars-text").textContent = `Turn your ${naira(BigInt(me.cngn))} into dollars (USD₮). ${eth?.isMiniPay ? "They then show in your MiniPay balance." : "They land in this wallet."}`;
}

/** Asks the wallet (MetaMask and others) to list USD₮ or cNGN, so the person can see, send or withdraw it there.
 * Symbols and decimals are the tokens' own on-chain values (USD₮ 6, cNGN 6). */
const TOKENS = { usdt: { symbol: "USD₮", label: "USD₮" }, cngn: { symbol: "cNGN", label: "naira (cNGN)" } } as const;
async function addToken(kind: keyof typeof TOKENS) {
  if (!eth || !cfg) return;
  const t = TOKENS[kind];
  try {
    if (Number(await eth.request({ method: "eth_chainId" })) !== 42220)
      await eth.request({ method: "wallet_switchEthereumChain", params: [{ chainId: CELO_CHAIN.chainId }] });
    say("add-tokens-status", "Confirm in your wallet…");
    const added = await eth.request({
      method: "wallet_watchAsset",
      params: { type: "ERC20", options: { address: kind === "usdt" ? cfg.usdt : cfg.cngn, symbol: t.symbol, decimals: 6 } },
    });
    say("add-tokens-status", added === false ? "Not added. Nothing changed." : `Done: your wallet now lists ${t.label} on Celo. Send or withdraw it from there.`, added === false ? "warn" : "ok");
  } catch (e: any) {
    say("add-tokens-status", isRejection(e) ? "Not added. Nothing changed." : `Your wallet could not add it (${String(e?.message ?? e)}). Add it by hand: Celo network, token ${kind === "usdt" ? cfg.usdt : cfg.cngn}, ${t.symbol}, 6 decimals.`, isRejection(e) ? "warn" : "bad");
  }
}

/** The recipient's own Textile FX swap, cNGN to USD₮: their wallet signs and sends it, we never hold it. */
async function sendOwn(tx: { to: Address; data: Hex }, allowed: Address[], step: string): Promise<Hex> {
  if (!allowed.map((a) => a.toLowerCase()).includes(tx.to.toLowerCase())) throw new Error("unexpected destination");
  const from = account ?? (await connect());
  const est = await pub.estimateGas({ account: from, to: tx.to, data: tx.data });
  const gas = (est * 125n) / 100n + 80_000n;
  say("to-dollars-status", `${step}: confirm in your wallet…`);
  const hash: Hex = await eth.request({ method: "eth_sendTransaction", params: [{ from, to: tx.to, data: tx.data, gas: `0x${gas.toString(16)}` }] });
  say("to-dollars-status", `${step}: waiting for Celo…`);
  const receipt = await pub.waitForTransactionReceipt({ hash, timeout: 120_000 });
  if (receipt.status !== "success") throw new Error(`${step} failed on chain (${txLink(hash)})`);
  return hash;
}

async function takerProof() {
  const nonce = ("0x" + Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, "0")).join("")) as Hex;
  const issuedAt = Date.now();
  const typed = {
    types: {
      EIP712Domain: [{ name: "name", type: "string" }, { name: "version", type: "string" }, { name: "chainId", type: "uint256" }],
      TakerControl: [{ name: "taker", type: "address" }, { name: "chainId", type: "uint256" }, { name: "nonce", type: "bytes32" }, { name: "issuedAt", type: "uint256" }],
    },
    domain: { name: "Textile Taker Control", version: "1", chainId: 42220 },
    primaryType: "TakerControl",
    message: { taker: account, chainId: 42220, nonce, issuedAt },
  };
  say("to-dollars-status", "Textile FX asks you to confirm this wallet is yours: sign in your wallet. It costs nothing.");
  const signature: Hex = await eth.request({ method: "eth_signTypedData_v4", params: [account, JSON.stringify(typed)] });
  return { nonce, issuedAt, signature };
}

async function toDollars() {
  if (!account) return;
  const btn = $("to-dollars-btn") as HTMLButtonElement;
  btn.disabled = true;
  try {
    say("to-dollars-status", "Asking for a price…");
    const ask = (proof?: unknown) =>
      fetch("/api/to-dollars", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ taker: account, takerProof: proof }) });
    let r = await ask();
    let q = await r.json();
    if (r.status === 401 && q.needProof) {
      r = await ask(await takerProof());
      q = await r.json();
    }
    if (!r.ok) throw new Error(q.reason ?? q.error ?? `HTTP ${r.status}`);
    const venue = q.venue === "uniswap" ? "Uniswap" : "Textile FX";
    say("to-dollars-status", `${venue}: ${naira(BigInt(q.sellAmount))} for ${dollars(BigInt(q.buyAmount))} USD₮.`);
    if (q.approval) await sendOwn(q.approval, [q.approval.to], "Allow the swap");
    const hash = await sendOwn(q.swap, [q.swap.to], `Swap on ${venue}`);
    await fetch("/api/to-dollars/done", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ taker: account, tx: hash }) }).catch(() => {});
    say("to-dollars-status", `Done: ${dollars(BigInt(q.buyAmount))} USD₮ is in your wallet${eth?.isMiniPay ? " and shows in MiniPay" : ". Tap \u201cShow USD₮ in my wallet\u201d if your wallet app does not list it yet"}. ${txLink(hash)}`, "ok");
  } catch (e: any) {
    say("to-dollars-status", isRejection(e) ? "Cancelled. Nothing changed." : String(e?.message ?? e), isRejection(e) ? "warn" : "bad");
  } finally {
    btn.disabled = false;
    await refresh().catch(() => {});
  }
}

// ---------------------------------------------------------------- start

async function start() {
  if (!eth) {
    if (isPhone) {
      location.href = METAMASK_LINK;
      return;
    }
    return say("connect-status", "No wallet in this browser. Install MetaMask (or open this page in MiniPay), then tap Connect wallet again.", "bad");
  }
  try {
    await connect();
    $("who-text").textContent = short(account!);
    $("connect").classList.add("hidden");
    $("connect-proof").classList.add("hidden");
    $("app").classList.remove("hidden");
    await refresh();
    requestAnimationFrame(placeMarker);
  } catch (e: any) {
    say("connect-status", String(e?.message ?? e), "bad");
  }
}

// ---------------------------------------------------------------- landing: live calculator

let calcTimer: number | undefined;
function calc() {
  if (!cfg?.rate) return;
  const amount = Number(($("calc-amount") as HTMLInputElement).value);
  try {
    const t = loanTerms(BigInt(Math.round(amount * 100)) * 10_000n, BigInt(cfg.rate.rate), 30);
    countTo($("calc-security"), units(t.security), (n) => n.toFixed(2), 600);
    countTo($("calc-fee"), units(t.fee), fmtNaira2, 600);
    countTo($("calc-debt"), units(t.debt), fmtNaira2, 600);
  } catch {
    $("calc-security").textContent = "₦500–3,000";
  }
}
async function landing() {
  try {
    cfg = await api<Status>("/api/status");
  } catch {
    return;
  }
  if (cfg.rate) countTo($("calc-rate"), units(cfg.rate.rate), (n) => `₦${n.toLocaleString("en-NG", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} per $1`, 1200);
  const poolNaira = units(cfg.poolCngn) + (cfg.rate ? (units(cfg.poolUsdt) * Number(cfg.rate.rate)) / 1e6 : 0);
  countTo($("fact-pool"), poolNaira, fmtNaira, 1400);
  if (cfg.paid?.medianSeconds) {
    $("fact-speed").textContent = `${cfg.paid.medianSeconds} s`;
    $("fact-speed-note").textContent = `from asking to paid, over ${cfg.paid.loans} loan${cfg.paid.loans === 1 ? "" : "s"}`;
  }
  calc();
}
$("calc-amount").addEventListener("input", () => {
  clearTimeout(calcTimer);
  calcTimer = window.setTimeout(calc, 120);
});
$("amount").addEventListener("input", previewAmount);
$("days").addEventListener("change", previewAmount);
if (!eth?.isMiniPay) landing();
if (!eth && isPhone) $("connect-btn").textContent = "Open in MetaMask";
// Rates move: refresh the numbers every 30 s while the page is open.
setInterval(() => (account ? refresh().catch(() => {}) : landing()), 30_000);

$("connect-btn").addEventListener("click", start);
$("to-dollars-btn").addEventListener("click", toDollars);
$("add-usdt-btn").addEventListener("click", () => addToken("usdt"));
$("add-cngn-btn").addEventListener("click", () => addToken("cngn"));
loadPaid();
$("self-btn").addEventListener("click", verifySelf);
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
