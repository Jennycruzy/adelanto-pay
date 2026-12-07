// Check the lending pool's Altana wallet yourself, read-only, no keys needed:
//   node scripts/altana-check.ts
// 1. Every key on the wallet: the lender's admin key and the agent's session key, nothing else.
// 2. The agent's key: not an admin, its expiry, its daily spend caps and what it has spent today (the wallet counts this itself).
// 3. Altana's public Keystore, the check any third party can run (isValidKey): the agent's key is registered, not revoked, not expired.
// 4. The test key granted and revoked on 2 Dec is gone from the wallet: getKey reverts.
import { createPublicClient, http, parseAbi, formatUnits, type Hex } from "viem";
import { celo } from "viem/chains";
import { AGENT_KEY_HASH, POOL, readKeyUse } from "../web/facts.ts";
import { TOKENS } from "../shared/celo.ts";
import { CELO } from "@altananetwork/sdk";

// Keystore key id = keccak256 of the session key's public key (Altana docs, "Verify an agent's authority").
const AGENT_KEYSTORE_ID: Hex = "0xe981c86594631ebbd0fbe30dfcf8eeab34eb116b9ddf43c214533c0a96cd88ae"; // signer 0xE8cB…e2Bd

const REVOKED_TEST_KEY: Hex = "0x2f654c7fa768e33abad0283e95fcdf2453a4f1ecee99679a754848b2ae58bddc"; // grant 0x1363bfc3…, revoke 0x515f6f37…
const abi = parseAbi([
  "function getKeys() view returns ((uint40 expiry, uint8 keyType, bool isSuperAdmin, bytes publicKey)[], bytes32[])",
  "function getKey(bytes32 keyHash) view returns ((uint40 expiry, uint8 keyType, bool isSuperAdmin, bytes publicKey))",
]);
const c = createPublicClient({ chain: celo, transport: http(process.env.CELO_RPC ?? "https://forno.celo.org") });
const signer = (pk: Hex) => "0x" + pk.slice(-40);

console.log(`Altana wallet ${POOL} on Celo mainnet\n`);
const [keys, hashes] = await c.readContract({ address: POOL, abi, functionName: "getKeys" });
keys.forEach((k, i) =>
  console.log(`key ${hashes[i]}  signer ${signer(k.publicKey)}  ${k.isSuperAdmin ? "ADMIN (the lender)" : "session key (the agent)"}  expiry ${k.expiry ? new Date(k.expiry * 1000).toISOString() : "none"}`),
);
console.log(`\nagent key ${AGENT_KEY_HASH}: today's use, counted by the wallet`);
const sym = (t: string) => (t.toLowerCase() === TOKENS.USDT.toLowerCase() ? ["USDT", 6] : t.toLowerCase() === TOKENS.cNGN.toLowerCase() ? ["cNGN", 6] : [t, 18]) as [string, number];
for (const u of await readKeyUse()) {
  const [s, d] = sym(u.token);
  console.log(`  ${s}: spent ${formatUnits(u.spent, d)} of ${formatUnits(u.limit, d)} a day`);
}
const KEYSTORE = (CELO as any).keyStore as Hex;
const ks = parseAbi(["function getKeys(address user) view returns (bytes32[])", "function isValidKey(address user, bytes32 keyId) view returns (bool)"]);
const ids = await c.readContract({ address: KEYSTORE, abi: ks, functionName: "getKeys", args: [POOL] });
console.log(`\nAltana Keystore ${KEYSTORE} (public registry, anyone can read):`);
for (const id of ids) {
  const valid = await c.readContract({ address: KEYSTORE, abi: ks, functionName: "isValidKey", args: [POOL, id] });
  console.log(`  ${id}  isValidKey ${valid}${id.toLowerCase() === AGENT_KEYSTORE_ID ? "  <- the agent's session key" : ""}`);
}
const gone = await c.readContract({ address: POOL, abi, functionName: "getKey", args: [REVOKED_TEST_KEY] }).then(() => false, () => true);
console.log(`\nrevoked test key ${REVOKED_TEST_KEY}: ${gone ? "gone from the wallet (getKey reverts)" : "STILL PRESENT"}`);
