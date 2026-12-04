// Celo mainnet addresses used across the contracts, agent and app.
import type { Address } from "viem";

export const CELO_CHAIN_ID = 42220;

export const TOKENS = {
  USDT: "0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e",
  cNGN: "0xF6829D7393dAe24509eb1E52eE8e572e2E271a4f",
  IDRX: "0x18Bc5bcC660cf2B9cE3cd51a404aFe1a0cBD3C22",
  wARS: "0x0DC4F92879B7670e5f4e4e6e3c801D229129D90D",
  wBRL: "0xD76f5Faf6888e24D9F04Bf92a0c8B921FE4390e0",
} as const satisfies Record<string, Address>;

export const DECIMALS: Record<keyof typeof TOKENS, number> = {
  USDT: 6,
  cNGN: 6,
  IDRX: 2,
  wARS: 18,
  wBRL: 18,
};

/** Textile FX settlement contract on Celo. */
export const TEXTILE_REACTOR: Address = "0xa9AA0a64769cBed4d3B1Ceb4Df01CdE915C235b3";
export const TEXTILE_API = "https://api.textilecredit.com/v2";

/** The first ADELANTO LoanBook (loans #1–#100): read for history, no new loans. */
export const EARLIER_LOAN_BOOK: Address = "0xBA4A810B355186720Df9e26b284849050B50dEc2";
/** ADELANTO LoanBook on Celo (deployments/celo.json): per-person security, loans opened for agents, x402 repayments. */
export const LOAN_BOOK: Address = (process.env.LOAN_BOOK as Address | undefined) ?? "0xFEF5FE25CeD9274A00b4F896B1aF344FfE8A14B5";

/** Uniswap v3 SwapRouter02 on Celo (factory 0xAfE208a311B21f13EF87E33A90049fC17A7acDEc). Fallback when Textile is thin. */
export const UNISWAP_ROUTER: Address = "0x5615CDAb10dc425a742d643d949a7F474C01abc4";

/** Uniswap v3 QuoterV2 on Celo and the USDT/cNGN pool's fee tier (0.01%). */
export const UNISWAP_QUOTER: Address = "0x82825d0554fA07f7FC52Ab63c961F330fdEFa8E8";
export const UNISWAP_USDT_CNGN_FEE = 100;
