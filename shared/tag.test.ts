import { test } from "node:test";
import assert from "node:assert/strict";
import { concat, type Hex } from "viem";
import { toDataSuffix } from "@celo/attribution-tags";
import { TAG, TAG_SUFFIX, carriesTag } from "./tag.ts";

test("tag is the code Loops House assigned to this entry", () => {
  assert.equal(TAG, "celo_522446ba46fb");
  // Same bytes `loops project get` prints as the entry's dataSuffix.
  assert.equal(TAG_SUFFIX, "0x63656c6f5f353232343436626134366662110080218021802180218021802180218021");
});

test("tagged calldata is recognised", () => {
  const transfer: Hex = "0xa9059cbb" + "00".repeat(64) as Hex;
  assert.equal(carriesTag(concat([transfer, TAG_SUFFIX])), true);
  assert.equal(carriesTag(transfer), false);
  assert.equal(carriesTag(undefined), false);
});

test("our code is still found when merged with another app's code", () => {
  const merged = toDataSuffix(["textile_api", TAG]) as Hex;
  assert.equal(carriesTag(concat(["0x1234", merged])), true);
});
