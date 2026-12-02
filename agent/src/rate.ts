// Today's naira-per-dollar rate, from where the money actually trades.
// Textile first (selling ₦10,000 of cNGN for USDT: the deep side of the book);
// if Textile has no quote, the Uniswap v3 USDT/cNGN pool. Both prices are kept
// so every decision can show where its rate came from.
import { parseAbi, type Address } from "viem";
import { chainClient } from "./chain.ts";
import { preview } from "./textile.ts";
import { TOKENS, UNISWAP_QUOTER, UNISWAP_USDT_CNGN_FEE } from "../../shared/celo.ts";
import { RATE_SCALE } from "../../shared/terms.ts";

export type Rate = { rate: bigint; venue: "textile" | "uniswap"; at: number; textile?: bigint; uniswap?: bigint };

const PROBE_NAIRA = 10_000_000_000n; // ₦10,000
const PROBE_USDT = 5_000_000n; // $5

const quoterAbi = parseAbi([
  "function quoteExactInputSingle((address tokenIn, address tokenOut, uint256 amountIn, uint24 fee, uint160 sqrtPriceLimitX96)) returns (uint256 amountOut, uint160 sqrtPriceX96After, uint32 initializedTicksCrossed, uint256 gasEstimate)",
]);

/** Naira per dollar (×1e6) from a trade: `naira` cNGN for `usdt` USDT. */
export const rateFrom = (naira: bigint, usdt: bigint) => (naira * RATE_SCALE) / usdt;

export async function textileRate(): Promise<bigint | undefined> {
  const p = await preview(TOKENS.cNGN, TOKENS.USDT, PROBE_NAIRA).catch(() => undefined);
  if (!p || p.status !== "preview" || !p.buyAmount || BigInt(p.buyAmount) === 0n) return undefined;
  return rateFrom(PROBE_NAIRA, BigInt(p.buyAmount));
}

export async function uniswapRate(): Promise<bigint | undefined> {
  try {
    const { result } = await chainClient.simulateContract({
      address: UNISWAP_QUOTER,
      abi: quoterAbi,
      functionName: "quoteExactInputSingle",
      args: [{ tokenIn: TOKENS.USDT as Address, tokenOut: TOKENS.cNGN as Address, amountIn: PROBE_USDT, fee: UNISWAP_USDT_CNGN_FEE, sqrtPriceLimitX96: 0n }],
    });
    return result[0] > 0n ? rateFrom(result[0], PROBE_USDT) : undefined;
  } catch {
    return undefined;
  }
}

let cached: Rate | undefined;

/** A rate no older than `maxAgeMs`, or undefined when neither venue quotes. */
export async function currentRate(maxAgeMs = 60_000): Promise<Rate | undefined> {
  if (cached && Date.now() - cached.at < maxAgeMs) return cached;
  const [textile, uniswap] = await Promise.all([textileRate(), uniswapRate()]);
  const rate = textile ?? uniswap;
  if (!rate) return undefined;
  cached = { rate, venue: textile ? "textile" : "uniswap", at: Date.now(), textile, uniswap };
  return cached;
}
