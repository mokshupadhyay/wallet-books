import { describe, expect, it } from "vitest";
import { checkContinuity, computePnL, laterChanges, valueWallet } from "../src/books.js";
import { buildPricing } from "../src/pricing.js";
import { buildReport, cleanName, endOfDayUtc } from "../src/report.js";
import type { LedgerEntry } from "../src/types.js";

const DAY = 86_400;
const asOf = endOfDayUtc("2026-12-05");
const day = Math.floor(asOf / DAY) * DAY;
const MINT = "ListedMint1111111111111111111111111111111111";
const POOL = "PondMint111111111111111111111111111111111111";

/** A stand-in for the Coingecko client that returns the given series. */
const cgWith = (routes: Record<string, unknown>) => ({ get: async (path: string) => routes[path] }) as never;

describe("price lookup never uses the future", () => {
  it("a valuation at the end of 5 Dec uses the last price on or before it, not the 6 Dec price", async () => {
    const prices: Array<[number, number]> = [];
    for (let t = day - DAY; t <= day + 2 * DAY; t += 3600) prices.push([t * 1000, t < day + DAY ? 1 : 2]); // jumps to 2 at 6 Dec 00:00
    const cg = cgWith({ "/coins/solana": { symbol: "sol" }, "/coins/solana/market_chart/range": { prices } });
    const p = await buildPricing(cg, [{ signature: "a", slot: 1, time: day - DAY, mint: "SOL", delta: 1n, decimals: 9 }], asOf);
    const x = p.lookup("SOL", asOf)!;
    expect(x.priceUsd).toBe(1_000_000_000_000n);
    expect(x.time).toBeLessThanOrEqual(asOf);
    expect(x.basis).toBe("point");
    expect(p.lookup("SOL", day - DAY - 1)).toBeUndefined(); // nothing was known before the first point
  });

  it("a daily candle gives its open during the day and its close only once the day is over", async () => {
    const cg = cgWith({
      [`/coins/solana/contract/${POOL}`]: undefined,
      [`/onchain/networks/solana/tokens/${POOL}/pools`]: { data: [{ attributes: { address: "P", reserve_in_usd: "50000", name: "AAA / SOL" } }] },
      [`/onchain/networks/solana/tokens/${POOL}/ohlcv/day`]: { data: { attributes: { ohlcv_list: [[day, 1, 9, 1, 5, 1]] } } },
    });
    const p = await buildPricing(cg, [{ signature: "a", slot: 1, time: day, mint: POOL, delta: 1n, decimals: 0 }], asOf);
    expect(p.lookup(POOL, day + 3600)!.priceUsd).toBe(1_000_000_000_000n); // open: the close is not known yet at 01:00
    expect(p.lookup(POOL, day + 3600)!.basis).toBe("day-open");
    expect(p.lookup(POOL, asOf)!.priceUsd).toBe(5_000_000_000_000n); // 23:59:59: the day is over, so the close
    expect(p.lookup(POOL, asOf)!.basis).toBe("day-close");
  });
});

describe("token names are untrusted text", () => {
  it("strips control and invisible characters, collapses lines, and caps the length", () => {
    expect(cleanName("USDC")).toBe("USDC");
    expect(cleanName("A\u0000B‮C\nD")).toBe("ABC D");
    expect(cleanName("x".repeat(60))!.length).toBe(20);
    expect(cleanName("   ")).toBeNull();
    expect(cleanName("Claim 5000 USDC at scam.example now!!!")!.length).toBeLessThanOrEqual(20);
  });
});

const e = (signature: string, slot: number, delta: bigint, post: bigint, mint = "SOL"): LedgerEntry => ({ signature, slot, time: slot, mint, delta, decimals: 9, post });

describe("ledger continuity (an independent check against the chain's own balances)", () => {
  it("passes when every balance before a transaction is the balance after the previous one", () => {
    const c = checkContinuity([e("a", 1, 10n, 110n), e("b", 2, -5n, 105n), e("c", 3, 20n, 125n)]);
    expect(c).toEqual({ linksChecked: 2, breaks: [] });
  });
  it("finds a missing transaction", () => {
    const c = checkContinuity([e("a", 1, 10n, 110n), e("c", 3, 20n, 135n)]); // 110 -> 115 is missing between them
    expect(c.breaks).toEqual([{ mint: "SOL", signature: "c", slot: 3 }]);
  });
  it("copes with several transactions in one block, whatever order they are listed in", () => {
    const c = checkContinuity([e("z", 2, 5n, 120n), e("a", 1, 10n, 110n), e("y", 2, 5n, 115n)]); // y (110 to 115) must be walked before z (115 to 120)
    expect(c).toEqual({ linksChecked: 2, breaks: [] });
  });
  it("skips entries that carry no balance after (older cache files)", () => {
    const { post: _p, ...bare } = e("a", 1, 10n, 110n);
    expect(checkContinuity([bare as LedgerEntry])).toEqual({ linksChecked: 0, breaks: [] });
  });
});

describe("report: transactions, balance proof and reconciliation", () => {
  const entries: LedgerEntry[] = [
    { signature: "sigIn", slot: 10, time: asOf - 3 * DAY, mint: MINT, delta: 5_000_000n, decimals: 6, post: 5_000_000n },
    { signature: "sigAfter", slot: 20, time: asOf + DAY, mint: MINT, delta: -2_000_000n, decimals: 6, post: 3_000_000n },
  ];
  const cg = cgWith({ [`/coins/solana/contract/${MINT}`]: { symbol: "tok" }, [`/coins/solana/contract/${MINT}/market_chart/range`]: { prices: [[(asOf - 4 * DAY) * 1000, 1], [(asOf + 2 * DAY) * 1000, 3]] } });
  const build = async () => {
    const p = await buildPricing(cg, entries, asOf);
    const current = { sol: { balance: 0n, slot: 100 }, tokens: new Map([[MINT, { balance: 3_000_000n, decimals: 6 }]]), tokenSlot: 100 };
    const balances = new Map([[MINT, { balance: 5_000_000n, decimals: 6 }]]);
    const v = valueWallet(entries, asOf, p.lookup, p.symbols, undefined, balances);
    return buildReport({ wallet: "W", asOfDate: "2026-12-05", asOf, transactionsRead: 2, truncated: false, valuation: v, pnl: computePnL(entries, asOf, p.lookup), entries, lookup: p.lookup, nowOnChain: new Map([[MINT, 3_000_000n]]), laterChanges: laterChanges(current, entries, asOf), continuity: checkContinuity(entries) });
  };

  it("lists each transaction with its USD at that time and marks the ones after the date", async () => {
    const r = await build();
    expect(r.ledger.inRange).toBe(1);
    expect(r.ledger.afterDate).toBe(1);
    const after = r.ledger.transactions.find((t) => t.signature === "sigAfter")!;
    expect(after.afterDate).toBe(true);
    expect(after.changes[0]).toMatchObject({ symbol: "TOK", amount: "-2", priceUsd: "1" }); // the 6 Dec price is a point at +2 days, not yet known at +1 day
    expect(r.ledger.transactions.find((t) => t.signature === "sigIn")!.changes[0]!.valueUsd).toBe("5.00");
  });
  it("shows the balance proof: now on chain minus later changes is the balance on the date", async () => {
    const r = await build();
    expect(r.holdings[0]!.proof).toEqual({ nowOnChain: "3", changesAfter: "-2", onDate: "5" });
    expect(r.holdings[0]!.priceTime).toMatch(/^2026-12-0\dT/);
  });
  it("the ledger fingerprint ignores transactions after the date, so a later rerun still matches", async () => {
    const a = await build();
    const withMore = [...entries, { signature: "sigLater", slot: 30, time: asOf + 2 * DAY, mint: MINT, delta: 1n, decimals: 6, post: 3_000_001n }];
    const p = await buildPricing(cg, withMore, asOf);
    const v = valueWallet(withMore, asOf, p.lookup, p.symbols, undefined, new Map([[MINT, { balance: 5_000_000n, decimals: 6 }]]));
    const b = buildReport({ wallet: "W", asOfDate: "2026-12-05", asOf, transactionsRead: 3, truncated: false, valuation: v, pnl: computePnL(withMore, asOf, p.lookup), entries: withMore, lookup: p.lookup });
    expect(b.fingerprint.ledgerRoot).toBe(a.fingerprint.ledgerRoot);
  });
  it("states the rounding difference between the rows and the total instead of hiding it", async () => {
    const r = await build();
    expect(r.reconciliation.rowsSumUsd).toBe("5.00");
    expect(r.reconciliation.totalUsd).toBe("5.00");
    expect(r.reconciliation.differenceUsd).toBe("0.00");
  });
});

describe("pricing refuses unsafe inputs", () => {
  const GOOD = "ListedMint1111111111111111111111111111111111";
  const one = (mint: string) => [{ signature: "a", slot: 1, time: day, mint, delta: 1n, decimals: 0 }];

  it("never puts a mint that is not a base58 address into a request path", async () => {
    const seen: string[] = [];
    const cg = { get: async (path: string) => { seen.push(path); return undefined; } } as never;
    const p = await buildPricing(cg, one("X/../../coins/bitcoin?a=1#"), asOf);
    expect(seen).toEqual([]);
    expect(p.unpriced).toEqual(["X/../../coins/bitcoin?a=1#"]);
  });
  it("treats a price too small for the 1e12 scale as no price, not as $0 and trusted", async () => {
    const cg = cgWith({ [`/coins/solana/contract/${GOOD}`]: { symbol: "t" }, [`/coins/solana/contract/${GOOD}/market_chart/range`]: { prices: [[day * 1000, 4e-13]] } });
    const p = await buildPricing(cg, one(GOOD), asOf);
    expect(p.lookup(GOOD, asOf)).toBeUndefined();
  });
  it("drops a daily candle whose high or low is missing, so the spike check cannot fail open", async () => {
    const cg = cgWith({
      [`/onchain/networks/solana/tokens/${GOOD}/pools`]: { data: [{ attributes: { address: "P", reserve_in_usd: "50000", name: "A / SOL" } }] },
      [`/onchain/networks/solana/tokens/${GOOD}/ohlcv/day`]: { data: { attributes: { ohlcv_list: [[day, 1, 9, 0, 5, 1], [day - DAY, 1, null, 1, 1, 1]] } } },
    });
    const p = await buildPricing(cg, one(GOOD), asOf);
    expect(p.lookup(GOOD, asOf)).toBeUndefined();
  });
});

describe("the fingerprint is stable over time", () => {
  it("does not change when only the balance now, the changes since, or today's pool liquidity change", async () => {
    const mk = async (now: bigint, liquidity: string) => {
      const cg = cgWith({
        [`/onchain/networks/solana/tokens/${POOL}/pools`]: { data: [{ attributes: { address: "P", reserve_in_usd: liquidity, name: "A / SOL" } }] },
        [`/onchain/networks/solana/tokens/${POOL}/ohlcv/day`]: { data: { attributes: { ohlcv_list: [[day, 1, 2, 1, 1.5, 1]] } } },
      });
      const es: LedgerEntry[] = [{ signature: "a", slot: 1, time: day, mint: POOL, delta: 10n, decimals: 0, post: 10n }];
      const p = await buildPricing(cg, es, asOf);
      const v = valueWallet(es, asOf, p.lookup, p.symbols, undefined, new Map([[POOL, { balance: 10n, decimals: 0 }]]));
      return buildReport({ wallet: "W", asOfDate: "2026-12-05", asOf, transactionsRead: 1, truncated: false, valuation: v, pnl: computePnL(es, asOf, p.lookup), entries: es, lookup: p.lookup, nowOnChain: new Map([[POOL, now]]), laterChanges: new Map([[POOL, now - 10n]]) });
    };
    const a = await mk(10n, "50000");
    const b = await mk(99n, "61234"); // wallet moved since, pool grew, same verdict
    expect(b.holdings[0]!.proof!.nowOnChain).not.toBe(a.holdings[0]!.proof!.nowOnChain);
    expect(b.fingerprint.root).toBe(a.fingerprint.root);
    const c = await mk(10n, "500"); // thin pool: the verdict changes, so the fingerprint must too
    expect(c.fingerprint.root).not.toBe(a.fingerprint.root);
  });
});
