// The two reads (rate, standing) are open to any x402 payer, with or without a Self Agent ID.
// Borrowing and repaying stay Self-only. A request that carries Self headers is still checked:
// a bad signature or a failed proof is refused, so a caller cannot pass as someone else's agent.
import type { Asker } from "./self.ts";

/** Serve a read to an x402 payer that sent no Self headers at all. */
export const openRead = (getOnly: boolean, who: Asker) => getOnly && !who.ok && who.code === "self_agent_required";

/** Quote key for the payer: its Self agent, or one shared key for open payers (the terms are the same for all). */
export const askerKey = (who: Asker) => (who.ok ? who.agent : "open");

/** What the agent page shows about who paid: the Self agent, or the paying wallet. */
export const askerLog = (who: Asker, payer?: string) => (who.ok ? { agentId: who.agentId.toString() } : { payer: payer ?? null });
