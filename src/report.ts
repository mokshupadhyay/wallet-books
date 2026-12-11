import { ATTRIBUTION } from "./coingecko.js";
import { fingerprint, lineHash, merkleRoot } from "./fingerprint.js";
import type { Continuity } from "./books.js";
import { amountToString, usdToString, valueOf } from "./money.js";
import { NATIVE_SOL, type Flag, type LedgerEntry, type PnL, type PriceLookup, type Valuation } from "./types.js";

/**
 * Token names come from whoever made the token or the pool, so they are untrusted text: no control or invisible characters,
 * one line, at most `max` characters. The viewer also shows them as plain text, never as HTML.
 */
export function cleanName(s: string | null | undefined, max = 20): string | null {
  if (!s) return null;
  const t = s.normalize("NFKC").replace(/[\r\n\t]+/g, " ").replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "").replace(/\s+/g, " ").trim();
  if (!t) return null;
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

const iso = (unix: number): string => new Date(unix * 1000).toISOString();
const cents = (usd: string): bigint => {
  const neg = usd.startsWith("-");
  const [w = "0", f = ""] = (neg ? usd.slice(1) : usd).split(".");
  const v = BigInt(w) * 100n + BigInt(f.padEnd(2, "0").slice(0, 2));
  return neg ? -v : v;
};
const fromCents = (c: bigint): string => `${c < 0n ? "-" : ""}${(c < 0n ? -c : c) / 100n}.${((c < 0n ? -c : c) % 100n).toString().padStart(2, "0")}`;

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
  /** Transactions read (without the synthetic opening entries), the price lookup, and the chain balances now: they make the ledger and the balance proof. */
  entries?: readonly LedgerEntry[];
  lookup?: PriceLookup;
  nowOnChain?: ReadonlyMap<string, bigint>;
  laterChanges?: ReadonlyMap<string, bigint>;
  continuity?: Continuity;
}

export interface ReportChange { mint: string; symbol: string | null; amount: string; priceUsd: string | null; valueUsd: string | null }
export interface ReportTx { signature: string; time: string; slot: number; afterDate: boolean; changes: ReportChange[] }

export interface ReportHolding {
  mint: string; symbol: string | null; decimals: number; balance: string; priceUsd: string | null; valueUsd: string | null;
  source: "coin" | "pool" | null; liquidityUsd: number | null; trusted: boolean; flags: Flag[]; endpoint: string | null;
  priceTime: string | null; priceBasis: string | null;
  proof: { nowOnChain: string; changesAfter: string; onDate: string } | null;
}

/**
 * What the fingerprint covers: everything that is fixed for the wallet and the date. Left out on purpose, because they change
 * after the date and a later rerun must still match: the balance on chain now and the changes since (`proof`), the pool's liquidity
 * today (`liquidityUsd`, and the numbers inside flag texts), which come from the moment the report was made. `trusted` and the flag
 * codes are covered, so a different liquidity that changes a verdict still shows.
 */
export function fingerprintLine(h: ReportHolding) {
  return {
    mint: h.mint, symbol: h.symbol, decimals: h.decimals, balance: h.balance, priceUsd: h.priceUsd, valueUsd: h.valueUsd,
    source: h.source, trusted: h.trusted, flags: h.flags.map((f) => f.code).sort(), endpoint: h.endpoint, priceTime: h.priceTime, priceBasis: h.priceBasis,
  };
}
export const holdingsRoot = (holdings: readonly ReportHolding[]): string => fingerprint(holdings.map(fingerprintLine)).root;

/** The JSON the web viewer reads. Every amount is a decimal string made from exact integers. */
export function buildReport(i: ReportInput) {
  const holdings: ReportHolding[] = i.valuation.holdings.map((h) => ({
    mint: h.mint,
    symbol: cleanName(h.symbol) ?? (h.mint === NATIVE_SOL ? "SOL" : null),
    decimals: h.decimals,
    balance: amountToString(h.balance, h.decimals),
    priceUsd: h.price ? priceText(h.price.priceUsd) : null,
    valueUsd: h.valueUsd !== undefined ? usdToString(h.valueUsd) : null,
    source: h.price?.source ?? null,
    liquidityUsd: h.price?.liquidityUsd ?? null,
    trusted: h.trusted,
    flags: h.flags,
    endpoint: h.price?.endpoint ?? null,
    priceTime: h.price ? iso(h.price.time) : null,
    priceBasis: h.price?.basis ?? null,
    proof: i.nowOnChain
      ? {
          nowOnChain: amountToString(i.nowOnChain.get(h.mint) ?? 0n, h.decimals),
          changesAfter: amountToString(i.laterChanges?.get(h.mint) ?? 0n, h.decimals),
          onDate: amountToString(h.balance, h.decimals),
        }
      : null,
  }));
  const fpRoot = holdingsRoot(holdings);
  const symbolOf = new Map(i.valuation.holdings.map((h) => [h.mint, cleanName(h.symbol)] as const));
  const transactions: ReportTx[] = [];
  const bySig = new Map<string, LedgerEntry[]>();
  for (const e of i.entries ?? []) bySig.set(e.signature, [...(bySig.get(e.signature) ?? []), e]);
  for (const [signature, list] of bySig) {
    const first = list[0]!;
    transactions.push({
      signature,
      time: iso(first.time),
      slot: first.slot,
      afterDate: first.time > i.asOf,
      changes: list
        .sort((a, b) => a.mint.localeCompare(b.mint))
        .map((e) => {
          const price = i.lookup?.(e.mint, e.time);
          return {
            mint: e.mint,
            symbol: e.mint === NATIVE_SOL ? "SOL" : (symbolOf.get(e.mint) ?? null),
            amount: amountToString(e.delta, e.decimals),
            priceUsd: price ? priceText(price.priceUsd) : null,
            valueUsd: price ? usdToString(valueOf(e.delta, e.decimals, price.priceUsd)) : null,
          };
        }),
    });
  }
  transactions.sort((a, b) => b.slot - a.slot || a.signature.localeCompare(b.signature));
  // The ledger fingerprint covers only transactions up to the date, so a rerun later still matches.
  const ledgerRoot = merkleRoot(transactions.filter((t) => !t.afterDate).map((t) => lineHash(t)).sort());
  const rowsCents = holdings.reduce((a, h) => a + (h.valueUsd ? cents(h.valueUsd) : 0n), 0n);
  const totalCents = cents(usdToString(i.valuation.totalAllUsd));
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
      basis: "Every inflow counts as bought at the market price when it arrived, so these figures are the change in market value since arrival, not profit on what was paid.",
      realizedUsd: usdToString(p.realizedUsd), realizedDisposals: p.realizedDisposals, unknownBasisDisposals: p.unknownBasisDisposals,
      shortfallMints: p.shortfallMints, openLots: p.openLots, unrealizedUsd: usdToString(p.unrealizedUsd), unrealizedUnpriced: p.unrealizedUnpriced,
    },
    ...(i.pnlStartsAt ? { pnlStartsAt: i.pnlStartsAt } : {}),
    reconciliation: {
      rowsSumUsd: fromCents(rowsCents),
      totalUsd: fromCents(totalCents),
      differenceUsd: fromCents(rowsCents - totalCents),
      note: "Each row is rounded to the cent; the total is the sum of exact values, so it can differ from the rows by under one cent per row.",
    },
    ...(i.continuity ? { continuity: i.continuity } : {}),
    ledger: { inRange: transactions.filter((t) => !t.afterDate).length, afterDate: transactions.filter((t) => t.afterDate).length, transactions },
    fingerprint: { root: fpRoot, lineCount: holdings.length, ledgerRoot },
  };
}

/** The end of a UTC day as unix seconds, so every transaction of that day is included. */
export function endOfDayUtc(date: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("--date must look like 2026-12-05");
  const ms = Date.parse(`${date}T23:59:59Z`);
  if (!Number.isFinite(ms) || new Date(ms).toISOString().slice(0, 10) !== date) throw new Error(`not a real date: ${date}`);
  return Math.floor(ms / 1000);
}
