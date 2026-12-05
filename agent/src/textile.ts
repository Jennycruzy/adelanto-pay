// Textile FX RFQ client: preview, firm quote, and the swap call to send.
// Textile already ends swap.data with its own ERC-8021 tag. Indexers read only
// the last tag, so instead of adding a second one we rebuild a single tag that
// carries Textile's codes and ours.
import { fromDataSuffix, toDataSuffix } from "@celo/attribution-tags";
import { concat, size, slice, type Address, type Hex } from "viem";
import { TEXTILE_API, CELO_CHAIN_ID } from "../../shared/celo.ts";
import { TAG } from "../../shared/tag.ts";
import { textileApiKey } from "../../shared/config.ts";

export type Preview = {
  status: "preview" | "no_quote";
  sellAmount?: string;
  buyAmount?: string;
  feeAmount?: string;
  takerPays?: string;
  availableSellAmount?: string;
  reason?: string;
};

export type TxRequest = { to: Address; data: Hex; value: string; chainId: number };

/** Firm quote as /v2/rfq/request returns it (amounts in token base units). */
export type FirmQuote = {
  rfqId: string;
  status: string;
  quote: {
    sellAmount: string;
    buyAmount: string;
    feeAmount: string;
    takerPays: string;
    rateRay: string;
    expiresAt: string;
    reactor: Address;
    taker: Address;
  };
  transactions: { approval?: TxRequest; swap: TxRequest };
};

const ALTANA_CODE = "altana";

/** Replace whatever tag `data` ends with by one tag holding its codes plus ours (and Altana's when the
 *  lending pool's Altana key sends it; a recipient's own swap carries only ours). */
export function withOurTag(data: Hex, viaAltana = true): Hex {
  const parsed = fromDataSuffix(data);
  let body = data;
  let codes: string[] = [];
  if (parsed) {
    const suffixLen = size(toDataSuffix(parsed.codes) as Hex);
    body = slice(data, 0, size(data) - suffixLen);
    codes = [...parsed.codes];
  }
  for (const c of viaAltana ? [ALTANA_CODE, TAG] : [TAG]) if (!codes.includes(c)) codes.push(c);
  return concat([body, toDataSuffix(codes) as Hex]);
}

function headers(apiKey?: string): Record<string, string> {
  const h: Record<string, string> = { "content-type": "application/json" };
  if (apiKey) h.authorization = `Bearer ${apiKey}`;
  return h;
}

async function post<T>(path: string, body: unknown, apiKey?: string): Promise<{ status: number; json: any }> {
  const res = await fetch(`${TEXTILE_API}${path}`, {
    method: "POST",
    headers: headers(apiKey),
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(80_000),
  });
  return { status: res.status, json: await res.json().catch(() => ({})) };
}

export async function preview(sellToken: Address, buyToken: Address, sellAmount: bigint): Promise<Preview> {
  const r = await post("/rfq/preview", { chainId: CELO_CHAIN_ID, sellToken, buyToken, sellAmount: sellAmount.toString() }, textileApiKey());
  if (r.status !== 200) return { status: "no_quote", reason: r.json?.error?.code ?? `http_${r.status}` };
  return r.json.data as Preview;
}

/** Firm quote signed to `taker`. With a partner key no proof of control is needed. */
export async function firmQuote(
  taker: Address,
  sellToken: Address,
  buyToken: Address,
  sellAmount: bigint,
  apiKey: string | undefined = textileApiKey(),
): Promise<{ ok: true; quote: FirmQuote } | { ok: false; status: number; error: any }> {
  const r = await post(
    "/rfq/request",
    { chainId: CELO_CHAIN_ID, sellToken, buyToken, sellAmount: sellAmount.toString(), taker },
    apiKey,
  );
  if (r.status !== 200 || !r.json?.data?.transactions?.swap) return { ok: false, status: r.status, error: r.json?.error ?? r.json };
  return { ok: true, quote: r.json.data as FirmQuote };
}

export type TakerProof = { nonce: Hex; issuedAt: number; signature: Hex };

/** Firm quote for someone else's wallet (a recipient turning naira into dollars). Textile may ask that
 *  wallet to prove control first (EIP-712 TakerControl), which only the wallet itself can sign. */
export async function firmQuoteForTaker(taker: Address, sellToken: Address, buyToken: Address, sellAmount: bigint, takerProof?: TakerProof) {
  const r = await post(
    "/rfq/request",
    { chainId: CELO_CHAIN_ID, sellToken, buyToken, sellAmount: sellAmount.toString(), taker, ...(takerProof ? { takerProof } : {}) },
    textileApiKey(),
  );
  if (r.status === 200 && r.json?.data?.transactions?.swap) return { ok: true as const, quote: r.json.data as FirmQuote };
  const needProof = r.status === 401 && r.json?.error?.details?.reason === "proof_of_control_required";
  return { ok: false as const, status: r.status, needProof, error: r.json?.error ?? r.json };
}
