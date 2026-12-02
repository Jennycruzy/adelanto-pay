// Ask Textile for a price. Preview needs nothing; a firm quote names the taker
// and, with TEXTILE_API_KEY set, needs no wallet signature. Nothing is sent onchain.
//   node agent/src/quote.ts <SELL> <BUY> <amount> [taker]
import { getAddress, parseUnits, type Address } from "viem";
import { TOKENS, DECIMALS } from "../../shared/celo.ts";
import { preview, firmQuote } from "./textile.ts";

type Sym = keyof typeof TOKENS;
const [sell, buy, amount, taker] = process.argv.slice(2) as [Sym, Sym, string, string | undefined];
if (!TOKENS[sell] || !TOKENS[buy] || !amount) {
  console.log(`usage: quote.ts <${Object.keys(TOKENS).join("|")}> <same> <amount> [taker]`);
  process.exit(1);
}
const sellAmount = parseUnits(amount, DECIMALS[sell]);
const p = await preview(TOKENS[sell], TOKENS[buy], sellAmount);
console.log(JSON.stringify({ preview: p }, null, 2));
if (taker) {
  const q = await firmQuote(getAddress(taker) as Address, TOKENS[sell], TOKENS[buy], sellAmount);
  const out = q.ok
    ? {
        rfqId: q.quote.rfqId,
        status: q.quote.status,
        sellAmount: q.quote.quote.sellAmount,
        buyAmount: q.quote.quote.buyAmount,
        feeAmount: q.quote.quote.feeAmount,
        expiresAt: q.quote.quote.expiresAt,
        taker: q.quote.quote.taker,
        swapTo: q.quote.transactions.swap.to,
        needsApproval: Boolean(q.quote.transactions.approval),
      }
    : q;
  console.log(JSON.stringify({ firm: out }, null, 2));
}
