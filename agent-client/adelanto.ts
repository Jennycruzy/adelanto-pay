// Drop-in client for agents: get naira paid to someone now, pay back in USD₮ later.
// It signs every request with your Self Agent ID and pays over x402 from the same key.
//
//   const a = adelanto({ privateKey: process.env.SELF_AGENT_KEY });
//   const job = await a.advance({ recipient: "0x…", naira: 1000, days: 7 });   // recipient paid in seconds
//   await a.waitPaid(job.job);
//   await a.repay(loanId);                                                     // security comes back
//
// The key must be an agent registered in Self Agent ID (self.xyz) and hold a little
// USD₮ on Celo for the security. Payments above maxUsdt are refused here, before signing.
import { SelfAgent } from "@selfxyz/agent-sdk";
import { x402Client } from "@x402/core/client";
import { encodePaymentSignatureHeader, decodePaymentRequiredHeader } from "@x402/core/http";
import { ExactEvmScheme, toClientEvmSigner } from "@x402/evm";
import { createPublicClient, http, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { celo } from "viem/chains";

const USDT = "0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e";

/** network: where your Self Agent ID is registered. "testnet" (Celo Sepolia, mock passports) only works
 *  against your own copy of the server started with SELF_NETWORK=testnet; pay.adelanto.space is mainnet. */
export type Options = { privateKey: string; base?: string; maxUsdt?: number; rpc?: string; network?: "mainnet" | "testnet" };
export type Reply = { status: number; body: any; paid?: string };

export function adelanto(o: Options) {
  const base = (o.base ?? "https://pay.adelanto.space").replace(/\/$/, "");
  const account = privateKeyToAccount(o.privateKey as Hex);
  const self = new SelfAgent({ privateKey: o.privateKey, network: o.network ?? "mainnet" });
  const reader = createPublicClient({ chain: celo, transport: http(o.rpc ?? "https://forno.celo.org") });
  const cap = BigInt(Math.round((o.maxUsdt ?? 5) * 1e6)).toString();
  const payer = new x402Client()
    .register("eip155:42220", new ExactEvmScheme(toClientEvmSigner(account, reader as any)))
    .setSpendControls({ allowedAssets: [{ network: "eip155:42220", asset: USDT, maxAmountPerPayment: cap }] });

  async function call(method: "GET" | "POST", path: string, body?: object, pay = true): Promise<Reply> {
    const url = `${base}${path}`;
    const text = body ? JSON.stringify(body) : "";
    const send = async (extra: Record<string, string> = {}) => {
      const signed = await self.signRequest(method, url, text || undefined);
      const r = await fetch(url, { method, body: text || undefined, headers: { "content-type": "application/json", ...signed, ...extra } });
      return { r, body: await r.json().catch(() => null) };
    };
    let { r, body: b } = await send();
    if (r.status !== 402 || !pay) return { status: r.status, body: b };
    const header = r.headers.get("payment-required");
    const required = header ? decodePaymentRequiredHeader(header) : b;
    const payload = await payer.createPaymentPayload(required);
    ({ r, body: b } = await send({ "PAYMENT-SIGNATURE": encodePaymentSignatureHeader(payload) }));
    return { status: r.status, body: b, paid: b?.paid };
  }

  return {
    address: account.address,
    /** What the service offers and costs (free). */
    about: () => fetch(`${base}/x402`).then((r) => r.json()),
    /** Naira per dollar the lending agent uses ($0.001). */
    rate: () => call("GET", "/x402/rate"),
    /** Is the human behind Self agent `agentId` in good standing here? Late or not, loans repaid; never who ($0.001). */
    standing: (agentId: number) => call("GET", `/x402/standing?agent=${agentId}`),
    /** Ask what an advance would cost without paying: returns the 402 quote. */
    quote: (a: { recipient: string; naira: number; days?: number }) => call("POST", "/x402/advance", a, false),
    /** Pay the security and have `recipient` paid `naira` in cNGN now. */
    advance: (a: { recipient: string; naira: number; days?: number }) => call("POST", "/x402/advance", a),
    status: (job: number) => fetch(`${base}/x402/advance?job=${job}`).then((r) => r.json()),
    /** Wait until the recipient is paid (or the request is refused). */
    async waitPaid(job: number, timeoutMs = 120_000) {
      const until = Date.now() + timeoutMs;
      for (;;) {
        const s = await fetch(`${base}/x402/advance?job=${job}`).then((r) => r.json());
        if (["active", "closed", "rejected", "failed"].includes(s.state) || Date.now() > until) return s;
        await new Promise((r) => setTimeout(r, 3_000));
      }
    },
    /** Pay what the loan owes at today's rate; the loan closes and the security comes back. */
    repay: (loan: number) => call("POST", "/x402/repay", { loan }),
  };
}
