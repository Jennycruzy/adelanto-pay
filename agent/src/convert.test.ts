import { test } from "node:test";
import assert from "node:assert/strict";
import { fromDataSuffix } from "@celo/attribution-tags";
import { buyNaira, sellFor, MAX_SELL, MIN_SELL, type Call, type Quoter } from "./convert.ts";
import { TEXTILE_REACTOR, TOKENS } from "../../shared/celo.ts";
import { TAG } from "../../shared/tag.ts";
import { encodeFunctionData, erc20Abi } from "viem";
const approve = (amount: bigint, spender: string = TEXTILE_REACTOR) => encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [spender as any, amount] });

const POOL = "0xc6972969D87914DB0a2B5533b9f948dC5a139518";
const RATE = 1_440_000_000n;
const NAIRA = 1_000_000_000n; // ₦1,000
const SWAP_DATA = "0xdeadbeef" as const;

function quoter(over: { buy?: (sell: bigint) => bigint; available?: bigint; to?: string; taker?: string; approval?: boolean; firmOk?: boolean; approveAmount?: bigint; spender?: string } = {}): Quoter {
  const buy = over.buy ?? ((s: bigint) => (s * RATE) / 1_000_000n);
  return {
    preview: async (_s, _b, sell) => ({ status: "preview", buyAmount: String(buy(sell)), availableSellAmount: String(over.available ?? 5_000_000n) }),
    firmQuote: async (taker, _s, _b, sell) =>
      over.firmOk === false
        ? { ok: false, status: 503, error: { code: "no_makers" } }
        : {
            ok: true,
            quote: {
              rfqId: "rfq1", status: "quoted",
              quote: { sellAmount: String(sell), buyAmount: String(buy(sell)), feeAmount: "0", takerPays: String(sell), rateRay: "0", expiresAt: "", reactor: TEXTILE_REACTOR, taker: (over.taker ?? taker) as any },
              transactions: {
                approval: over.approval === false ? undefined : { to: TOKENS.USDT, data: approve(over.approveAmount ?? sell, over.spender), value: "0", chainId: 42220 },
                swap: { to: (over.to ?? TEXTILE_REACTOR) as any, data: SWAP_DATA, value: "0", chainId: 42220 },
              },
            },
          },
  };
}

function recorder() {
  const sent: { calls: Call[]; preTagged: boolean }[] = [];
  return { sent, exec: async (calls: Call[], preTagged: boolean) => (sent.push({ calls, preTagged }), { ok: true, tx: `0x${sent.length}` }) };
}

test("never below Textile's $1 minimum; above it, just enough for the loan, rounded up", () => {
  assert.equal(sellFor(NAIRA, RATE), MIN_SELL); // ₦1,000 is about $0.70
  const big = 3_000_000_000n;
  const s = sellFor(big, RATE);
  assert.ok((s * RATE) / 1_000_000n >= big);
  assert.ok(s <= ((big * 1_000_000n) / RATE) * 1_007n / 1_000n);
});

test("rounding at the margin still covers the loan", () => {
  const s = sellFor(2_000_000_000n, RATE);
  assert.ok((s * RATE) / 1_000_000n >= 2_000_000_000n);
});

test("approval and swap go in one transaction (the Altana wallet resets approvals when a transaction ends), with one merged tag", async () => {
  const r = recorder();
  const b = await buyNaira(POOL, NAIRA, RATE, 2_000_000n, r.exec, quoter());
  assert.equal(b.ok, true);
  assert.equal(r.sent.length, 1);
  const [approval, swap] = r.sent[0].calls;
  assert.equal(approval.to, TOKENS.USDT);
  assert.equal(swap.to, TEXTILE_REACTOR);
  assert.equal(r.sent[0].preTagged, true);
  assert.deepEqual(fromDataSuffix(swap.data)?.codes, ["altana", TAG]);
  if (b.ok) assert.ok(b.bought >= NAIRA);
});

test("no approval needed: only the swap is sent", async () => {
  const r = recorder();
  await buyNaira(POOL, NAIRA, RATE, 2_000_000n, r.exec, quoter({ approval: false }));
  assert.equal(r.sent.length, 1);
});

test("refuses quotes that do not fit, before anything is sent", async () => {
  const cases: [Parameters<typeof quoter>[0], RegExp][] = [
    [{ buy: () => NAIRA - 1n }, /less naira/],
    [{ to: "0x0000000000000000000000000000000000000001" }, /unknown contract/],
    [{ taker: "0x0000000000000000000000000000000000000002" }, /another wallet/],
    [{ available: 100_000n }, /short of naira/],
    [{ firmOk: false }, /firm quote/],
  ];
  for (const [q, why] of cases) {
    const r = recorder();
    const b = await buyNaira(POOL, NAIRA, RATE, 2_000_000n, r.exec, quoter(q));
    assert.equal(b.ok, false);
    if (!b.ok) assert.match(b.reason, why);
    assert.equal(r.sent.length, 0, String(why));
  }
});

test("too few dollars in the pool, or a loan above one conversion: no quote is asked", async () => {
  const r = recorder();
  let asked = 0;
  const q = quoter();
  const counting: Quoter = { preview: async (...a) => (asked++, q.preview(...a)), firmQuote: q.firmQuote };
  assert.equal((await buyNaira(POOL, NAIRA, RATE, 100_000n, r.exec, counting)).ok, false);
  assert.equal((await buyNaira(POOL, (MAX_SELL * RATE) / 1_000_000n * 2n, RATE, 10_000_000n, r.exec, counting)).ok, false);
  assert.equal(asked, 0);
});

test("a failed swap is reported, not hidden", async () => {
  const b = await buyNaira(POOL, NAIRA, RATE, 2_000_000n, async () => ({ ok: false, error: "reverted" }), quoter());
  assert.equal(b.ok, false);
  if (!b.ok) assert.match(b.reason, /swap failed/);
});

test("refuses an approval larger than the purchase, or to another spender", async () => {
  for (const over of [{ approveAmount: 2n ** 256n - 1n }, { spender: "0x000000000000000000000000000000000000dEaD" }]) {
    const { sent, exec } = recorder();
    const b = await buyNaira(POOL, NAIRA, RATE, 5_000_000n, exec, quoter(over));
    assert.equal(b.ok, false);
    assert.equal((b as any).reason, "approval is not exactly this purchase");
    assert.equal(sent.length, 0, "no money moves");
  }
});

test("the key's daily dollar limit is named as the reason", async () => {
  const b = await buyNaira(POOL, NAIRA, RATE, 2_000_000n, async () => ({ ok: false, code: "spend_limit_exceeded" }), quoter());
  assert.equal(b.ok, false);
  if (!b.ok) assert.match(b.reason, /daily USD₮ limit/);
});
