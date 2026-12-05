// ADELANTO as tools for an AI assistant (MCP over stdio, no extra packages).
// The assistant pays people in naira now and pays back in USD₮ later, as a Self agent.
//
//   claude mcp add adelanto -e SELF_AGENT_KEY=0x… -e ADELANTO_MAX_USDT=2 -- node /path/to/agent-client/mcp.ts
//
// SELF_AGENT_KEY is an agent key registered in Self Agent ID (self.xyz) holding a little
// USD₮ on Celo. No payment above ADELANTO_MAX_USDT (default $2) is ever signed, and the
// assistant's host asks you before each tool that pays.
import { createInterface } from "node:readline";
import { adelanto } from "./adelanto.ts";

const key = process.env.SELF_AGENT_KEY;
const maxUsdt = Number(process.env.ADELANTO_MAX_USDT ?? 2);
const client = key ? adelanto({ privateKey: key, maxUsdt, base: process.env.ADELANTO_URL }) : undefined;

type Tool = { name: string; description: string; inputSchema: object; run: (a: any) => Promise<unknown> };
const need = () => {
  if (!client) throw new Error("Set SELF_AGENT_KEY to a key registered in Self Agent ID.");
  return client;
};
const obj = (properties: object, required: string[] = []) => ({ type: "object", properties, required, additionalProperties: false });
const recipient = { type: "string", description: "Celo or MiniPay address (0x…) of the person to pay" };
const nairaArg = { type: "number", description: "Naira to pay, ₦500 to ₦3,000" };
const days = { type: "number", description: "Days until it is due, 1 to 30 (default 7)" };

export const TOOLS: Tool[] = [
  { name: "naira_rate", description: "Naira per US dollar that ADELANTO's lending agent uses now (Textile FX, Uniswap beside it). Costs $0.001.", inputSchema: obj({}), run: () => need().rate() },
  {
    name: "naira_quote",
    description: "What paying someone in naira now would cost: fee, what you will owe, the USD₮ security, and your person's credit line. Free; nothing is paid.",
    inputSchema: obj({ recipient, naira: nairaArg, days }, ["recipient", "naira"]),
    async run(a) {
      const r = await need().quote(a);
      return r.status === 402 && r.body?.quote ? { securityToPayUsdt: r.body.quote.securityUsdt, ...r.body.quote } : r;
    },
  },
  {
    name: "pay_naira",
    description: "Pay someone in naira (cNGN on Celo) now. You pay only the security in USD₮ over x402; the naira is lent and you repay later with repay_loan. Waits until the person is paid and returns the loan, the transactions and loan.recipientLink: give that link to the person paid, since MiniPay shows dollar coins only; it shows them the naira and lets them turn it into dollars.",
    inputSchema: obj({ recipient, naira: nairaArg, days }, ["recipient", "naira"]),
    async run(a) {
      const r = await need().advance(a);
      if (r.status !== 202 && r.status !== 200) return r;
      const job = r.body?.job;
      return job ? { paidSecurity: r.paid, ...(await need().waitPaid(job)) } : r;
    },
  },
  { name: "loan_status", description: "Where a naira payment is, by the job number pay_naira returned. Free.", inputSchema: obj({ job: { type: "number" } }, ["job"]), run: (a) => need().status(a.job) },
  {
    name: "repay_loan",
    description: "Pay back a loan in USD₮ over x402, at today's rate. The loan closes and your security comes back in the same transaction.",
    inputSchema: obj({ loan: { type: "number", description: "Loan number" } }, ["loan"]),
    run: (a) => need().repay(a.loan),
  },
  {
    name: "check_standing",
    description: "Is the human behind a Self agent in good standing with ADELANTO (late or not, loans repaid on time)? Never says who they are. Costs $0.001.",
    inputSchema: obj({ agent: { type: "number", description: "Self Agent ID number" } }, ["agent"]),
    run: (a) => need().standing(a.agent),
  },
];

export async function handle(msg: any): Promise<object | undefined> {
  const reply = (result: object) => ({ jsonrpc: "2.0", id: msg.id, result });
  const fail = (code: number, message: string) => ({ jsonrpc: "2.0", id: msg.id, error: { code, message } });
  if (msg.id === undefined) return undefined; // notifications
  switch (msg.method) {
    case "initialize":
      return reply({ protocolVersion: msg.params?.protocolVersion ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "adelanto", version: "1.0.0" } });
    case "ping":
      return reply({});
    case "tools/list":
      return reply({ tools: TOOLS.map(({ run, ...t }) => t) });
    case "tools/call": {
      const t = TOOLS.find((x) => x.name === msg.params?.name);
      if (!t) return fail(-32602, `unknown tool ${msg.params?.name}`);
      try {
        const out = await t.run(msg.params?.arguments ?? {});
        return reply({ content: [{ type: "text", text: JSON.stringify(out, null, 2) }] });
      } catch (e: any) {
        return reply({ content: [{ type: "text", text: String(e?.message ?? e) }], isError: true });
      }
    }
    default:
      return fail(-32601, `no method ${msg.method}`);
  }
}

if (import.meta.main) {
  const rl = createInterface({ input: process.stdin });
  rl.on("line", async (line) => {
    if (!line.trim()) return;
    let msg: any;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    const out = await handle(msg);
    if (out) process.stdout.write(JSON.stringify(out) + "\n");
  });
}
