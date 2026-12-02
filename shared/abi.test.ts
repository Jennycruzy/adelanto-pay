import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { loanBookAbi } from "./abi.ts";

const built = new URL("../contracts/out/LoanBook.sol/LoanBook.json", import.meta.url);

test("shared ABI matches the compiled contract", { skip: !existsSync(built) && "contracts not built (forge build)" }, () => {
  assert.deepEqual(loanBookAbi, JSON.parse(readFileSync(built, "utf8")).abi);
});
