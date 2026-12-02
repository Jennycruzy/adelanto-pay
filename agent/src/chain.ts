import { createPublicClient, http } from "viem";
import { celo } from "viem/chains";

export const RPC_URL = process.env.CELO_RPC_URL ?? "https://forno.celo.org";
export const chainClient = createPublicClient({ chain: celo, transport: http(RPC_URL, { retryCount: 3 }) });
