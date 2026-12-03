// ERC-8004 ratings for the agent (ReputationRegistry on Celo). After a loan closes, its borrower can rate
// the agent once: tag1 "closed-loan", tag2 the loan id, the evidence URI the loan's row on the agent page.
// Value 20-100 (1 to 5 stars), no decimals. A rating counts only if it comes from that loan's borrower.
import { encodeFunctionData, getAddress, parseAbi, zeroHash, type Address, type Hex } from "viem";

export const REPUTATION: Address = "0x8004BAa17C55a88189AE136b182e5fdA19dE9b63";
export const AGENT_ID = 10212n;
export const FEEDBACK_TAG = "closed-loan";
export const SITE = "https://pay.adelanto.space";

export const reputationAbi = parseAbi([
  "function giveFeedback(uint256 agentId, int128 value, uint8 valueDecimals, string tag1, string tag2, string endpoint, string feedbackURI, bytes32 feedbackHash)",
  "function getClients(uint256 agentId) view returns (address[])",
  "function readAllFeedback(uint256 agentId, address[] clientAddresses, string tag1, string tag2, bool includeRevoked) view returns (address[] clients, uint64[] feedbackIndexes, int128[] values, uint8[] valueDecimals, string[] tag1s, string[] tag2s, bool[] revokedStatuses)",
]);

export function feedbackCall(loanId: bigint, stars: number): Hex {
  if (!Number.isInteger(stars) || stars < 1 || stars > 5) throw new Error("stars must be 1 to 5");
  return encodeFunctionData({
    abi: reputationAbi,
    functionName: "giveFeedback",
    args: [AGENT_ID, BigInt(stars * 20), 0, FEEDBACK_TAG, loanId.toString(), SITE, `${SITE}/agent#loan-${loanId}`, zeroHash],
  });
}

export type Rating = { client: Address; loanId: number; stars: number; counts: boolean };

/**
 * Turn readAllFeedback's columns into ratings. `closedBy` maps each closed loan id to its borrower;
 * a rating counts only when it is about a closed loan, from that loan's borrower, in range, and not revoked.
 */
export function toRatings(
  cols: readonly [readonly Address[], readonly bigint[], readonly bigint[], readonly number[], readonly string[], readonly string[], readonly boolean[]],
  closedBy: Map<number, string>,
): Rating[] {
  const [who, , values, decimals, tag1s, tag2s, revoked] = cols;
  return who.map((client, i) => {
    const loanId = Number(tag2s[i]);
    const value = Number(values[i]) / 10 ** Number(decimals[i]);
    const borrower = closedBy.get(loanId);
    const counts = tag1s[i] === FEEDBACK_TAG && !revoked[i] && !!borrower && getAddress(borrower) === getAddress(client) && value >= 20 && value <= 100;
    return { client: getAddress(client), loanId, stars: Math.round(value / 20), counts };
  });
}
