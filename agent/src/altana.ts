// The lending pool is the lender's own Altana wallet. Two signers can act on it:
//  - the lender's admin key, used only by the lender (lender.ts): set-up, grant, revoke;
//  - the agent's session key, which can do only what the lender granted.
import { createClient, CELO, signerFromPrivateKey } from "@altananetwork/sdk";
import type { Hex } from "viem";
import { TAG } from "../../shared/tag.ts";

export const altana = createClient({
  chains: [CELO],
  appCode: TAG,
  agentIdentity: false, // the agent's ERC-8004 identity is registered once, by the lender
});

/**
 * For calls whose data already carries a tag we built ourselves (Textile swaps:
 * see withOurTag). The SDK would otherwise append a second tag after it, and
 * indexers read only the last one.
 */
export const altanaPreTagged = createClient({ chains: [CELO], attribution: false, agentIdentity: false });

export function signer(envName: string) {
  const key = process.env[envName];
  if (!key || !/^0x[0-9a-fA-F]{64}$/.test(key)) throw new Error(`${envName} is not set`);
  return signerFromPrivateKey(key as Hex);
}

export async function lenderWallet() {
  const admin = signer("LENDER_ADMIN_KEY");
  const wallet = await altana.createWallet({ signer: admin });
  return { admin, wallet };
}
