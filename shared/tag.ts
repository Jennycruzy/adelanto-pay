// Every transaction this project sends carries one ERC-8021 attribution suffix.
// The code is derived from the repository slug, the same way the Celo builders
// platform derives it, so it can be checked by anyone from the repo name alone.
import { codeFromRepo, fromDataSuffix, toDataSuffix } from "@celo/attribution-tags";
import type { Hex } from "viem";

export const REPO = "Jennycruzy/adelanto-pay";
export const TAG: string = codeFromRepo(REPO);
export const TAG_SUFFIX: Hex = toDataSuffix(TAG) as Hex;

/** True when calldata ends with an attribution suffix that includes our code. */
export function carriesTag(data: Hex | undefined | null): boolean {
  if (!data) return false;
  const parsed = fromDataSuffix(data);
  return !!parsed && parsed.codes.includes(TAG);
}
