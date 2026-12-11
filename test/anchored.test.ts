import { describe, expect, it } from "vitest";
import { anchoredBalances, openingEntries } from "../src/books.js";
import { fetchCurrentBalances } from "../src/solana.js";
import type { LedgerEntry } from "../src/types.js";

const e = (mint: string, delta: bigint, time: number, slot: number, decimals = 6): LedgerEntry => ({ signature: `s${time}${mint}`, slot, time, mint, delta, decimals });
const current = { sol: { balance: 10n, slot: 100 }, tokens: new Map([["TOK", { balance: 40n, decimals: 6 }]]), tokenSlot: 100 };

describe("balances worked back from the chain's balance now", () => {
  const entries = [e("SOL", 3n, 10, 10, 9), e("SOL", -1n, 20, 20, 9), e("TOK", -60n, 20, 20), e("GONE", -5n, 30, 30)];
  it("subtracts every change after the date from the balance now", () => {
    expect(anchoredBalances(current, entries, 15).get("SOL")!.balance).toBe(11n); // 10 - (-1)
    expect(anchoredBalances(current, entries, 5).get("SOL")!.balance).toBe(8n); // 10 - (3 - 1)
    expect(anchoredBalances(current, entries, 15).get("TOK")!.balance).toBe(100n); // 40 + 60 sold after
    expect(anchoredBalances(current, entries, 15).get("GONE")!.balance).toBe(5n); // account since emptied: held 5 on the date
  });
  it("is exact with a partial history: a token only ever sold inside the window is positive, never negative", () => {
    for (const asOf of [0, 15, 25, 35]) for (const [, v] of anchoredBalances(current, entries, asOf)) expect(v.balance >= 0n).toBe(true);
  });
  it("ignores changes newer than the slot the balance was read at", () => {
    const late = [...entries, e("SOL", 7n, 50, 150, 9)];
    expect(anchoredBalances(current, late, 15).get("SOL")!.balance).toBe(11n);
  });
  it("opening positions are what was held when the history read begins", () => {
    const o = openingEntries(current, entries);
    const sol = o.find((x) => x.mint === "SOL")!;
    expect(sol.delta).toBe(8n);
    expect(sol.time).toBe(9);
    expect(o.find((x) => x.mint === "TOK")!.delta).toBe(100n);
    expect(openingEntries(current, [])).toEqual([]);
  });
});

describe("reading the current balances", () => {
  it("sums several accounts of one mint across both token programs and reports the older slot", async () => {
    const acct = (mint: string, amount: string) => ({ account: { data: { parsed: { info: { mint, tokenAmount: { amount, decimals: 6 } } } } } });
    const fetchImpl = (async (_u: unknown, init?: RequestInit) => {
      const b = JSON.parse(String(init?.body)) as { method: string; params: unknown[] };
      let result: unknown;
      if (b.method === "getBalance") result = { context: { slot: 500 }, value: 42 };
      else {
        const old = (b.params[1] as { programId: string }).programId.startsWith("Tokenkeg");
        result = old ? { context: { slot: 498 }, value: [acct("A", "5"), acct("A", "7")] } : { context: { slot: 499 }, value: [acct("B", "1")] };
      }
      return new Response(JSON.stringify({ result }), { status: 200 });
    }) as typeof fetch;
    const c = await fetchCurrentBalances("W", { url: "http://x", fetchImpl });
    expect(c.sol).toEqual({ balance: 42n, slot: 500 });
    expect(c.tokens.get("A")).toEqual({ balance: 12n, decimals: 6 });
    expect(c.tokens.get("B")!.balance).toBe(1n);
    expect(c.tokenSlot).toBe(498);
  });
});
