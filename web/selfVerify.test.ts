import { test } from "node:test";
import assert from "node:assert/strict";
import { privateKeyToAccount, generatePrivateKey } from "viem/accounts";
import { openDb } from "../agent/src/db.ts";
import { link, linkMessage, selfStatus, LINK_WINDOW } from "./selfVerify.ts";

const me = privateKeyToAccount(generatePrivateKey());
const other = privateKeyToAccount(generatePrivateKey());
const now = 1_800_000_000;

const fails = async (p: Promise<unknown>, re: RegExp) => {
  await assert.rejects(p, (e: any) => re.test(e.message));
};

test("a link needs the wallet's own signature on the exact message, recently", async () => {
  const db = openDb(":memory:");
  const message = linkMessage(me.address, now);
  await fails(link(db, { address: me.address, message, signature: await other.signMessage({ message }) }, now), /signature/);
  await fails(link(db, { address: me.address, message: message + " ", signature: await me.signMessage({ message: message + " " }) }, now), /message/);
  const otherWallet = linkMessage(other.address, now);
  await fails(link(db, { address: me.address, message: otherWallet, signature: await me.signMessage({ message: otherWallet }) }, now), /message/);
  await fails(link(db, { address: me.address, message, signature: await me.signMessage({ message }) }, now + LINK_WINDOW + 1), /expired/);
});

test("a wallet nobody linked is not verified and gets the default line", () => {
  const s = selfStatus(openDb(":memory:"), me.address);
  assert.equal(s.linked, false);
  assert.equal(s.credit.verified, false);
  assert.equal(s.credit.securityPercent, 125);
  assert.equal(s.credit.line, 2_000_000_000n);
});
