import { describe, expect, it } from "vitest";
import { fetchLedger, parseTransaction, type ParsedTx } from "../src/solana.js";

const W = "WalletAAAA";
const tx = (over: Partial<ParsedTx> = {}): ParsedTx => ({
  slot: 100,
  blockTime: 1_764_547_200,
  transaction: { signatures: ["sigOne"], message: { accountKeys: [{ pubkey: "Other" }, { pubkey: W }] } },
  meta: {
    err: null,
    preBalances: [5_000_000_000, 2_000_000_000],
    postBalances: [4_000_000_000, 2_999_995_000],
    preTokenBalances: [
      { accountIndex: 3, mint: "MintX", owner: W, uiTokenAmount: { amount: "5000000", decimals: 6 } },
      { accountIndex: 4, mint: "MintX", owner: "Someone", uiTokenAmount: { amount: "9", decimals: 6 } },
    ],
    postTokenBalances: [
      { accountIndex: 3, mint: "MintX", owner: W, uiTokenAmount: { amount: "2000000", decimals: 6 } },
      { accountIndex: 5, mint: "MintY", owner: W, uiTokenAmount: { amount: "700", decimals: 2 } },
    ],
  },
  ...over,
});

describe("parseTransaction", () => {
  it("reads SOL and per-token deltas for the wallet only", () => {
    const out = parseTransaction(tx(), W);
    expect(out.map((e) => [e.mint, e.delta])).toEqual([
      ["SOL", 999_995_000n],
      ["MintX", -3_000_000n],
      ["MintY", 700n],
    ]);
    expect(out.every((e) => e.signature === "sigOne" && e.time === 1_764_547_200)).toBe(true);
  });
  it("accepts account keys given as plain strings", () => {
    const t = tx();
    t.transaction.message.accountKeys = ["Other", W];
    expect(parseTransaction(t, W)[0]?.mint).toBe("SOL");
  });
  it("skips transactions with no block time or no meta", () => {
    expect(parseTransaction(tx({ blockTime: null }), W)).toEqual([]);
    expect(parseTransaction(tx({ meta: null }), W)).toEqual([]);
  });
  it("ignores a wallet that is not in the transaction", () => {
    expect(parseTransaction(tx(), "Nobody")).toEqual([]);
  });
});

describe("fetchLedger", () => {
  const reply = (result: unknown, status = 200) => new Response(JSON.stringify({ result }), { status });

  it("retries on 429 with backoff and then succeeds", async () => {
    let calls = 0;
    const waits: number[] = [];
    const fetchImpl = (async (_u: string, init: { body: string }) => {
      const { method } = JSON.parse(init.body) as { method: string };
      if (method === "getSignaturesForAddress") {
        calls++;
        return calls < 3 ? new Response("", { status: 429 }) : reply([{ signature: "sigOne" }]);
      }
      return reply(tx());
    }) as unknown as typeof fetch;
    const r = await fetchLedger(W, { url: "x", fetchImpl, sleep: async (ms) => void waits.push(ms) });
    expect(calls).toBe(3);
    expect(waits).toHaveLength(2);
    expect(r.entries).toHaveLength(3);
    expect(r.truncated).toBe(false);
  });

  it("gives up after maxAttempts instead of looping forever", async () => {
    const fetchImpl = (async () => new Response("", { status: 429 })) as unknown as typeof fetch;
    await expect(fetchLedger(W, { url: "x", fetchImpl, maxAttempts: 2, sleep: async () => {} })).rejects.toThrow(/429/);
  });

  it("reports truncation when the wallet has more history than the limit", async () => {
    const fetchImpl = (async (_u: string, init: { body: string }) => {
      const { method, params } = JSON.parse(init.body) as { method: string; params: [string, { limit: number }] };
      if (method === "getSignaturesForAddress") {
        return reply(Array.from({ length: params[1].limit }, (_, i) => ({ signature: `s${i}` })));
      }
      return reply(tx({ transaction: { signatures: [params[0] as unknown as string], message: { accountKeys: [{ pubkey: "Other" }, { pubkey: W }] } } })); // a real node answers with the signature it was asked for
    }) as unknown as typeof fetch;
    const r = await fetchLedger(W, { url: "x", fetchImpl, maxTransactions: 5, sleep: async () => {} });
    expect(r.signaturesSeen).toBe(5);
    expect(r.truncated).toBe(true);
  });
});

import { existsSync, mkdtempSync as mkTmp, writeFileSync } from "node:fs";
import { tmpdir as tmpDir } from "node:os";
import { join as joinPath } from "node:path";
describe("resuming a read from the transaction cache", () => {
  it("a second run reads the transactions from disk and makes no getTransaction call", async () => {
    const W = "Wallet111111111111111111111111111111111111";
    const tx = { slot: 5, blockTime: 1000, transaction: { signatures: ["sigA"], message: { accountKeys: [W] } }, meta: { err: null, preBalances: [5], postBalances: [9] } };
    let txCalls = 0;
    const fetchImpl = (async (_u: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { method: string };
      if (body.method === "getTransaction") txCalls++;
      const result = body.method === "getSignaturesForAddress" ? [{ signature: "sigA" }] : tx;
      return new Response(JSON.stringify({ result }), { status: 200 });
    }) as typeof fetch;
    const cacheDir = mkTmp(joinPath(tmpDir(), "sol-"));
    const o = { url: "http://x", fetchImpl, cacheDir, sleep: async () => {} };
    const a = await fetchLedger(W, o);
    const b = await fetchLedger(W, o);
    expect(txCalls).toBe(1);
    expect(b.entries).toEqual(a.entries);
    expect(a.entries[0]!.delta).toBe(4n);
  });
});

describe("a stubborn rate limit", () => {
  it("parks the transaction, cools down and finishes, and never returns a ledger with a hole", async () => {
    const W = "Wallet111111111111111111111111111111111111";
    const tx = { slot: 5, blockTime: 1000, transaction: { signatures: ["sigA"], message: { accountKeys: [W] } }, meta: { err: null, preBalances: [5], postBalances: [9] } };
    let fails = 3; const slept: number[] = [];
    const mk = (always: boolean) => (async (_u: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { method: string };
      if (body.method === "getSignaturesForAddress") return new Response(JSON.stringify({ result: [{ signature: "sigA" }] }), { status: 200 });
      if (always || fails-- > 0) return new Response("{}", { status: 429 });
      return new Response(JSON.stringify({ result: tx }), { status: 200 });
    }) as typeof fetch;
    const sleep = async (ms: number) => { slept.push(ms); };
    const r = await fetchLedger(W, { url: "http://x", fetchImpl: mk(false), sleep, maxAttempts: 2 });
    expect(r.entries).toHaveLength(1);
    expect(slept).toContain(30_000);
    await expect(fetchLedger(W, { url: "http://x", fetchImpl: mk(true), sleep, maxAttempts: 2 })).rejects.toThrow(/still rate-limited/);
  });
});

describe("hostile or broken RPC answers", () => {
  const Wl = "Wallet111111111111111111111111111111111111";
  const mkTx = (sig: string) => ({ slot: 5, blockTime: 1000, transaction: { signatures: [sig], message: { accountKeys: [Wl] } }, meta: { err: null, preBalances: [5], postBalances: [9] } });
  const node = (sigs: string[], txFor: (sig: string) => unknown) => (async (_u: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as { method: string; params: unknown[] };
    const result = body.method === "getSignaturesForAddress" ? sigs.map((signature) => ({ signature })) : txFor(String(body.params[0]));
    return new Response(JSON.stringify({ result }), { status: 200 });
  }) as typeof fetch;

  it("refuses a signature that could leave the cache folder", async () => {
    const cacheDir = mkTmp(joinPath(tmpDir(), "sol-"));
    await expect(fetchLedger(Wl, { url: "http://x", fetchImpl: node(["../../escape"], mkTx), cacheDir, sleep: async () => {} })).rejects.toThrow(/unexpected characters/);
  });
  it("does not trust a cache file that holds a different transaction, and reads the node again", async () => {
    const cacheDir = mkTmp(joinPath(tmpDir(), "sol-"));
    writeFileSync(joinPath(cacheDir, "sigGood.json"), JSON.stringify(mkTx("sigOther")));
    let calls = 0;
    const r = await fetchLedger(Wl, { url: "http://x", fetchImpl: node(["sigGood"], (s) => { calls++; return mkTx(s); }), cacheDir, sleep: async () => {} });
    expect(calls).toBe(1);
    expect(r.entries[0]!.signature).toBe("sigGood");
  });
  it("stops, and caches nothing, when the node has no copy of a transaction (a ledger with a hole is never returned)", async () => {
    const cacheDir = mkTmp(joinPath(tmpDir(), "sol-"));
    await expect(fetchLedger(Wl, { url: "http://x", fetchImpl: node(["sigGone"], () => null), cacheDir, sleep: async () => {} })).rejects.toThrow(/no usable copy/);
    expect(existsSync(joinPath(cacheDir, "sigGone.json"))).toBe(false);
  });
  it("fails clearly on a non-numeric token amount or absurd decimals instead of crashing in BigInt", () => {
    const bad = (amount: string, decimals: number) => ({ slot: 1, blockTime: 1, transaction: { signatures: ["s"], message: { accountKeys: [Wl] } }, meta: { err: null, preBalances: [1], postBalances: [1], postTokenBalances: [{ accountIndex: 1, mint: "M", owner: Wl, uiTokenAmount: { amount, decimals } }] } }) as ParsedTx;
    expect(() => parseTransaction(bad("abc", 6), Wl)).toThrow(/unexpected token amount/);
    expect(() => parseTransaction(bad("5", 1_000_000_000), Wl)).toThrow(/unexpected token decimals/);
  });
});
