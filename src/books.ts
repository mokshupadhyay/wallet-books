import { DEFAULT_FLAG_OPTIONS, flagsFor, type FlagOptions } from "./flags.js";
import { valueOf } from "./money.js";
import { NATIVE_SOL, type Holding, type LedgerEntry, type PnL, type PriceLookup, type Valuation } from "./types.js";

export function sortEntries(entries: readonly LedgerEntry[]): LedgerEntry[] {
  return [...entries].sort(
    (a, b) => a.time - b.time || a.slot - b.slot || a.signature.localeCompare(b.signature) || a.mint.localeCompare(b.mint),
  );
}

export function balancesAt(entries: readonly LedgerEntry[], asOf: number): Map<string, { balance: bigint; decimals: number }> {
  const out = new Map<string, { balance: bigint; decimals: number }>();
  for (const e of entries) {
    if (e.time > asOf) continue;
    const cur = out.get(e.mint) ?? { balance: 0n, decimals: e.decimals };
    cur.balance += e.delta;
    out.set(e.mint, cur);
  }
  return out;
}

export interface CurrentView {
  sol: { balance: bigint; slot: number };
  tokens: ReadonlyMap<string, { balance: bigint; decimals: number }>;
  tokenSlot: number;
}

/**
 * Balances at `asOf`, worked back from what the chain holds now: now minus every change after that time.
 * Exact as long as `entries` reaches back to `asOf`; it does not need the older history. Changes in blocks newer than the
 * slot the balance was read at are ignored, because the balance does not include them yet.
 */
export function anchoredBalances(current: CurrentView, entries: readonly LedgerEntry[], asOf: number): Map<string, { balance: bigint; decimals: number }> {
  const out = new Map<string, { balance: bigint; decimals: number }>();
  out.set(NATIVE_SOL, { balance: current.sol.balance, decimals: 9 });
  for (const [mint, v] of current.tokens) out.set(mint, { balance: v.balance, decimals: v.decimals });
  for (const e of entries) {
    const readAt = e.mint === NATIVE_SOL ? current.sol.slot : current.tokenSlot;
    if (e.time <= asOf || e.slot > readAt) continue;
    const cur = out.get(e.mint) ?? { balance: 0n, decimals: e.decimals };
    cur.balance -= e.delta;
    out.set(e.mint, cur);
  }
  return out;
}

/** Positions held when the history read begins, as dated entries, so cost basis can start from them (priced at that date). */
export function openingEntries(current: CurrentView, entries: readonly LedgerEntry[]): LedgerEntry[] {
  if (entries.length === 0) return [];
  const first = sortEntries(entries)[0]!;
  const before = anchoredBalances(current, entries, first.time - 1);
  const out: LedgerEntry[] = [];
  for (const [mint, { balance, decimals }] of before) {
    if (balance > 0n) out.push({ signature: "opening", slot: 0, time: first.time - 1, mint, delta: balance, decimals });
  }
  return out.sort((a, b) => a.mint.localeCompare(b.mint));
}

/** What the wallet held on `asOf`, priced, with trust flags. Totals are shown twice: all holdings and trusted only. */
export function valueWallet(
  entries: readonly LedgerEntry[],
  asOf: number,
  lookup: PriceLookup,
  symbols: ReadonlyMap<string, string> = new Map(),
  opts: FlagOptions = DEFAULT_FLAG_OPTIONS,
  balances?: ReadonlyMap<string, { balance: bigint; decimals: number }>,
): Valuation {
  const holdings: Holding[] = [];
  for (const [mint, { balance, decimals }] of balances ?? balancesAt(entries, asOf)) {
    if (balance === 0n) continue;
    const price = lookup(mint, asOf);
    const valueUsd = price ? valueOf(balance, decimals, price.priceUsd) : undefined;
    const flags = flagsFor({ balance, price, valueUsd, asOf }, opts);
    const symbol = symbols.get(mint);
    holdings.push({
      mint,
      ...(symbol ? { symbol } : {}),
      decimals,
      balance,
      ...(price ? { price } : {}),
      ...(valueUsd !== undefined ? { valueUsd } : {}),
      flags,
      trusted: price !== undefined && !flags.some((f) => f.blocksTrust),
    });
  }
  holdings.sort((a, b) => {
    const av = a.valueUsd ?? -1n;
    const bv = b.valueUsd ?? -1n;
    return av === bv ? a.mint.localeCompare(b.mint) : av > bv ? -1 : 1;
  });
  let totalAllUsd = 0n;
  let totalTrustedUsd = 0n;
  let unpricedCount = 0;
  for (const h of holdings) {
    if (h.valueUsd === undefined) {
      unpricedCount++;
      continue;
    }
    totalAllUsd += h.valueUsd;
    if (h.trusted) totalTrustedUsd += h.valueUsd;
  }
  return { asOf, holdings, totalAllUsd, totalTrustedUsd, unpricedCount };
}

interface Lot {
  remaining: bigint;
  unitPrice: bigint | null; // scaled USD per whole token at acquisition; null when unpriced
}

/**
 * FIFO cost basis. Every inflow is an acquisition and every outflow a disposal, both at the market price of
 * that moment, because a plain wallet history cannot tell a swap from a transfer. This is stated in the report.
 */
export function computePnL(entries: readonly LedgerEntry[], asOf: number, lookup: PriceLookup): PnL {
  const lots = new Map<string, { decimals: number; queue: Lot[] }>();
  let realizedUsd = 0n;
  let realizedDisposals = 0;
  let unknownBasisDisposals = 0;
  const shortfall = new Set<string>();

  for (const e of sortEntries(entries)) {
    if (e.time > asOf || e.delta === 0n) continue;
    const book = lots.get(e.mint) ?? { decimals: e.decimals, queue: [] };
    lots.set(e.mint, book);
    const price = lookup(e.mint, e.time);
    if (e.delta > 0n) {
      book.queue.push({ remaining: e.delta, unitPrice: price ? price.priceUsd : null });
      continue;
    }
    let toSell = -e.delta;
    let known = price !== undefined;
    let pnl = 0n;
    while (toSell > 0n) {
      const lot = book.queue[0];
      if (!lot) {
        shortfall.add(e.mint);
        known = false;
        break;
      }
      const take = lot.remaining < toSell ? lot.remaining : toSell;
      if (price && lot.unitPrice !== null) {
        pnl += valueOf(take, e.decimals, price.priceUsd) - valueOf(take, e.decimals, lot.unitPrice);
      } else {
        known = false;
      }
      lot.remaining -= take;
      toSell -= take;
      if (lot.remaining === 0n) book.queue.shift();
    }
    if (known) {
      realizedUsd += pnl;
      realizedDisposals++;
    } else {
      unknownBasisDisposals++;
    }
  }

  let openLots = 0;
  let unrealizedUsd = 0n;
  let unrealizedUnpriced = 0;
  for (const [mint, book] of lots) {
    const now = lookup(mint, asOf);
    for (const lot of book.queue) {
      openLots++;
      if (now && lot.unitPrice !== null) {
        unrealizedUsd += valueOf(lot.remaining, book.decimals, now.priceUsd) - valueOf(lot.remaining, book.decimals, lot.unitPrice);
      } else {
        unrealizedUnpriced++;
      }
    }
  }
  return {
    realizedUsd,
    realizedDisposals,
    unknownBasisDisposals,
    shortfallMints: [...shortfall].sort(),
    openLots,
    unrealizedUsd,
    unrealizedUnpriced,
  };
}
