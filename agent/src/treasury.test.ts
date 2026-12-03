import { test } from "node:test";
import assert from "node:assert/strict";
import { encodeFunctionData, erc20Abi } from "viem";
import { fromDataSuffix } from "@celo/attribution-tags";
import { plan, minDollars, toDollars, BUFFER, DAY_MAX, MIN_CONVERT, type SellQuoter } from "./treasury.ts";
import type { Call } from "./convert.ts";
import { TEXTILE_REACTOR, TOKENS } from "../../shared/celo.ts";
import { TAG } from "../../shared/tag.ts";

const POOL = "0xc6972969D87914DB0a2B5533b9f948dC5a139518";
const N = (n: number) => BigInt(n) * 1_000_000n; // naira units
const UNI = 1_442_000_000n; // ₦1,442 per $1

function quoter(o: { buy?: bigint; approveAmount?: bigint; to?: string; firmOk?: boolean } = {}): SellQuoter {
  const buy = (sell: bigint) => o.buy ?? (sell * 1_000_000n) / 1_449_000_000n;
  return {
    preview: async (_s, _b, sell) => ({ status: "preview", buyAmount: String(buy(sell)) }),
    firmQuote: async (taker, _s, _b, sell) =>
      o.firmOk === false
        ? { ok: false, status: 503, error: {} }
        : {
            ok: true,
            quote: {
              rfqId: "rfq9", status: "quoted",
              quote: { sellAmount: String(sell), buyAmount: String(buy(sell)), feeAmount: "0", takerPays: String(sell), rateRay: "0", expiresAt: "", reactor: TEXTILE_REACTOR, taker },
              transactions: {
                approval: { to: TOKENS.cNGN, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [TEXTILE_REACTOR, o.approveAmount ?? sell] }), value: "0", chainId: 42220 },
                swap: { to: (o.to ?? TEXTILE_REACTOR) as any, data: "0xdeadbeef", value: "0", chainId: 42220 },
              },
            },
          },
  };
}
function recorder() {
  const sent: { calls: Call[]; preTagged: boolean }[] = [];
  return { sent, exec: async (calls: Call[], preTagged: boolean) => (sent.push({ calls, preTagged }), { ok: true, tx: `0x${sent.length}` }) };
}

test("keeps a ₦3,000 buffer and converts the rest, up to ₦9,000 a day", () => {
  assert.equal(plan(N(13_074), 0n), DAY_MAX); // ₦10,074 extra, capped at the day's ₦9,000
  assert.equal(plan(N(8_000), 0n), N(5_000));
  assert.equal(plan(N(8_000), N(6_000)), N(3_000)); // ₦6,000 already converted today
  assert.equal(plan(N(8_000), DAY_MAX), 0n);
  assert.equal(plan(BUFFER + MIN_CONVERT - 1n, 0n), 0n, "too little to be worth a conversion");
  assert.equal(plan(N(1_000), 0n), 0n, "below the buffer");
});

test("minimum dollars follows Uniswap's rate with a 1% margin", () => {
  assert.equal(minDollars(N(1_442), UNI), 990_000n);
});

test("sells on Textile FX: exact approval and the swap in one transaction, one merged tag", async () => {
  const { sent, exec } = recorder();
  const r = await toDollars(POOL, N(9_000), UNI, exec, quoter());
  assert.equal(r.ok, true);
  assert.equal(sent.length, 1);
  const [approval, swap] = sent[0].calls;
  assert.equal(approval.to, TOKENS.cNGN);
  assert.equal(swap.to, TEXTILE_REACTOR);
  assert.equal(sent[0].preTagged, true);
  assert.deepEqual(fromDataSuffix(swap.data)?.codes, ["altana", TAG]);
  if (r.ok) assert.equal(r.bought, (N(9_000) * 1_000_000n) / 1_449_000_000n);
});

test("the key's daily naira limit is reported so the agent waits for the next day", async () => {
  const r = await toDollars(POOL, N(9_000), UNI, async () => ({ ok: false, code: "spend_limit_exceeded" }), quoter());
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.error, "spend_limit_exceeded");
});

test("no money moves when Textile pays well under Uniswap", async () => {
  const { sent, exec } = recorder();
  const r = await toDollars(POOL, N(9_000), UNI, exec, quoter({ buy: 5_000_000n })); // $5 for ₦9,000
  assert.equal(r.ok, false);
  assert.equal(sent.length, 0);
});

test("no money moves on an unlimited approval, a strange contract or no firm quote", async () => {
  for (const o of [{ approveAmount: 2n ** 256n - 1n }, { to: "0x000000000000000000000000000000000000dEaD" }, { firmOk: false }]) {
    const { sent, exec } = recorder();
    const r = await toDollars(POOL, N(9_000), UNI, exec, quoter(o));
    assert.equal(r.ok, false);
    assert.equal(sent.length, 0);
  }
});

test("when Textile holds the naira for an earlier quote, says when to try again", async () => {
  const q = quoter();
  q.firmQuote = async () => ({ ok: false, status: 400, error: { code: "invalid_request", details: { reason: "insufficient_funds", retryAfterMs: 48056 } } });
  const { sent, exec } = recorder();
  const r = await toDollars(POOL, N(9_000), UNI, exec, q);
  assert.equal(r.ok, false);
  assert.equal(!r.ok && r.retryAfterMs, 48056);
  assert.equal(sent.length, 0);
});
