// Loan terms, computed the same way LoanBook checks them, so what the app
// shows is what the contract accepts. All amounts in base units (both tokens
// use 6 decimals). A rate is naira per dollar scaled by 1e6.

export const RATE_SCALE = 1_000_000n;
export const BPS = 10_000n;

/** The deployed contract's settings (deployments/celo.json). */
export const BOOK = {
  feeBps: 150n,
  securityBps: 12_500n,
  settleBelowBps: 11_000n,
  minLoan: 500_000_000n, // ₦500
  maxLoan: 3_000_000_000n, // ₦3,000
  maxTermDays: 30,
} as const;

/** Extra security above the contract's minimum, so a small rate move between quote and payout cannot refuse the loan. */
export const SECURITY_HEADROOM_BPS = 300n;
/** The worst rate the borrower accepts for auto-repay: 97% of today's. */
export const FLOOR_BPS = 9_700n;

const ceilDiv = (a: bigint, b: bigint) => (a + b - 1n) / b;

export type Terms = {
  principal: bigint; // cNGN to the recipient
  fee: bigint; // cNGN
  debt: bigint; // principal + fee
  security: bigint; // USDT held until the loan closes
  floorRate: bigint;
  autoRepayMax: bigint; // most USDT the agent can ever take for this loan
  approve: bigint; // security + autoRepayMax: the one allowance the borrower signs
  rate: bigint;
  termDays: number;
};

export function loanTerms(principal: bigint, rate: bigint, termDays: number, bps: bigint = BOOK.securityBps): Terms {
  if (principal < BOOK.minLoan || principal > BOOK.maxLoan) throw new Error("amount outside ₦500–₦3,000");
  if (!Number.isInteger(termDays) || termDays < 1 || termDays > BOOK.maxTermDays) throw new Error("term must be 1–30 days");
  if (rate <= 0n) throw new Error("no rate");
  const fee = (principal * BOOK.feeBps) / BPS;
  const debt = principal + fee;
  const minimum = minSecurity(debt, rate, bps);
  const security = ceilDiv(minimum * (BPS + SECURITY_HEADROOM_BPS), BPS);
  const floorRate = (rate * FLOOR_BPS) / BPS;
  const autoRepayMax = ceilDiv(debt * RATE_SCALE, floorRate);
  return { principal, fee, debt, security, floorRate, autoRepayMax, approve: security + autoRepayMax, rate, termDays };
}

/** The least USDT the contract accepts as security for `debt` at `rate`, at `bps` (125% for someone new). */
export function minSecurity(debt: bigint, rate: bigint, bps: bigint = BOOK.securityBps): bigint {
  return ceilDiv(debt * RATE_SCALE * bps, rate * BPS);
}

/** Same test as LoanBook.disburse: does `security` cover `debt` at `rate`, at `bps`? */
export function securityCovers(security: bigint, debt: bigint, rate: bigint, bps: bigint = BOOK.securityBps): boolean {
  return security * rate * BPS >= debt * RATE_SCALE * bps;
}

export const naira = (v: bigint) => `₦${(Number(v) / 1e6).toLocaleString("en-NG", { maximumFractionDigits: 2 })}`;
export const dollars = (v: bigint) => `$${(Number(v) / 1e6).toFixed(2)}`;
