// Every transaction this project sends carries one ERC-8021 attribution suffix.
// The code is the one Loops House assigned to this entry for "Agents Open for
// Business" (shown by `loops project get`); only transactions carrying it are
// credited to the entry.
import { fromDataSuffix, toDataSuffix } from "@celo/attribution-tags";
import type { Hex } from "viem";

export const TAG = "celo_522446ba46fb";
export const TAG_SUFFIX: Hex = toDataSuffix(TAG) as Hex;

/** True when calldata ends with an attribution suffix that includes our code. */
export function carriesTag(data: Hex | undefined | null): boolean {
  if (!data) return false;
  const parsed = fromDataSuffix(data);
  return !!parsed && parsed.codes.includes(TAG);
}
