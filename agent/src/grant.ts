// What the agent's Altana session key may do on the lending wallet. Enforced by
// the wallet contract on every call: anything else reverts before it runs.
import { parseUnits, type Address } from "viem";
import type { SessionPermissions } from "@altananetwork/sdk";
import { DECIMALS, LOAN_BOOK, TEXTILE_REACTOR, TOKENS, UNISWAP_ROUTER } from "../../shared/celo.ts";

export const AGENT_LIMITS = {
  usdtPerDay: "8", // also pays the agent's relay fees
  cngnPerDay: "10000",
  days: 14,
} as const;

export function agentPermissions(): SessionPermissions {
  return {
    calls: [
      { to: LOAN_BOOK, signature: "disburse(uint256,uint64,uint16)" },
      { to: LOAN_BOOK, signature: "openLoanFor(address,address,uint96,uint96,uint64,uint32,bytes32)" },
      { to: LOAN_BOOK, signature: "recordRepayment(uint256,uint96,uint64,bytes32)" },
      { to: LOAN_BOOK, signature: "collect(uint256,uint96,uint64)" },
      { to: LOAN_BOOK, signature: "settle(uint256,uint64)" },
      { to: LOAN_BOOK, signature: "reject(uint256,bytes32)" },
      { to: TEXTILE_REACTOR },
      { to: UNISWAP_ROUTER, signature: "exactInputSingle((address,address,uint24,address,uint256,uint256,uint160))" }, // fallback venue if Textile has no quote; the agent has not called it
      { to: TOKENS.USDT, signature: "approve(address,uint256)" }, // any spender on-chain; the agent approves only Textile, exactly per swap (convert.ts)
      { to: TOKENS.cNGN, signature: "approve(address,uint256)" },
    ],
    spend: [
      { token: TOKENS.USDT as Address, limit: parseUnits(AGENT_LIMITS.usdtPerDay, DECIMALS.USDT), period: "day" },
      { token: TOKENS.cNGN as Address, limit: parseUnits(AGENT_LIMITS.cngnPerDay, DECIMALS.cNGN), period: "day" },
    ],
  };
}

export const agentExpiry = (now = Date.now()) => Math.floor(now / 1000) + AGENT_LIMITS.days * 24 * 3600;
