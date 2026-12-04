import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { handle, TOOLS } from "./mcp.ts";

test("lists the naira tools with schemas, and answers the MCP handshake", async () => {
  const init: any = await handle({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } });
  assert.equal(init.result.serverInfo.name, "adelanto");
  const list: any = await handle({ jsonrpc: "2.0", id: 2, method: "tools/list" });
  assert.deepEqual(list.result.tools.map((t: any) => t.name), ["naira_rate", "naira_quote", "pay_naira", "loan_status", "repay_loan", "check_standing"]);
  assert.ok(list.result.tools.every((t: any) => t.inputSchema && !("run" in t)));
  assert.equal(await handle({ jsonrpc: "2.0", method: "notifications/initialized" }), undefined);
  assert.equal(TOOLS.length, 6);
});

test("without a Self agent key, a paying tool explains what is missing and pays nothing", async () => {
  const r: any = await handle({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "pay_naira", arguments: { recipient: "0x0000000000000000000000000000000000000001", naira: 500 } } });
  assert.equal(r.result.isError, true);
  assert.match(r.result.content[0].text, /SELF_AGENT_KEY/);
});

test("speaks JSON-RPC over stdio", async () => {
  const p = spawn(process.execPath, [new URL("./mcp.ts", import.meta.url).pathname], { env: { ...process.env, SELF_AGENT_KEY: "" } });
  p.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) + "\n");
  const line: string = await new Promise((res) => p.stdout.once("data", (d) => res(String(d))));
  p.kill();
  assert.equal(JSON.parse(line).result.tools.length, 6);
});
