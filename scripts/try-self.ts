// Reproduce the Self Agent ID check yourself. Nothing is paid: it asks for a quote only.
//
//   SELF_AGENT_KEY=0x… node scripts/try-self.ts
//
// 1. An unsigned request:                     401 self_agent_required
// 2. The same request signed by your Self agent: 402 with a price quote = the Self check passed
//    (or 401/403 with Self's reason if your agent is not registered, has no fresh proof, is under 18
//    or did not clear sanctions screening; 429 if your person's line is full).
// Optional: ADELANTO_URL (default https://pay.adelanto.space), SELF_NETWORK=testnet with your own copy.
import { adelanto } from "../agent-client/adelanto.ts";

const base = process.env.ADELANTO_URL ?? "https://pay.adelanto.space";
const key = process.env.SELF_AGENT_KEY;
const ask = { recipient: "0x000000000000000000000000000000000000dEaD", naira: 500, days: 7 };

const unsigned = await fetch(`${base}/x402/advance`, { method: "POST", body: JSON.stringify(ask) });
console.log("unsigned:", unsigned.status, ((await unsigned.json()) as any).error);
if (!key) {
  console.log("Set SELF_AGENT_KEY to your Self agent's private key (self-agent register export) for step 2.");
  process.exit(0);
}
const network = process.env.SELF_NETWORK === "testnet" ? "testnet" : "mainnet";
const r = await adelanto({ privateKey: key, base, network }).quote(ask);
console.log("signed:  ", r.status, r.status === 402 ? "Self check passed; quote:" : "refused:", JSON.stringify(r.body?.accepts?.[0]?.amount ?? r.body?.extra ?? r.body));
