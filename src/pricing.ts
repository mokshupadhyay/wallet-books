import { decimalToScaled } from "./money.js";
import type { Coingecko } from "./coingecko.js";
import { NATIVE_SOL, type LedgerEntry, type PriceLookup, type PricePoint, type PriceSourceKind } from "./types.js";

interface Point { t: number; price: number; open?: number; high?: number; low?: number }
export interface Series { source: PriceSourceKind; endpoint: string; poolAddress?: string; liquidityUsd?: number; points: Point[] }

// Response shapes as documented by Coingecko. Anything missing is treated as "no price", never guessed.
interface CoinInfo { symbol?: string }
interface Chart { prices?: Array<[number, number]> }
interface PoolsResp { data?: Array<{ attributes?: { address?: string; reserve_in_usd?: string | null; name?: string } }> }
interface OhlcvResp { data?: { attributes?: { ohlcv_list?: Array<[number, number, number, number, number, number]> } } }

const DAY = 86_400;
// A price must survive the 1e12 scaling with under 1% error (so at least 1e-10) and stay far below what toFixed can write (1e21).
const ok = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n >= 1e-10 && n < 1e15;
const MINT = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

async function coinSeries(cg: Coingecko, mint: string, from: number, to: number): Promise<{ series?: Series; symbol?: string }> {
  const native = mint === NATIVE_SOL;
  if (!native && !MINT.test(mint)) return {}; // mints come from the RPC node: never put anything else into a request path
  const infoPath = native ? "/coins/solana" : `/coins/solana/contract/${mint}`;
  const info = await cg.get<CoinInfo>(infoPath, native ? { localization: "false", tickers: "false", market_data: "false", community_data: "false", developer_data: "false" } : {});
  if (!info) return {};
  const chartPath = native ? "/coins/solana/market_chart/range" : `/coins/solana/contract/${mint}/market_chart/range`;
  const chart = await cg.get<Chart>(chartPath, { vs_currency: "usd", from, to });
  const points = (chart?.prices ?? []).filter(([, p]) => ok(p)).map(([ms, p]) => ({ t: Math.floor(ms / 1000), price: p }));
  const symbol = info.symbol ? info.symbol.toUpperCase() : undefined;
  return { ...(symbol ? { symbol } : {}), ...(points.length ? { series: { source: "coin" as const, endpoint: chartPath, points } } : {}) };
}

async function poolSeries(cg: Coingecko, mint: string, asOf: number): Promise<{ series?: Series; symbol?: string }> {
  if (!MINT.test(mint)) return {};
  const poolsPath = `/onchain/networks/solana/tokens/${mint}/pools`;
  const pools = await cg.get<PoolsResp>(poolsPath, { page: 1 });
  const listed = (pools?.data ?? []).map((p) => p.attributes).filter((a): a is NonNullable<typeof a> => !!a?.address);
  if (!listed.length) return {};
  // The OHLCV endpoint uses the most liquid pool, so report that pool's liquidity.
  const best = [...listed].sort((a, b) => Number(b.reserve_in_usd ?? 0) - Number(a.reserve_in_usd ?? 0))[0]!;
  const path = `/onchain/networks/solana/tokens/${mint}/ohlcv/day`;
  const res = await cg.get<OhlcvResp>(path, { limit: 120, before_timestamp: asOf + 1, currency: "usd" });
  const points = (res?.data?.attributes?.ohlcv_list ?? []).filter((c) => ok(c[4]) && ok(c[2]) && ok(c[3])).map((c) => ({ t: c[0], price: c[4], ...(ok(c[1]) ? { open: c[1] } : {}), high: c[2], low: c[3] }));
  if (!points.length) return {};
  const reserve = Number(best.reserve_in_usd);
  const symbol = best.name?.split("/")[0]?.trim().toUpperCase();
  return {
    ...(symbol ? { symbol } : {}),
    series: { source: "pool", endpoint: path, ...(best.address ? { poolAddress: best.address } : {}), ...(Number.isFinite(reserve) ? { liquidityUsd: reserve } : {}), points },
  };
}

export interface PricingResult { lookup: PriceLookup; symbols: Map<string, string>; priced: number; unpriced: string[] }

/** Fetch price history for every mint in the ledger (listed coin first, then the most liquid pool), then answer lookups from memory. */
export async function buildPricing(
  cg: Coingecko,
  entries: readonly LedgerEntry[],
  asOf: number,
  onProgress?: (done: number, total: number) => void,
): Promise<PricingResult> {
  const mints = [...new Set(entries.map((e) => e.mint))].sort();
  const first = entries.length ? Math.min(...entries.map((e) => e.time)) : asOf;
  const from = Math.max(0, first - 2 * DAY);
  const to = asOf + DAY;
  const series = new Map<string, Series>();
  const symbols = new Map<string, string>();
  let done = 0;
  const queue = [...mints];
  const worker = async () => {
    for (let m = queue.shift(); m !== undefined; m = queue.shift()) {
      let r = await coinSeries(cg, m, from, to);
      if (!r.series) {
        const p = await poolSeries(cg, m, asOf);
        r = { ...(r.symbol ? { symbol: r.symbol } : {}), ...p, ...(p.symbol ? {} : r.symbol ? { symbol: r.symbol } : {}) };
      }
      if (r.symbol) symbols.set(m, r.symbol);
      if (r.series) series.set(m, r.series);
      onProgress?.(++done, mints.length);
    }
  };
  await Promise.all([worker(), worker(), worker()]);

  // The price known at `time`: the latest point at or before it. A later point would be knowledge from the future
  // (a statement for 5 Dec must not use the 6 Dec price). A daily candle only has its close once the day is over.
  const lookup: PriceLookup = (mint, time) => {
    const s = series.get(mint);
    if (!s) return undefined;
    let best: Point | undefined;
    for (const p of s.points) if (p.t <= time && (!best || p.t > best.t)) best = p;
    if (!best) return undefined;
    let { high, low } = best;
    let price = best.price;
    let basis: PricePoint["basis"] = "point";
    if (s.source === "coin") {
      // A coin chart has no candles: take the range of the points that fall on the same UTC day.
      const day = Math.floor(best.t / DAY);
      const same = s.points.filter((p) => Math.floor(p.t / DAY) === day).map((p) => p.price);
      high = Math.max(...same);
      low = Math.min(...same);
    } else {
      const over = time >= best.t + DAY - 1;
      if (!over && best.open !== undefined) price = best.open;
      basis = over || best.open === undefined ? "day-close" : "day-open";
    }
    return {
      mint,
      time: best.t,
      priceUsd: decimalToScaled(price),
      source: s.source,
      endpoint: s.endpoint,
      basis,
      ...(s.poolAddress ? { poolAddress: s.poolAddress } : {}),
      ...(s.liquidityUsd !== undefined ? { liquidityUsd: s.liquidityUsd } : {}),
      ...(high !== undefined ? { dayHigh: high } : {}),
      ...(low !== undefined ? { dayLow: low } : {}),
    } satisfies PricePoint;
  };
  const unpriced = mints.filter((m) => !series.has(m));
  return { lookup, symbols, priced: series.size, unpriced };
}
