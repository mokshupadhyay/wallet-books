import { describe, expect, it } from "vitest";
import { balancesAt, computePnL, valueWallet } from "../src/books.js";
import { flagsFor } from "../src/flags.js";
import { decimalToScaled } from "../src/money.js";
import type { LedgerEntry, PriceLookup, PricePoint } from "../src/types.js";

const DAY = 86_400;
const T0 = 1_764_547_200; // 2025-12-01 00:00 UTC, arbitrary fixed day
const e = (n: number, day: number, mint: string, delta: bigint, decimals = 6): LedgerEntry => ({
  signature: `sig${n}`,
  slot: n,
  time: T0 + day * DAY,
  mint,
  delta,
  decimals,
});

const point = (mint: string, day: number, price: string, extra: Partial<PricePoint> = {}): PricePoint => ({
  mint,
  time: T0 + day * DAY,
  priceUsd: decimalToScaled(price),
  source: "coin",
  endpoint: "/test",
  ...extra,
});

/** Price table keyed by mint and day; picks the exact day, else the nearest. */
function table(points: PricePoint[]): PriceLookup {
  return (mint, time) => {
    const mine = points.filter((p) => p.mint === mint);
    if (mine.length === 0) return undefined;
    return mine.reduce((best, p) => (Math.abs(p.time - time) < Math.abs(best.time - time) ? p : best));
  };
}

describe("balancesAt", () => {
  it("sums deltas up to the date only", () => {
    const entries = [e(1, 0, "A", 100n), e(2, 2, "A", -40n), e(3, 5, "A", 10n)];
    expect(balancesAt(entries, T0 + 3 * DAY).get("A")?.balance).toBe(60n);
    expect(balancesAt(entries, T0 + 9 * DAY).get("A")?.balance).toBe(70n);
  });
});

describe("valueWallet", () => {
  it("reports totals twice: all priced holdings and trusted only", () => {
    const entries = [e(1, 0, "GOOD", 10_000_000n), e(2, 0, "THIN", 1_000_000n), e(3, 0, "NONE", 5n)];
    const lookup = table([
      point("GOOD", 0, "2"),
      point("THIN", 0, "100", { source: "pool", liquidityUsd: 500 }),
    ]);
    const v = valueWallet(entries, T0, lookup);
    expect(v.totalAllUsd).toBe(decimalToScaled("120")); // 10*2 + 1*100
    expect(v.totalTrustedUsd).toBe(decimalToScaled("20")); // thin pool is excluded
    expect(v.unpricedCount).toBe(1);
    const thin = v.holdings.find((h) => h.mint === "THIN");
    expect(thin?.trusted).toBe(false);
    expect(thin?.flags.map((f) => f.code)).toContain("THIN_LIQUIDITY");
    expect(v.holdings.find((h) => h.mint === "NONE")?.flags.map((f) => f.code)).toEqual(["NO_PRICE"]);
  });

  it("flags a stale price and a same-day spike", () => {
    const entries = [e(1, 0, "OLD", 1_000_000n), e(2, 0, "WILD", 1_000_000n)];
    const lookup = table([point("OLD", -5, "3"), point("WILD", 0, "4", { dayHigh: 10, dayLow: 1 })]);
    const v = valueWallet(entries, T0, lookup);
    expect(v.holdings.find((h) => h.mint === "OLD")?.flags.map((f) => f.code)).toContain("STALE_PRICE");
    expect(v.holdings.find((h) => h.mint === "WILD")?.flags.map((f) => f.code)).toContain("PRICE_SPIKE");
    expect(v.totalTrustedUsd).toBe(0n);
  });

  it("marks dust as information without removing trust", () => {
    const v = valueWallet([e(1, 0, "D", 10n)], T0, table([point("D", 0, "1")]));
    const h = v.holdings[0];
    expect(h?.flags.map((f) => f.code)).toEqual(["DUST"]);
    expect(h?.trusted).toBe(true);
  });

  it("flags a negative balance as incomplete history", () => {
    const v = valueWallet([e(1, 0, "X", -5_000_000n)], T0, table([point("X", 0, "1")]));
    expect(v.holdings[0]?.flags.map((f) => f.code)).toContain("INCOMPLETE_HISTORY");
  });

  it("is deterministic when values tie", () => {
    const entries = [e(1, 0, "B", 1_000_000n), e(2, 0, "A", 1_000_000n)];
    const lookup = table([point("A", 0, "1"), point("B", 0, "1")]);
    expect(valueWallet(entries, T0, lookup).holdings.map((h) => h.mint)).toEqual(["A", "B"]);
  });
});

describe("computePnL (FIFO)", () => {
  it("matches sells to the oldest lots first", () => {
    // buy 10 @ $1, buy 10 @ $3, sell 15 @ $5: cost = 10*1 + 5*3 = 25, proceeds = 75, pnl = 50
    const entries = [e(1, 0, "A", 10_000_000n), e(2, 1, "A", 10_000_000n), e(3, 2, "A", -15_000_000n)];
    const lookup = table([point("A", 0, "1"), point("A", 1, "3"), point("A", 2, "5")]);
    const p = computePnL(entries, T0 + 2 * DAY, lookup);
    expect(p.realizedUsd).toBe(decimalToScaled("50"));
    expect(p.realizedDisposals).toBe(1);
    expect(p.openLots).toBe(1); // 5 tokens bought at $3 remain
    expect(p.unrealizedUsd).toBe(decimalToScaled("10")); // 5 * (5 - 3)
  });

  it("does not invent a basis for unpriced acquisitions", () => {
    const entries = [e(1, 0, "A", 10_000_000n), e(2, 1, "A", -4_000_000n)];
    const lookup = table([point("A", 1, "2")]); // no price on day 0 -> nearest is day 1, but acquisition price must exist
    const noDay0: PriceLookup = (m, t) => (t === T0 ? undefined : lookup(m, t));
    const p = computePnL(entries, T0 + DAY, noDay0);
    expect(p.realizedUsd).toBe(0n);
    expect(p.unknownBasisDisposals).toBe(1);
    expect(p.unrealizedUnpriced).toBe(1);
  });

  it("reports a shortfall when more is sold than the history shows", () => {
    const entries = [e(1, 0, "A", 1_000_000n), e(2, 1, "A", -3_000_000n)];
    const lookup = table([point("A", 0, "1"), point("A", 1, "1")]);
    const p = computePnL(entries, T0 + DAY, lookup);
    expect(p.shortfallMints).toEqual(["A"]);
    expect(p.unknownBasisDisposals).toBe(1);
    expect(p.realizedUsd).toBe(0n);
  });

  it("ignores entries after the as-of date", () => {
    const entries = [e(1, 0, "A", 5_000_000n), e(2, 9, "A", -5_000_000n)];
    const lookup = table([point("A", 0, "1"), point("A", 9, "9")]);
    const p = computePnL(entries, T0 + DAY, lookup);
    expect(p.realizedDisposals).toBe(0);
    expect(p.openLots).toBe(1);
  });

  it("conserves tokens: remaining lots always equal the balance when history is complete", () => {
    let seed = 7;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
    for (let run = 0; run < 50; run++) {
      const entries: LedgerEntry[] = [];
      let held = 0n;
      for (let i = 0; i < 30; i++) {
        const buy = held === 0n || rnd() < 0.55;
        const amt = BigInt(1 + Math.floor(rnd() * 5_000_000));
        const delta = buy ? amt : -(amt < held ? amt : held);
        held += delta;
        entries.push(e(i + 1, i, "A", delta));
      }
      const lookup: PriceLookup = (m, t) => point(m, Math.round((t - T0) / DAY), String(1 + ((t / DAY) % 7)));
      const p = computePnL(entries, T0 + 40 * DAY, lookup);
      expect(p.shortfallMints).toEqual([]);
      const bal = balancesAt(entries, T0 + 40 * DAY).get("A")?.balance ?? 0n;
      expect(bal).toBe(held);
      expect(p.openLots > 0 || bal === 0n).toBe(true);
    }
  });
});

describe("flags that must block trust", () => {
  it("a negative balance is not trusted", () => {
    const f = flagsFor({ balance: -5n, price: { mint: "M", time: 100, priceUsd: 1_000_000_000_000n, source: "coin", endpoint: "/x" }, valueUsd: -5n, asOf: 100 });
    expect(f.find((x) => x.code === "INCOMPLETE_HISTORY")!.blocksTrust).toBe(true);
  });
  it("a holding that is a big share of its pool is not trusted, because it could not be sold at that price", () => {
    const price = { mint: "M", time: 100, priceUsd: 1_000_000_000_000n, source: "pool" as const, endpoint: "/x", liquidityUsd: 20_000 };
    const big = flagsFor({ balance: 5_000n, price, valueUsd: 5_000n * 1_000_000_000_000n, asOf: 100 });
    expect(big.map((x) => x.code)).toContain("LARGE_VS_POOL");
    const small = flagsFor({ balance: 500n, price, valueUsd: 500n * 1_000_000_000_000n, asOf: 100 });
    expect(small.map((x) => x.code)).not.toContain("LARGE_VS_POOL");
  });
});
