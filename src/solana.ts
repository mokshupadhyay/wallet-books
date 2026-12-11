import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { NATIVE_SOL, type LedgerEntry } from "./types.js";

// Minimal shape of getTransaction (jsonParsed, maxSupportedTransactionVersion 0) that we read.
export interface ParsedTx {
  slot: number;
  blockTime: number | null;
  transaction: { signatures: string[]; message: { accountKeys: Array<string | { pubkey: string }> } };
  meta: {
    err: unknown;
    preBalances: number[];
    postBalances: number[];
    preTokenBalances?: TokenBalance[];
    postTokenBalances?: TokenBalance[];
  } | null;
}
interface TokenBalance {
  accountIndex: number;
  mint: string;
  owner?: string;
  uiTokenAmount: { amount: string; decimals: number };
}

/** A signature is letters and digits only (base58): it becomes a file name, so no path characters may get through. */
const SAFE_SIGNATURE = /^[A-Za-z0-9]{1,100}$/;
const big = (v: string | number | undefined, what: string): bigint => {
  if (v === undefined || !/^\d{1,40}$/.test(String(v))) throw new Error(`unexpected ${what} from the RPC node`);
  return BigInt(v);
};

const keyOf = (k: string | { pubkey: string }): string => (typeof k === "string" ? k : k.pubkey);

/** Balance changes of `wallet` in one transaction: SOL (lamports, fee included) plus each token it owns. */
export function parseTransaction(tx: ParsedTx, wallet: string): LedgerEntry[] {
  if (!tx.meta || tx.blockTime === null) return [];
  const signature = tx.transaction.signatures[0];
  if (!signature) return [];
  const base = { signature, slot: tx.slot, time: tx.blockTime };
  const out: LedgerEntry[] = [];

  const idx = tx.transaction.message.accountKeys.map(keyOf).indexOf(wallet);
  if (idx >= 0) {
    const delta = BigInt(tx.meta.postBalances[idx] ?? 0) - BigInt(tx.meta.preBalances[idx] ?? 0);
    if (delta !== 0n) out.push({ ...base, mint: NATIVE_SOL, delta, decimals: 9, post: BigInt(tx.meta.postBalances[idx] ?? 0) });
  }

  const sums = new Map<string, { delta: bigint; decimals: number; post: bigint }>();
  const add = (list: TokenBalance[] | undefined, sign: 1n | -1n) => {
    for (const b of list ?? []) {
      if (b.owner !== wallet) continue;
      if (!Number.isInteger(b.uiTokenAmount.decimals) || b.uiTokenAmount.decimals < 0 || b.uiTokenAmount.decimals > 30) throw new Error("unexpected token decimals from the RPC node");
      const cur = sums.get(b.mint) ?? { delta: 0n, decimals: b.uiTokenAmount.decimals, post: 0n };
      const amount = big(b.uiTokenAmount.amount, "token amount");
      cur.delta += sign * amount;
      if (sign === 1n) cur.post += amount;
      sums.set(b.mint, cur);
    }
  };
  add(tx.meta.postTokenBalances, 1n);
  add(tx.meta.preTokenBalances, -1n);
  for (const [mint, { delta, decimals, post }] of [...sums].sort(([a], [b]) => a.localeCompare(b))) {
    if (delta !== 0n) out.push({ ...base, mint, delta, decimals, post });
  }
  return out;
}

export interface RpcOptions {
  url: string;
  fetchImpl?: typeof fetch;
  maxAttempts?: number;
  sleep?: (ms: number) => Promise<void>;
  /** Parsed transactions are kept here (a transaction never changes), so a rerun resumes instead of starting over. */
  cacheDir?: string;
  /** Parallel getTransaction readers. The public RPC rate-limits hard, so the default is low. */
  concurrency?: number;
}

async function rpc<T>(o: RpcOptions, method: string, params: unknown[]): Promise<T> {
  const f = o.fetchImpl ?? fetch;
  const sleep = o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  const max = o.maxAttempts ?? 8;
  for (let attempt = 1; ; attempt++) {
    const res = await f(o.url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
    // Public RPC rate-limits with 429; back off and retry. Other 4xx are permanent.
    if (res.status === 429 || res.status >= 500) {
      if (attempt >= max) throw new Error(`${method}: HTTP ${res.status} after ${attempt} attempts`);
      const wait = Math.min(20_000, 500 * 2 ** attempt) + Math.floor(Math.random() * 300);
      await sleep(wait);
      continue;
    }
    if (!res.ok) throw new Error(`${method}: HTTP ${res.status}`);
    const body = (await res.json()) as { result?: T; error?: { message: string } };
    if (body.error) throw new Error(`${method}: ${body.error.message}`);
    return body.result as T;
  }
}

export interface FetchResult {
  entries: LedgerEntry[];
  signaturesSeen: number;
  truncated: boolean; // true when the wallet has more history than maxTransactions
}

/** Read the newest `maxTransactions` transactions of a wallet. Says so when history was cut short. */
export async function fetchLedger(
  wallet: string,
  o: RpcOptions & { maxTransactions?: number; onProgress?: (done: number, total: number) => void },
): Promise<FetchResult> {
  const limit = o.maxTransactions ?? 300;
  const sigs: string[] = [];
  let before: string | undefined;
  let truncated = false;
  while (sigs.length < limit) {
    const page = await rpc<Array<{ signature: string }>>(o, "getSignaturesForAddress", [
      wallet,
      { limit: Math.min(1000, limit - sigs.length), ...(before ? { before } : {}) },
    ]);
    if (page.length === 0) break;
    for (const s of page) sigs.push(s.signature);
    before = page[page.length - 1]?.signature;
    if (page.length < Math.min(1000, limit - (sigs.length - page.length))) break;
    if (sigs.length >= limit) truncated = true;
  }
  const entries: LedgerEntry[] = [];
  let done = 0;
  const sleep = o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  const readOne = async (sig: string) => {
    if (!SAFE_SIGNATURE.test(sig)) throw new Error("the RPC node returned a transaction signature with unexpected characters");
    const file = o.cacheDir ? join(o.cacheDir, `${sig}.json`) : undefined;
    let tx: ParsedTx | null = null;
    if (file && existsSync(file)) {
      const cached = JSON.parse(readFileSync(file, "utf8")) as ParsedTx | null;
      // A cache file is only trusted if it really is that transaction; anything else is read again from the node.
      if (cached && cached.transaction?.signatures?.[0] === sig) tx = cached;
    }
    if (!tx) {
      tx = await rpc<ParsedTx | null>(o, "getTransaction", [sig, { encoding: "jsonParsed", maxSupportedTransactionVersion: 0 }]);
      // A node that no longer has the transaction must stop the run: dropping it would leave a hole in the ledger. Nothing is cached.
      if (!tx || tx.transaction?.signatures?.[0] !== sig) throw new Error(`getTransaction: the node has no usable copy of ${sig.slice(0, 12)}... (history pruned or node behind). Set SOLANA_RPC_URL to a node with full history.`);
      if (file) {
        mkdirSync(o.cacheDir!, { recursive: true });
        writeFileSync(file, JSON.stringify(tx));
      }
    }
    entries.push(...parseTransaction(tx, wallet));
    o.onProgress?.(++done, sigs.length);
  };
  // One stubborn rate limit must not end the run: park the transaction, cool down, try again. A ledger with a hole in it is never returned.
  const parked: string[] = [];
  const queue = [...sigs];
  const worker = async () => {
    for (let sig = queue.shift(); sig !== undefined; sig = queue.shift()) {
      try { await readOne(sig); } catch (e) { if (!/HTTP (429|5\d\d)/.test((e as Error).message)) throw e; parked.push(sig); }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, o.concurrency ?? 2) }, () => worker()));
  for (let round = 1; parked.length > 0; round++) {
    if (round > 4) throw new Error(`getTransaction: ${parked.length} transactions still rate-limited after cooling down. Run again (finished ones are cached) or set SOLANA_RPC_URL to a faster node.`);
    await sleep(30_000);
    for (const sig of parked.splice(0)) {
      try { await readOne(sig); } catch (e) { if (!/HTTP (429|5\d\d)/.test((e as Error).message)) throw e; parked.push(sig); }
    }
  }
  entries.sort((a, b) => a.time - b.time || a.slot - b.slot || a.signature.localeCompare(b.signature) || a.mint.localeCompare(b.mint));
  return { entries, signaturesSeen: sigs.length, truncated };
}

export const TOKEN_PROGRAMS = ["TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"];

export interface CurrentBalances {
  sol: { balance: bigint; slot: number };
  tokens: Map<string, { balance: bigint; decimals: number }>;
  tokenSlot: number; // the slot the token balances were read at (the older of the two programs)
}

interface ParsedAccounts {
  context: { slot: number };
  value: Array<{ account: { data: { parsed: { info: { mint: string; tokenAmount: { amount: string; decimals: number } } } } } }>;
}

/** What the wallet holds right now, from the chain itself. Balances at an earlier date are worked out from these, not from a partial history. */
export async function fetchCurrentBalances(wallet: string, o: RpcOptions): Promise<CurrentBalances> {
  const sol = await rpc<{ context: { slot: number }; value: number }>(o, "getBalance", [wallet]);
  const tokens = new Map<string, { balance: bigint; decimals: number }>();
  let tokenSlot = Number.POSITIVE_INFINITY;
  for (const programId of TOKEN_PROGRAMS) {
    const r = await rpc<ParsedAccounts>(o, "getTokenAccountsByOwner", [wallet, { programId }, { encoding: "jsonParsed" }]);
    tokenSlot = Math.min(tokenSlot, r.context.slot);
    for (const a of r.value) {
      const { mint, tokenAmount } = a.account.data.parsed.info;
      const cur = tokens.get(mint) ?? { balance: 0n, decimals: tokenAmount.decimals };
      cur.balance += BigInt(tokenAmount.amount);
      tokens.set(mint, cur);
    }
  }
  return { sol: { balance: BigInt(sol.value), slot: sol.context.slot }, tokens, tokenSlot };
}
