// Show, on mainnet, what the agent's key can and cannot do.
//   allowed: approve USDT to Textile for 0 (changes nothing)
//   refused: move cNGN out of the pool (not on the allowlist; refused before anything is sent)
import { encodeFunctionData, erc20Abi } from "viem";
import { altana } from "./altana.ts";
import { loadSession } from "./session.ts";
import { TEXTILE_REACTOR, TOKENS } from "../../shared/celo.ts";

const session = loadSession();
const attempt = async (name: string, to: `0x${string}`, data: `0x${string}`) => {
  try {
    const r = await altana.execute({ session, calls: [{ to, value: 0n, data }] });
    console.log(JSON.stringify({ name, ok: true, status: r.status, tx: r.transactionHash }));
  } catch (e: any) {
    console.log(JSON.stringify({ name, ok: false, code: e?.code, error: String(e?.message ?? e).slice(0, 300) }));
  }
};

await attempt("allowed: approve USDT to Textile for 0", TOKENS.USDT, encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [TEXTILE_REACTOR, 0n] }));
await attempt("refused: send 1 cNGN out of the pool", TOKENS.cNGN, encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: ["0x000000000000000000000000000000000000dEaD", 1_000_000n] }));
