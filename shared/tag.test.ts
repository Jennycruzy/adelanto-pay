import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { concat, type Hex } from "viem";
import { toDataSuffix } from "@celo/attribution-tags";
import { REPO, TAG, TAG_SUFFIX, carriesTag } from "./tag.ts";

test("tag is derived from the repository slug", () => {
  const expected = "celo_" + createHash("sha256").update(REPO.toLowerCase()).digest("hex").slice(0, 12);
  assert.equal(TAG, expected);
  assert.equal(TAG, "celo_3708d0f73f0f");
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
