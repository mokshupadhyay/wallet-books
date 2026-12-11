# Wallet Books: build plan (Long Tail, Trading & Financial Markets)

Deadline: Tue 15 Dec 2026 23:59 UTC (Wed 16 Dec 05:29 IST). New work only, started 10 Dec.
Rules to meet: uses Solana; Coingecko attribution (their guide's wording, "Powered by Coingecko API") shown wherever data appears; key never committed.

## What it does
Give it a Solana wallet and a date. It answers: what was this wallet worth that day, how did it get there,
and which prices can you trust?

1. **Ledger**: every SOL and token balance change of the wallet, read from Solana (signatures, pre/post balances).
2. **Pricing**: a USD price for each holding at each date from the Coingecko API (listed coins first, onchain pool
   OHLCV for the long tail). Every price keeps its evidence: endpoint, timestamp, pool, liquidity.
3. **Books**: value on a date, FIFO cost basis, realised and unrealised P&L.
4. **Trust flags** (the point): no price found, thin liquidity, stale price, price spike, dust or spam token.
   Value is reported twice: all holdings, and only holdings with a trusted price.
5. **Statement**: JSON and Markdown export with a fingerprint (keccak-style hash of the lines) so the report can be
   re-checked later. Same idea as Tally, new code.

## Order of work
1. Pure core with tests, no network: ledger from fixture transactions, FIFO, valuation, flags, fingerprint.
2. Solana reader (public RPC, with retry and a cache).
3. Coingecko client (key from env, cache on disk, attribution string). Needs the key.
4. CLI: `books <wallet> --date YYYY-MM-DD`.
5. Static web app (one page, paste wallet, see table and flags). Antigravity may draft the UI.
6. README, demo video, Superteam submission text.

## Rules for helpers (Antigravity, pi)
Small self-contained tasks only; I read and test everything before it is committed. No helper touches money maths.
Nothing is pushed or published without Moksh saying so.
