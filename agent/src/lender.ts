// Lender's own commands. Runs with the lender's admin key; the agent never has it.
//   node agent/src/lender.ts status
//   node agent/src/lender.ts send-celo <to> <amount>
//   node agent/src/lender.ts approve-cngn <amount>     let LoanBook pay recipients from the pool's cNGN
//   node agent/src/lender.ts seed <usdt> [--go]        USDT -> cNGN for the pool through Textile (dry run without --go)
import { encodeFunctionData, erc20Abi, formatEther, formatUnits, getAddress, parseEther, parseUnits, type Address, type Hex } from "viem";
import { altana, altanaPreTagged, lenderWallet } from "./altana.ts";
import { chainClient } from "./chain.ts";
import { DECIMALS, LOAN_BOOK, TEXTILE_REACTOR, TOKENS } from "../../shared/celo.ts";
import { firmQuote, preview, withOurTag } from "./textile.ts";

const [cmd, ...args] = process.argv.slice(2);

const json = (v: unknown) => JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x), 2);

const balanceOf = (token: Address, who: Address) =>
  chainClient.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [who] });
const allowance = (token: Address, owner: Address, spender: Address) =>
  chainClient.readContract({ address: token, abi: erc20Abi, functionName: "allowance", args: [owner, spender] });

async function main() {
  const { admin, wallet } = await lenderWallet();
  const pool = wallet.address as Address;
  switch (cmd) {
    case "status": {
      console.log(
        json({
          wallet: pool,
          celo: formatEther(await chainClient.getBalance({ address: pool })),
          usdt: formatUnits(await balanceOf(TOKENS.USDT, pool), DECIMALS.USDT),
          cngn: formatUnits(await balanceOf(TOKENS.cNGN, pool), DECIMALS.cNGN),
          loanBookCngnAllowance: formatUnits(await allowance(TOKENS.cNGN, pool, LOAN_BOOK), DECIMALS.cNGN),
        }),
      );
      return;
    }
    case "send-celo": {
      const to = getAddress(args[0]) as Address;
      const value = parseEther(args[1]);
      const r = await altana.execute({ wallet, signer: admin, calls: [{ to, value, data: "0x" }] });
      console.log(json({ status: r.status, transactionHash: r.transactionHash }));
      return;
    }
    case "approve-cngn": {
      const amount = parseUnits(args[0], DECIMALS.cNGN);
      const data = encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [LOAN_BOOK, amount] });
      const r = await altana.execute({ wallet, signer: admin, calls: [{ to: TOKENS.cNGN, value: 0n, data }] });
      const now = await allowance(TOKENS.cNGN, pool, LOAN_BOOK);
      console.log(json({ status: r.status, transactionHash: r.transactionHash, allowance: formatUnits(now, DECIMALS.cNGN) }));
      return;
    }
    case "seed": {
      const sellAmount = parseUnits(args[0], DECIMALS.USDT);
      if (!args.includes("--go")) {
        // A preview holds nothing; a firm quote would reserve the USDT for a few minutes.
        const p = await preview(TOKENS.USDT, TOKENS.cNGN, sellAmount);
        return console.log(json({ dryRun: true, sell: `${args[0]} USDT`, buy: p.buyAmount ? `${formatUnits(BigInt(p.buyAmount), DECIMALS.cNGN)} cNGN` : null, preview: p.status, reason: p.reason }));
      }
      const q = await firmQuote(pool, TOKENS.USDT, TOKENS.cNGN, sellAmount);
      if (!q.ok) throw new Error(`no firm quote: ${json(q)}`);
      const { quote, transactions } = q.quote;
      if (getAddress(transactions.swap.to) !== getAddress(TEXTILE_REACTOR)) throw new Error(`unexpected swap target ${transactions.swap.to}`);
      const plan = { rfqId: q.quote.rfqId, sell: `${args[0]} USDT`, buy: `${formatUnits(BigInt(quote.buyAmount), DECIMALS.cNGN)} cNGN`, expiresAt: quote.expiresAt };
      const before = await balanceOf(TOKENS.cNGN, pool);
      let approvalTx: Hex | undefined;
      if (transactions.approval) {
        const a = transactions.approval;
        const r = await altana.execute({ wallet, signer: admin, calls: [{ to: a.to, value: BigInt(a.value || 0), data: a.data }] });
        approvalTx = r.transactionHash as Hex;
      }
      const s = transactions.swap;
      const r = await altanaPreTagged.execute({ wallet, signer: admin, calls: [{ to: s.to, value: BigInt(s.value || 0), data: withOurTag(s.data) }] });
      const after = await balanceOf(TOKENS.cNGN, pool);
      console.log(json({ ...plan, approvalTx, status: r.status, swapTx: r.transactionHash, received: formatUnits(after - before, DECIMALS.cNGN) }));
      return;
    }
    default:
      console.log("commands: status | send-celo <to> <amount> | approve-cngn <amount> | seed <usdt> [--go]");
  }
}

await main();
