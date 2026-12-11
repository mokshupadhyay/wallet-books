import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { computePnL, valueWallet } from "../src/books.js";
import { Coingecko } from "../src/coingecko.js";
import { buildPricing } from "../src/pricing.js";
import { buildReport, endOfDayUtc } from "../src/report.js";
import type { LedgerEntry } from "../src/types.js";

const KEY = "CG-SECRETKEY-1234567890";
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers });
const noSleep = async () => {};
const DAY = 86_400;
const asOf = endOfDayUtc("2026-12-05");

function fake(routes: Record<string, (url: URL) => Response>) {
  const seen: Array<{ url: string; headers: Record<string, string> }> = [];
  const impl = (async (input: string | URL | Request, init?: RequestInit) => {
    const u = new URL(String(input));
    seen.push({ url: String(input), headers: (init?.headers ?? {}) as Record<string, string> });
    const h = routes[u.pathname];
    return h ? h(u) : json({}, 404);
  }) as typeof fetch;
  return { impl, seen };
}

describe("Coingecko client", () => {
  it("sends the key only in a header, caches to disk, and never writes the key anywhere else", async () => {
    const dir = mkdtempSync(join(tmpdir(), "cg-"));
    const f = fake({ "/api/v3/ping": () => json({ ok: 1 }) });
    const cg = new Coingecko({ apiKey: KEY, fetchImpl: f.impl, cacheDir: dir, sleep: noSleep });
    expect(await cg.get("/ping")).toEqual({ ok: 1 });
    expect(await cg.get("/ping")).toEqual({ ok: 1 });
    expect(cg.calls).toEqual({ network: 1, cached: 1 });
    expect(f.seen[0]!.url).not.toContain(KEY);
    expect(f.seen[0]!.headers["x-cg-pro-api-key"]).toBe(KEY);
    for (const file of readdirSync(dir)) expect(readFileSync(join(dir, file), "utf8")).not.toContain(KEY);
  });
  it("retries on 429 honouring Retry-After, treats 404 as 'not found', and never puts the key in an error", async () => {
    let n = 0; const waits: number[] = [];
    const f = fake({
      "/api/v3/slow": () => (++n < 3 ? json({}, 429, { "retry-after": "2" }) : json({ done: true })),
      "/api/v3/denied": () => json({}, 401),
    });
    const cg = new Coingecko({ apiKey: KEY, fetchImpl: f.impl, sleep: async (ms) => { waits.push(ms); } });
    expect(await cg.get("/slow")).toEqual({ done: true });
    expect(waits).toEqual([2000, 2000]);
    expect(await cg.get("/missing")).toBeUndefined();
    await expect(cg.get("/denied")).rejects.toThrow(/key was rejected/);
    await cg.get("/denied").catch((e: Error) => expect(e.message).not.toContain(KEY));
  });
  it("refuses an empty key", () => { expect(() => new Coingecko({ apiKey: "" })).toThrow(/empty/); });
});

const SOL = "SOL", LISTED = "ListedMint1111111111111111111111111111111111", THIN = "ThinPoolMint111111111111111111111111111111111", GHOST = "NoPriceMint11111111111111111111111111111111";
const entry = (mint: string, delta: bigint, decimals: number, time: number): LedgerEntry => ({ signature: `s${mint.slice(0, 4)}${time}`, slot: time, time, mint, delta, decimals });
const ledger = [entry(SOL, 2_000_000_000n, 9, asOf - 3 * DAY), entry(LISTED, 5_000_000n, 6, asOf - 3 * DAY), entry(THIN, 1_000_000_000n, 9, asOf - 3 * DAY), entry(GHOST, 7n, 0, asOf - 3 * DAY)];

function market() {
  const day = Math.floor(asOf / DAY) * DAY;
  return fake({
    "/api/v3/coins/solana": () => json({ symbol: "sol" }),
    "/api/v3/coins/solana/market_chart/range": () => json({ prices: [[(day - DAY) * 1000, 150], [day * 1000, 160]] }),
    [`/api/v3/coins/solana/contract/${LISTED}`]: () => json({ symbol: "usdc" }),
    [`/api/v3/coins/solana/contract/${LISTED}/market_chart/range`]: () => json({ prices: [[day * 1000, 1]] }),
    [`/api/v3/onchain/networks/solana/tokens/${THIN}/pools`]: () => json({ data: [{ attributes: { address: "PoolSmall", reserve_in_usd: "500", name: "FROG / SOL" } }, { attributes: { address: "PoolBig", reserve_in_usd: "1800.5", name: "FROG / SOL" } }] }),
    [`/api/v3/onchain/networks/solana/tokens/${THIN}/ohlcv/day`]: () => json({ data: { attributes: { ohlcv_list: [[day, 0.001, 0.004, 0.001, 0.002, 10]] } } }),
  });
}

describe("pricing and the report", () => {
  it("prices a listed coin, falls back to the most liquid pool, and leaves an unknown token unpriced", async () => {
    const cg = new Coingecko({ apiKey: KEY, fetchImpl: market().impl, sleep: noSleep });
    const p = await buildPricing(cg, ledger, asOf);
    expect(p.priced).toBe(3);
    expect(p.unpriced).toEqual([GHOST]);
    expect(p.symbols.get(LISTED)).toBe("USDC");
    expect(p.symbols.get(THIN)).toBe("FROG");
    const frog = p.lookup(THIN, asOf)!;
    expect(frog.source).toBe("pool");
    expect(frog.poolAddress).toBe("PoolBig");
    expect(frog.liquidityUsd).toBe(1800.5);
    expect(p.lookup(GHOST, asOf)).toBeUndefined();
  });

  it("builds a report in the viewer's shape: trusted total excludes thin, spiking and unpriced tokens", async () => {
    const cg = new Coingecko({ apiKey: KEY, fetchImpl: market().impl, sleep: noSleep });
    const p = await buildPricing(cg, ledger, asOf);
    const v = valueWallet(ledger, asOf, p.lookup, p.symbols);
    const r = buildReport({ wallet: "W", asOfDate: "2026-12-05", asOf, transactionsRead: 4, truncated: false, valuation: v, pnl: computePnL(ledger, asOf, p.lookup) });
    const sample = JSON.parse(readFileSync(join(import.meta.dirname, "../../wallet-books-ui/sample-report.json"), "utf8"));
    // The viewer reads every key of the sample; the report may carry more (ledger, proofs), never fewer.
    for (const k of Object.keys(sample)) expect(Object.keys(r)).toContain(k);
    for (const k of Object.keys(sample.holdings[0])) expect(Object.keys(r.holdings[0]!)).toContain(k);
    expect(r.attribution).toBe("Powered by Coingecko API");
    // SOL 2 x 160 = 320.00, USDC 5 x 1 = 5.00, FROG 1 x 0.002 = 0.00 (too small to show). Trusted: SOL + USDC. Thin pool and spike block FROG.
    expect(r.totals).toEqual({ allUsd: "325.00", trustedUsd: "325.00", unpricedCount: 1 });
    const frog = r.holdings.find((h) => h.symbol === "FROG")!;
    expect(frog.trusted).toBe(false);
    expect(frog.flags.map((f) => f.code).sort()).toEqual(["DUST", "PRICE_SPIKE", "THIN_LIQUIDITY"]);
    expect(frog.priceUsd).toBe("0.002");
    expect(r.holdings.find((h) => h.mint === GHOST)!.flags[0]!.code).toBe("NO_PRICE");
    for (const h of r.holdings) for (const x of [h.balance, h.priceUsd, h.valueUsd]) expect(x === null || /^-?\d+(\.\d+)?$/.test(x)).toBe(true);
    expect(r.fingerprint.lineCount).toBe(4);
    expect(r.fingerprint.root).toMatch(/^[0-9a-f]{64}$/);
  });

  it("the report fingerprint changes when any holding changes", async () => {
    const cg = new Coingecko({ apiKey: KEY, fetchImpl: market().impl, sleep: noSleep });
    const p = await buildPricing(cg, ledger, asOf);
    const mk = (l: LedgerEntry[]) => buildReport({ wallet: "W", asOfDate: "2026-12-05", asOf, transactionsRead: 4, truncated: false, valuation: valueWallet(l, asOf, p.lookup, p.symbols), pnl: computePnL(l, asOf, p.lookup) }).fingerprint.root;
    expect(mk(ledger)).toBe(mk(ledger));
    expect(mk([...ledger, entry(LISTED, 1n, 6, asOf - DAY)])).not.toBe(mk(ledger));
  });

  it("endOfDayUtc accepts real dates only", () => {
    expect(endOfDayUtc("2026-12-05")).toBe(Date.UTC(2026, 11, 5, 23, 59, 59) / 1000);
    expect(() => endOfDayUtc("2026-02-30")).toThrow(/not a real date/);
    expect(() => endOfDayUtc("5 Dec")).toThrow(/look like/);
  });
});
