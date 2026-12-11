export const NATIVE_SOL = "SOL";

/** One balance change of the wallet in one transaction. delta is raw units (lamports for SOL). */
export interface LedgerEntry {
  signature: string;
  slot: number;
  time: number; // unix seconds
  mint: string; // token mint address, or "SOL"
  delta: bigint;
  decimals: number;
  /** The wallet's balance of this mint right after the transaction, as the chain reported it. Used to check the ledger has no hole. */
  post?: bigint;
}

export type PriceSourceKind = "coin" | "pool";

/** A USD price with the evidence a reader needs to decide whether to trust it. */
export interface PricePoint {
  mint: string;
  time: number; // unix seconds the price is for (start of the candle/day)
  priceUsd: bigint; // scaled by 1e12 per whole token
  source: PriceSourceKind;
  endpoint: string; // exact Coingecko path used, without the key
  poolAddress?: string;
  liquidityUsd?: number; // pool reserve in USD when source is a pool
  dayHigh?: number;
  dayLow?: number;
  /** Which number of the source was used: a chart point, or the open or close of a daily candle. */
  basis?: "point" | "day-open" | "day-close";
}

/** Looks up the price of a mint at a time. Returns undefined when nothing was found. */
export type PriceLookup = (mint: string, time: number) => PricePoint | undefined;

export type FlagCode =
  | "NO_PRICE"
  | "THIN_LIQUIDITY"
  | "STALE_PRICE"
  | "PRICE_SPIKE"
  | "DUST"
  | "LARGE_VS_POOL"
  | "INCOMPLETE_HISTORY";

export interface Flag {
  code: FlagCode;
  detail: string;
  /** Flags that make the price untrustworthy; DUST and INCOMPLETE_HISTORY are information only. */
  blocksTrust: boolean;
}

export interface Holding {
  mint: string;
  symbol?: string;
  decimals: number;
  balance: bigint;
  price?: PricePoint;
  valueUsd?: bigint; // scaled 1e12
  flags: Flag[];
  trusted: boolean;
}

export interface Valuation {
  asOf: number;
  holdings: Holding[];
  totalAllUsd: bigint;
  totalTrustedUsd: bigint;
  unpricedCount: number;
}

export interface PnL {
  realizedUsd: bigint; // from disposals whose cost and proceeds are both priced
  realizedDisposals: number;
  unknownBasisDisposals: number; // disposals that could not be priced
  shortfallMints: string[]; // sold more than the history shows was acquired
  openLots: number;
  unrealizedUsd: bigint; // open lots with a known cost and a current price
  unrealizedUnpriced: number; // open lots left out for lack of a cost or a price
}
