// Lender's own commands. Runs with the lender's admin key; the agent never has it.
//   node agent/src/lender.ts status
//   node agent/src/lender.ts send-celo <to> <amount>
//   node agent/src/lender.ts send-usdt <to> <amount>
//   node agent/src/lender.ts approve-cngn <amount>     let LoanBook pay recipients from the pool's cNGN
//   node agent/src/lender.ts approve-usdt <amount>     let LoanBook hold the security agents paid the pool over x402
//   node agent/src/lender.ts seed <usdt> [--go]        USDT -> cNGN for the pool through Textile (dry run without --go)
//   node agent/src/lender.ts grant [--go]              give the agent its session key (cost quote without --go)
//   node agent/src/lender.ts revoke [--go]             take the agent's session key away in one transaction (cost quote without --go);
//                                                      the agent's next call is refused. Check with: node scripts/altana-check.ts
// The agent's key and session are written to AGENT_KEY_FILE and AGENT_SESSION_FILE (mode 600).
import { encodeFunctionData, erc20Abi, formatEther, formatUnits, getAddress, parseEther, parseUnits, type Address, type Hex } from "viem";
import { altana, altanaPreTagged, lenderWallet } from "./altana.ts";
import { chainClient } from "./chain.ts";
import { DECIMALS, LOAN_BOOK, TEXTILE_REACTOR, TOKENS } from "../../shared/celo.ts";
import { firmQuote, preview, withOurTag } from "./textile.ts";
import { agentExpiry, agentPermissions } from "./grant.ts";
import { serializeSession, signerFromPrivateKey } from "@altananetwork/sdk";
import { generatePrivateKey } from "viem/accounts";
import { loadSession } from "./session.ts";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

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
          loanBook: LOAN_BOOK,
          loanBookCngnAllowance: formatUnits(await allowance(TOKENS.cNGN, pool, LOAN_BOOK), DECIMALS.cNGN),
          loanBookUsdtAllowance: formatUnits(await allowance(TOKENS.USDT, pool, LOAN_BOOK), DECIMALS.USDT),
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
    case "send-usdt": {
      const to = getAddress(args[0]) as Address;
      const amount = parseUnits(args[1], DECIMALS.USDT);
      const data = encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [to, amount] });
      const r = await altana.execute({ wallet, signer: admin, calls: [{ to: TOKENS.USDT, value: 0n, data }] });
      console.log(json({ status: r.status, transactionHash: r.transactionHash, to, usdt: formatUnits(await balanceOf(TOKENS.USDT, to), DECIMALS.USDT) }));
      return;
    }
    case "approve-cngn":
    case "approve-usdt": {
      const token = cmd === "approve-cngn" ? TOKENS.cNGN : TOKENS.USDT;
      const amount = parseUnits(args[0], 6);
      const data = encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [LOAN_BOOK, amount] });
      const r = await altana.execute({ wallet, signer: admin, calls: [{ to: token, value: 0n, data }] });
      const now = await allowance(token, pool, LOAN_BOOK);
      console.log(json({ status: r.status, transactionHash: r.transactionHash, loanBook: LOAN_BOOK, allowance: formatUnits(now, 6) }));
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
    case "grant": {
      const keyFile = process.env.AGENT_KEY_FILE;
      const sessionFile = process.env.AGENT_SESSION_FILE;
      if (!keyFile || !sessionFile) throw new Error("set AGENT_KEY_FILE and AGENT_SESSION_FILE");
      if (!existsSync(keyFile)) writeFileSync(keyFile, generatePrivateKey() + "\n", { mode: 0o600 });
      const sessionSigner = signerFromPrivateKey(readFileSync(keyFile, "utf8").trim() as Hex);
      const opts = { wallet, signer: admin, permissions: agentPermissions(), expiry: agentExpiry(), sessionSigner, feeToken: TOKENS.USDT as Address, x402Tokens: [TOKENS.USDT as Address] };
      if (!args.includes("--go")) {
        const q = await altana.quoteGrantSession(opts);
        return console.log(json({ dryRun: true, quote: q }));
      }
      const g = await altana.grantSession(opts);
      // The grant result is the session itself.
      if (g.status === "granted") writeFileSync(sessionFile, JSON.stringify(serializeSession(g), null, 2) + "\n", { mode: 0o600 });
      console.log(json({ status: g.status, legs: g.legs, keyHash: g.keyHash, expiry: new Date(opts.expiry * 1000).toISOString(), saved: g.status === "granted" }));
      return;
    }
    case "revoke": {
      // The lender's admin key removes the agent's session key from the pool wallet. The agent keeps its
      // key file, but the wallet no longer knows the key, so every call it signs is refused.
      const session = loadSession();
      const opts = { wallet, signer: admin, session, feeToken: TOKENS.USDT as Address };
      if (!args.includes("--go")) return console.log(json({ dryRun: true, quote: await altana.quoteRevokeSession(opts) }));
      const r = await altana.revokeSession(opts);
      console.log(json({ status: r.status, legs: r.legs }));
      return;
    }
    default:
      console.log("commands: status | send-celo <to> <amount> | approve-cngn <amount> | seed <usdt> [--go] | grant [--go] | revoke [--go]");
  }
}

await main();
