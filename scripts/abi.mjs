// Regenerate shared/abi.ts from the Foundry build (run `forge build` in contracts/ first).
import { readFileSync, writeFileSync } from "node:fs";
const abi = JSON.parse(readFileSync(new URL("../contracts/out/LoanBook.sol/LoanBook.json", import.meta.url))).abi;
writeFileSync(
  new URL("../shared/abi.ts", import.meta.url),
  "// LoanBook ABI, generated from contracts/out by scripts/abi.mjs. Checked against the build in shared/abi.test.ts.\n" +
    `export const loanBookAbi = ${JSON.stringify(abi, null, 2)} as const;\n`,
);
