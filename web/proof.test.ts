import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb, logAction } from "../agent/src/db.ts";
import { keySection, proofPage } from "./proof.ts";

const fresh = () => openDb(join(mkdtempSync(join(tmpdir(), "adelanto-proof-")), "p.sqlite"));

test("key section shows the grant, the refused transfer and every step of the revoke run", () => {
  const html = keySection(fresh());
  assert.match(html, /0x5aeb51f5/); // grant
  assert.match(html, /0x858a4b3a/); // allowed call
  assert.match(html, /0x515f6f37/); // revoke
  assert.match(html, /not on the key's list of allowed calls/);
  assert.match(html, /over the key's daily limit/);
  assert.match(html, /the key no longer exists/);
});

test("a day-limit refusal the agent met on mainnet is listed under the production key", () => {
  const db = fresh();
  logAction(db, { kind: "treasury", ok: false, reason: "the agent key's daily cNGN limit is used up", detail: {} });
  const html = keySection(db);
  assert.match(html, /pool sale past the day's limit/);
});

test("auto-repay decisions read in plain words, collected or not", () => {
  const db = fresh();
  logAction(db, { kind: "collect", loanId: 1, ok: true, tx: "0xabc", detail: { inflow: "400000", collected: "400000", rate: "1448000000", venue: "textile" } });
  logAction(db, { kind: "collect", loanId: 1, ok: false, reason: "rate below your floor", detail: { inflow: "1000000" } });
  const html = proofPage(db);
  assert.match(html, /Auto-repay: \$0\.40 arrived, collected \$0\.40/);
  assert.match(html, /Auto-repay: \$1\.00 arrived, nothing collected/);
  assert.match(html, /rate below your floor/);
});

test("the proof page includes the key section", () => {
  assert.match(proofPage(fresh()), /The agent's key/);
});
