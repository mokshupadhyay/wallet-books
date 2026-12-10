import { pow10, USD_SCALE } from "./money.js";
import type { Flag, PricePoint } from "./types.js";

export interface FlagOptions {
  minLiquidityUsd: number; // below this a pool price can be moved by one trade
  maxPriceAgeSec: number; // price older than this at the as-of date is stale
  spikeRatio: number; // day high / day low above this means the day price is unreliable
  dustUsd: bigint; // scaled USD; below this the holding is noise
}

export const DEFAULT_FLAG_OPTIONS: FlagOptions = {
  minLiquidityUsd: 10_000,
  maxPriceAgeSec: 2 * 86_400,
  spikeRatio: 3,
  dustUsd: pow10(USD_SCALE), // $1
};

export function flagsFor(
  input: { balance: bigint; price?: PricePoint; valueUsd?: bigint; asOf: number },
  opts: FlagOptions = DEFAULT_FLAG_OPTIONS,
): Flag[] {
  const flags: Flag[] = [];
  const { price, valueUsd, asOf } = input;
  if (input.balance < 0n) {
    flags.push({
      code: "INCOMPLETE_HISTORY",
      detail: "Balance is negative: the wallet history read here starts after earlier acquisitions.",
      blocksTrust: false,
    });
  }
  if (!price) {
    flags.push({ code: "NO_PRICE", detail: "Coingecko returned no price for this token.", blocksTrust: true });
    return flags;
  }
  if (price.source === "pool" && (price.liquidityUsd === undefined || price.liquidityUsd < opts.minLiquidityUsd)) {
    const have = price.liquidityUsd === undefined ? "unknown" : `$${Math.round(price.liquidityUsd).toLocaleString("en-US")}`;
    flags.push({
      code: "THIN_LIQUIDITY",
      detail: `Priced from a pool with ${have} liquidity (limit $${opts.minLiquidityUsd.toLocaleString("en-US")}).`,
      blocksTrust: true,
    });
  }
  const age = Math.abs(asOf - price.time);
  if (age > opts.maxPriceAgeSec) {
    flags.push({
      code: "STALE_PRICE",
      detail: `Nearest price is ${Math.round(age / 86_400)} days from the requested date.`,
      blocksTrust: true,
    });
  }
  if (price.dayHigh !== undefined && price.dayLow !== undefined && price.dayLow > 0 && price.dayHigh / price.dayLow > opts.spikeRatio) {
    flags.push({
      code: "PRICE_SPIKE",
      detail: `Price moved ${(price.dayHigh / price.dayLow).toFixed(1)}x within the day, so one daily price is not reliable.`,
      blocksTrust: true,
    });
  }
  if (valueUsd !== undefined && valueUsd < opts.dustUsd && valueUsd >= 0n) {
    flags.push({ code: "DUST", detail: "Worth under $1.", blocksTrust: false });
  }
  return flags;
}
