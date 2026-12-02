import { test } from "node:test";
import assert from "node:assert/strict";
import { getAddress } from "viem";
import { agentPermissions, agentExpiry } from "./grant.ts";
import { LOAN_BOOK, TEXTILE_REACTOR, TOKENS, UNISWAP_ROUTER } from "../../shared/celo.ts";

test("the agent key reaches only LoanBook, Textile, Uniswap and token approvals", () => {
  const targets = new Set(agentPermissions().calls!.map((c) => ("to" in c ? getAddress(c.to) : "ANY")));
  assert.deepEqual(
    [...targets].sort(),
    [LOAN_BOOK, TEXTILE_REACTOR, UNISWAP_ROUTER, TOKENS.USDT, TOKENS.cNGN].map((a) => getAddress(a)).sort(),
  );
  for (const c of agentPermissions().calls!) assert.ok("to" in c, "every rule names a contract");
});

test("token calls are approvals only, never transfers", () => {
  for (const c of agentPermissions().calls!) {
    if ("to" in c && [TOKENS.USDT, TOKENS.cNGN].map((a) => getAddress(a)).includes(getAddress(c.to)))
      assert.equal("signature" in c && c.signature, "approve(address,uint256)");
  }
});

test("daily caps: 8 USDT and 10,000 cNGN; expiry 14 days", () => {
  const spend = agentPermissions().spend!;
  assert.equal(spend.find((s) => s.token === TOKENS.USDT)!.limit, 8_000_000n);
  assert.equal(spend.find((s) => s.token === TOKENS.cNGN)!.limit, 10_000_000_000n);
  assert.equal(agentExpiry(0), 14 * 24 * 3600);
});
