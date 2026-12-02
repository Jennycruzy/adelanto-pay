import { test } from "node:test";
import assert from "node:assert/strict";
import { fromDataSuffix, toDataSuffix } from "@celo/attribution-tags";
import { concat, type Hex } from "viem";
import { withOurTag } from "./textile.ts";
import { TAG } from "../../shared/tag.ts";

const call: Hex = ("0x12345678" + "ab".repeat(96)) as Hex;

test("Textile's tag and ours end up in one suffix", () => {
  const fromTextile = concat([call, toDataSuffix(["textile_api", "tp_acct1"]) as Hex]);
  const out = withOurTag(fromTextile);
  const parsed = fromDataSuffix(out)!;
  assert.deepEqual(parsed.codes, ["textile_api", "tp_acct1", "altana", TAG]);
  assert.ok(out.startsWith(call), "call data unchanged");
  assert.equal(out.match(/80218021802180218021802180218021/g)!.length, 1, "exactly one tag");
});

test("untagged swap data gets our tag", () => {
  const parsed = fromDataSuffix(withOurTag(call))!;
  assert.deepEqual(parsed.codes, ["altana", TAG]);
});
