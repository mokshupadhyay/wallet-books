import { ATTRIBUTION } from "./coingecko.js";
import { fingerprint } from "./fingerprint.js";
import { amountToString, usdToString } from "./money.js";
import { NATIVE_SOL, type Flag, type PnL, type Valuation } from "./types.js";

/** Price text: up to 8 decimals, trailing zeros trimmed, so a $0.0000123 token is not shown as $0.00. */
function priceText(scaled: bigint): string {
  const t = usdToString(scaled, 8);
  return t.includes(".") ? t.replace(/0+$/, "").replace(/\.$/, "") : t;
}

export interface ReportInput {
  wallet: string;
  asOfDate: string; // YYYY-MM-DD, UTC
  asOf: number; // unix seconds: the end of that UTC day
  transactionsRead: number;
  truncated: boolean;
  valuation: Valuation;
  pnl: PnL;
  pnlStartsAt?: string; // date of the first transaction read; cost basis starts there
}

export interface ReportHolding {
  mint: string; symbol: string | null; decimals: number; balance: string; priceUsd: string | null; valueUsd: string | null;
  source: "coin" | "pool" | null; liquidityUsd: number | null; trusted: boolean; flags: Flag[]; endpoint: string | null;
}

/** The JSON the web viewer reads. Every amount is a decimal string made from exact integers. */
export function buildReport(i: ReportInput) {
  const holdings: ReportHolding[] = i.valuation.holdings.map((h) => ({
    mint: h.mint,
    symbol: h.symbol ?? (h.mint === NATIVE_SOL ? "SOL" : null),
    decimals: h.decimals,
    balance: amountToString(h.balance, h.decimals),
    priceUsd: h.price ? priceText(h.price.priceUsd) : null,
    valueUsd: h.valueUsd !== undefined ? usdToString(h.valueUsd) : null,
    source: h.price?.source ?? null,
    liquidityUsd: h.price?.liquidityUsd ?? null,
    trusted: h.trusted,
    flags: h.flags,
    endpoint: h.price?.endpoint ?? null,
  }));
  const fp = fingerprint(holdings);
  const p = i.pnl;
  return {
    wallet: i.wallet,
    asOf: i.asOfDate,
    asOfUnix: i.asOf,
    transactionsRead: i.transactionsRead,
    truncated: i.truncated,
    attribution: ATTRIBUTION,
    totals: { allUsd: usdToString(i.valuation.totalAllUsd), trustedUsd: usdToString(i.valuation.totalTrustedUsd), unpricedCount: i.valuation.unpricedCount },
    holdings,
    pnl: {
      realizedUsd: usdToString(p.realizedUsd), realizedDisposals: p.realizedDisposals, unknownBasisDisposals: p.unknownBasisDisposals,
      shortfallMints: p.shortfallMints, openLots: p.openLots, unrealizedUsd: usdToString(p.unrealizedUsd), unrealizedUnpriced: p.unrealizedUnpriced,
    },
    ...(i.pnlStartsAt ? { pnlStartsAt: i.pnlStartsAt } : {}),
    fingerprint: { root: fp.root, lineCount: holdings.length },
  };
}

/** The end of a UTC day as unix seconds, so every transaction of that day is included. */
export function endOfDayUtc(date: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("--date must look like 2026-12-05");
  const ms = Date.parse(`${date}T23:59:59Z`);
  if (!Number.isFinite(ms) || new Date(ms).toISOString().slice(0, 10) !== date) throw new Error(`not a real date: ${date}`);
  return Math.floor(ms / 1000);
}
