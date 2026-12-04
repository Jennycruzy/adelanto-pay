// "Verify with Self" for people in the app (MiniPay or any wallet).
//
// A wallet joins a person's record only after the wallet itself signs a short
// message here: Self's linked registration names a human wallet without that
// wallet signing anything, so ownership of a Self agent alone is not enough.
//
//   GET  /api/self?address=W              the wallet's Self status and its credit line
//   POST /api/self/link {address, message, signature}
//        The wallet signed the link message. If it already owns a verified Self agent,
//        it joins that person's record now; if not, a Self registration starts and the
//        answer carries the Self app link (we never take the agent key it creates).
import { getAgentsForHuman, requestRegistration, type RegistrationSession } from "@selfxyz/agent-sdk";
import { createPublicClient, getAddress, http, isAddress, parseAbi, verifyMessage, type Address, type Hex } from "viem";
import { celo } from "viem/chains";
import { creditForLoan, personRefOf, rememberPerson } from "../agent/src/credit.ts";
import { logAction, type Db } from "../agent/src/db.ts";
import { PUBLIC_RPC } from "../shared/config.ts";
import { ofacClear, SELF_REGISTRY } from "./self.ts";

const client = createPublicClient({ chain: celo, transport: http(PUBLIC_RPC) });
const registryAbi = parseAbi([
  "function getHumanNullifier(uint256 agentId) view returns (uint256)",
  "function getAgentCredentials(uint256 agentId) view returns ((string issuingState, string[] name, string idNumber, string nationality, string dateOfBirth, string gender, string expiryDate, uint256 olderThan, bool[3] ofac))",
]);

export const LINK_WINDOW = 600; // seconds a signed link message stays valid
const MAX_SESSIONS = 25;

export const linkMessage = (wallet: Address, at: number) =>
  `ADELANTO: link this wallet to my Self Agent ID, so my wallet and my AI agents share one credit record.\nWallet: ${wallet}\nTime: ${at}`;

type Pending = { session: RegistrationSession; startedAt: number; state: "waiting" | "done" | "failed"; error?: string };
const pending = new Map<string, Pending>();

/** The wallet's verified Self agent, with the person reference, if it has one that passes our checks. */
export async function selfAgentOf(wallet: Address): Promise<{ agentId: number; personRef: Hex; proofExpiresAt: string | null } | undefined> {
  const r = await getAgentsForHuman(wallet, { network: "mainnet" });
  for (const a of r.agents.filter((x) => x.isOwner && x.isVerified)) {
    const id = BigInt(a.agentId);
    const [nullifier, cred] = await Promise.all([
      client.readContract({ address: SELF_REGISTRY, abi: registryAbi, functionName: "getHumanNullifier", args: [id] }),
      client.readContract({ address: SELF_REGISTRY, abi: registryAbi, functionName: "getAgentCredentials", args: [id] }),
    ]);
    if (!nullifier || cred.olderThan < 18n || !ofacClear(cred.ofac)) continue;
    return { agentId: a.agentId, personRef: personRefOf(nullifier), proofExpiresAt: a.proofExpiresAt };
  }
  return undefined;
}

export function creditView(db: Db, wallet: string) {
  const c = creditForLoan(db, { id: 0, borrower: wallet }, Math.floor(Date.now() / 1000));
  return {
    verified: c.verified,
    securityPercent: Number(c.bps) / 100,
    line: c.limit,
    earned: c.earned,
    open: c.open,
    available: c.limit > c.open ? c.limit - c.open : 0n,
    repaidOnTime: c.history.onTime,
    frozen: c.frozen,
  };
}

export function selfStatus(db: Db, address: string) {
  if (!isAddress(address, { strict: false })) throw Object.assign(new Error("address"), { status: 400 });
  const w = getAddress(address);
  const known = db.prepare("SELECT agent_id, kind FROM people WHERE wallet = ? AND kind = 'human'").get(w.toLowerCase()) as { agent_id: number } | undefined;
  const p = pending.get(w.toLowerCase());
  return {
    address: w,
    linked: !!known,
    agentId: known?.agent_id ?? null,
    credit: creditView(db, w),
    registration: p && p.state !== "done" ? { state: p.state, deepLink: p.session.deepLink, scanUrl: p.session.scanUrl, expiresAt: p.session.expiresAt, error: p.error } : null,
  };
}

export async function link(db: Db, body: { address?: string; message?: string; signature?: string }, now = Math.floor(Date.now() / 1000)) {
  const bad = (m: string, status = 400) => Object.assign(new Error(m), { status });
  if (!body.address || !isAddress(body.address, { strict: false })) throw bad("address");
  const w = getAddress(body.address);
  const at = Number(/\nTime: (\d+)$/.exec(body.message ?? "")?.[1]);
  if (!at || body.message !== linkMessage(w, at)) throw bad("message");
  if (Math.abs(now - at) > LINK_WINDOW) throw bad("message expired: sign again");
  const ok = await verifyMessage({ address: w, message: body.message, signature: body.signature as Hex }).catch(() => false);
  if (!ok) throw bad("signature does not match the wallet", 401);

  const found = await selfAgentOf(w);
  if (found) {
    rememberPerson(db, w, found.personRef, BigInt(found.agentId), "human");
    logAction(db, { kind: "self_linked", ok: true, detail: { agentId: found.agentId } });
    return selfStatus(db, w);
  }
  // No verified Self agent yet: start a registration linked to this wallet.
  const key = w.toLowerCase();
  const open = pending.get(key);
  if (open?.state === "waiting" && Date.parse(open.session.expiresAt) > Date.now()) return selfStatus(db, w);
  if ([...pending.values()].filter((p) => p.state === "waiting").length >= MAX_SESSIONS) throw bad("busy: try again in a few minutes", 503);
  const session = await requestRegistration({ mode: "linked", network: "mainnet", humanAddress: w, disclosures: { minimumAge: 18, ofac: true } });
  const p: Pending = { session, startedAt: now, state: "waiting" };
  pending.set(key, p);
  session
    .waitForCompletion({ timeoutMs: 30 * 60_000, pollIntervalMs: 5_000 })
    .then(async () => {
      const f = await selfAgentOf(w);
      if (!f) throw new Error("registered, but the agent did not pass the age and screening checks");
      rememberPerson(db, w, f.personRef, BigInt(f.agentId), "human");
      logAction(db, { kind: "self_linked", ok: true, detail: { agentId: f.agentId, registered: true } });
      p.state = "done";
    })
    .catch((e: any) => {
      p.state = "failed";
      p.error = String(e?.message ?? e).slice(0, 200);
    });
  return selfStatus(db, w);
}
