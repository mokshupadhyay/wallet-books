import { anchoredBalances, checkContinuity, computePnL, laterChanges, openingEntries, sortEntries, valueWallet } from "./books.js";
import type { Coingecko } from "./coingecko.js";
import { buildPricing } from "./pricing.js";
import { fingerprint } from "./fingerprint.js";
import { buildReport, endOfDayUtc } from "./report.js";
import { fetchCurrentBalances, fetchLedger } from "./solana.js";

export interface RunOptions {
  wallet: string;
  date: string; // YYYY-MM-DD, UTC
  maxTx: number;
  rpcUrl: string;
  concurrency: number;
  cg: Coingecko;
  cacheDir?: string;
  log?: (line: string) => void;
}

/** Everything from "wallet and date" to the report object. The CLI and `verify` both call this, so the two cannot drift apart. */
export async function runBooks(o: RunOptions) {
  const log = o.log ?? (() => {});
  const asOf = endOfDayUtc(o.date);
  const rpcOpts = { url: o.rpcUrl };
  // Read the balances first: every transaction up to that slot is then in the ledger read after it, so nothing falls between the two.
  const current = await fetchCurrentBalances(o.wallet, rpcOpts);
  log(`Reading up to ${o.maxTx} transactions of ${o.wallet}...`);
  const ledger = await fetchLedger(o.wallet, { ...rpcOpts, maxTransactions: o.maxTx, ...(o.cacheDir ? { cacheDir: o.cacheDir } : {}), concurrency: o.concurrency, onProgress: (d, t) => d % 25 === 0 && log(`  ${d}/${t}`) });
  // Balances on the date come from the chain's balance now minus later changes, so the window only has to reach back to the date.
  const oldest = sortEntries(ledger.entries)[0]?.time;
  if (ledger.truncated && (oldest === undefined || oldest > asOf)) {
    throw new Error(`The ${o.maxTx} newest transactions start after ${o.date}, so the balance on that date cannot be worked out. Use a later date or raise --max-tx.`);
  }
  const balances = anchoredBalances(current, ledger.entries, asOf);
  const withOpening = [...openingEntries(current, ledger.entries), ...ledger.entries];
  log(`Pricing ${new Set([...withOpening.map((e) => e.mint), ...balances.keys()]).size} tokens...`);
  const pricing = await buildPricing(o.cg, withOpening, asOf, (d, t) => d % 10 === 0 && log(`  ${d}/${t}`));
  const valuation = valueWallet(withOpening, asOf, pricing.lookup, pricing.symbols, undefined, balances);
  const pnl = computePnL(withOpening, asOf, pricing.lookup);
  return buildReport({
    wallet: o.wallet,
    asOfDate: o.date,
    asOf,
    transactionsRead: ledger.signaturesSeen,
    truncated: ledger.truncated,
    valuation,
    pnl,
    entries: ledger.entries,
    lookup: pricing.lookup,
    nowOnChain: new Map([["SOL", current.sol.balance], ...[...current.tokens].map(([m, v]) => [m, v.balance] as const)]),
    laterChanges: laterChanges(current, ledger.entries, asOf),
    continuity: checkContinuity(ledger.entries),
    ...(oldest !== undefined ? { pnlStartsAt: new Date(oldest * 1000).toISOString().slice(0, 10) } : {}),
  });
}

export type Report = Awaited<ReturnType<typeof runBooks>>;

export interface Difference { mint: string; what: string }

/**
 * Compare a saved report with a fresh one for the same wallet and date. The saved report's own fingerprint is recomputed from its
 * holdings first, so editing a holding without fixing the fingerprint is caught; the totals are compared too.
 */
export function compareReports(saved: Report, fresh: Report): { same: boolean; differences: Difference[] } {
  const differences: Difference[] = [];
  const old = new Map(saved.holdings.map((h) => [h.mint, h]));
  const now = new Map(fresh.holdings.map((h) => [h.mint, h]));
  for (const [mint, h] of old) {
    const n = now.get(mint);
    if (!n) { differences.push({ mint, what: "in the saved report, not in the fresh one" }); continue; }
    for (const k of ["balance", "priceUsd", "valueUsd", "trusted"] as const) if (h[k] !== n[k]) differences.push({ mint, what: `${k}: ${String(h[k])} -> ${String(n[k])}` });
  }
  for (const mint of now.keys()) if (!old.has(mint)) differences.push({ mint, what: "in the fresh report, not in the saved one" });
  const recomputed = fingerprint(saved.holdings).root;
  if (recomputed !== saved.fingerprint.root) differences.push({ mint: "-", what: "the saved report's holdings do not match its own fingerprint: the file was edited" });
  for (const k of ["allUsd", "trustedUsd", "unpricedCount"] as const) if (saved.totals[k] !== fresh.totals[k]) differences.push({ mint: "-", what: `totals.${k}: ${String(saved.totals[k])} -> ${String(fresh.totals[k])}` });
  return { same: differences.length === 0 && recomputed === fresh.fingerprint.root, differences };
}
