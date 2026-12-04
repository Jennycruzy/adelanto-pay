// x402 seller: agents pay ADELANTO in USD₮ over HTTP, settled on Celo through
// Celo's x402 facilitator. The money goes to the lending pool (payTo). A price is
// quoted once per request and held for a short while, so the paid retry is
// matched against exactly what the agent was asked for.
import { x402ResourceServer, HTTPFacilitatorClient } from "@x402/core/server";
import { encodePaymentRequiredHeader, decodePaymentSignatureHeader, encodePaymentResponseHeader } from "@x402/core/http";
import { ExactEvmScheme } from "@x402/evm/exact/server";
import type { PaymentRequirements } from "@x402/core/types";
import { TOKENS } from "../shared/celo.ts";

export const X402_NETWORK = "eip155:42220" as const;
export const X402_FACILITATOR = process.env.X402_FACILITATOR ?? "https://api.x402.celo.org";
/** USD₮ on Celo signs EIP-3009 transfers under this domain. */
const USDT_DOMAIN = { name: "Tether USD", version: "1" };
const QUOTE_MS = 3 * 60_000;

let server: x402ResourceServer | undefined;
let ready: Promise<void> | undefined;

function seller() {
  if (!server) {
    const key = process.env.X402_API_KEY;
    const auth = key ? { "X-API-Key": key } : undefined;
    const facilitator = new HTTPFacilitatorClient({
      url: X402_FACILITATOR,
      timeoutMs: 60_000,
      createAuthHeaders: auth ? async () => ({ verify: auth, settle: auth, supported: auth }) : undefined,
    });
    server = new x402ResourceServer(facilitator).register(X402_NETWORK, new ExactEvmScheme());
    ready = server.initialize();
  }
  return { server, ready: ready! };
}

export const payTo = () => {
  const a = process.env.SELLER_PAY_TO;
  if (!a || !/^0x[0-9a-fA-F]{40}$/.test(a)) throw new Error("SELLER_PAY_TO is not set");
  return a;
};

type Quote = { reqs: PaymentRequirements[]; until: number };
const quotes = new Map<string, Quote>();

/** Payment requirements for `amount` USD₮ base units, held under `quoteKey` so the paid retry matches. */
export async function requirementsFor(quoteKey: string, amount: bigint, now = Date.now()): Promise<PaymentRequirements[]> {
  for (const [k, q] of quotes) if (q.until < now) quotes.delete(k);
  const held = quotes.get(quoteKey);
  if (held) return held.reqs;
  const { server, ready } = seller();
  await ready;
  const reqs = await server.buildPaymentRequirements({
    scheme: "exact",
    network: X402_NETWORK,
    payTo: payTo(),
    price: { asset: TOKENS.USDT, amount: amount.toString(), extra: USDT_DOMAIN },
    maxTimeoutSeconds: 120,
  });
  quotes.set(quoteKey, { reqs, until: now + QUOTE_MS });
  return reqs;
}

export const forgetQuote = (quoteKey: string) => quotes.delete(quoteKey);

export type Charge =
  | { paid: true; tx: string; payer?: string; amount: string; headers: Record<string, string> }
  | { paid: false; status: 402; headers: Record<string, string>; body: unknown };

/**
 * Take payment for one request. Without a payment header: 402 with what to pay.
 * With one: verify it with the facilitator, then settle it on Celo; only a
 * settled payment lets the request through.
 */
export async function charge(
  paymentHeader: string | undefined,
  reqs: PaymentRequirements[],
  resource: { url: string; description: string },
): Promise<Charge> {
  const { server } = seller();
  const ask = async (error?: string) => {
    const pr = await server.createPaymentRequiredResponse(reqs, { url: resource.url, description: resource.description, mimeType: "application/json" }, error);
    return { paid: false as const, status: 402 as const, headers: { "PAYMENT-REQUIRED": encodePaymentRequiredHeader(pr) }, body: pr };
  };
  if (!paymentHeader) return ask();
  let payload;
  try {
    payload = decodePaymentSignatureHeader(paymentHeader);
  } catch {
    return ask("invalid_payment_header");
  }
  const match = server.findMatchingRequirements(reqs, payload);
  if (!match) return ask("payment_does_not_match_quote");
  // The facilitator answers a bad payment (no funds, expired, wrong signer) by throwing; the agent gets a 402 with the reason.
  const why = (e: any, d: string) => String(e?.invalidReason ?? e?.errorReason ?? e?.message ?? d).slice(0, 120);
  let v;
  try {
    v = await server.verifyPayment(payload, match);
  } catch (e) {
    return ask(why(e, "payment_invalid"));
  }
  if (!v.isValid) return ask(v.invalidReason ?? "payment_invalid");
  let s;
  try {
    s = await server.settlePayment(payload, match);
  } catch (e) {
    return ask(why(e, "settlement_failed"));
  }
  if (!s.success) return ask(s.errorReason ?? "settlement_failed");
  return { paid: true, tx: s.transaction, payer: s.payer, amount: match.amount, headers: { "PAYMENT-RESPONSE": encodePaymentResponseHeader(s) } };
}
