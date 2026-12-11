# Wallet Books

[![CI](https://github.com/mokshupadhyay/wallet-books/actions/workflows/ci.yml/badge.svg)](https://github.com/mokshupadhyay/wallet-books/actions/workflows/ci.yml)

**What a Solana wallet was worth on any past date, how it got there, and which of the prices you can trust.**

[Powered by Coingecko API](https://www.coingecko.com/en/api/). Pool prices: [On-chain data provided by GeckoTerminal](https://www.geckoterminal.com). Built for the Long Tail hackathon (Superteam Earn, Coingecko API, Solana).

- Demo (no sign-in): https://wallet-books.vercel.app
- Video (3 minutes or less, 2:12): https://youtu.be/TTBPAk7x8Ng

## The problem, in one case

A treasurer is asked "what was our wallet worth on 5 December?" Most tools answer with one number. For a wallet that holds small tokens, that number includes tokens priced from a pool with a few thousand dollars in it, or from a price that is days old. In the demo wallet, **$9,311.20 of the $3,099,801.13 total sits on a price with a warning**, and 42 more tokens have no price at all. Wallet Books gives two totals, **Trusted** and **All priced**, and shows for every price where it came from and why it is flagged.

## 2-minute judge tour

1. Open the demo (https://wallet-books.vercel.app). It loads a real report for a public DAO vault on 5 Dec 2026 (owner not confirmed; it is a public address).
2. Read the two totals at the top. Then **Needs a check**: PAYS is worth $8,675.80 on a price from 2 Dec, three days before the date.
3. Click the **PAYS** row: endpoint, price time, a balance proof ("on chain now X, minus changes since Y, equals Z on this date"), a link to the token.
4. Scroll to **Transactions** (175 up to the date, 109 after it) and **Ledger check** at the top: 477 links, 0 breaks.
5. Where Coingecko is called: `src/coingecko.ts` (client), `src/pricing.ts` (`coinSeries` for listed coins, `poolSeries` for the long tail through the onchain endpoints).

![Two totals](docs/screenshots/1-two-totals.png)
*The two totals, the ledger check and the honest note about how much history was read.*

![Needs a check and the evidence row](docs/screenshots/2-needs-a-check-and-evidence.png)
*PAYS expanded: price time 2 Dec 16:00, the Coingecko endpoint, and the balance proof.*

![On a phone](docs/screenshots/3-phone.png)
*The same page on a 390 px wide screen (emulated in a headless browser; not yet tried on a real phone).*

## Related tools (checked 11 Dec 2026 from public help pages and search results; shallow, not a claim of novelty)

- Tax tools (Koinly, CoinTracker, CoinLedger) already value a wallet's history on past dates and compute gains. Their price warnings are about a **missing** price, with a manual override.
- Wallets (Phantom, Solflare) hide the price of low-liquidity tokens, for the **current** price and without showing evidence.
- In these searches we found no product that, for a **past date**, flags thin liquidity, stale prices, spikes and dust per token, shows the evidence next to each price, and gives a trusted-only total beside the all-priced one. Birdeye, Cielo, Step and Zerion were not checked, so this may be wrong.

## How Coingecko API is used

The prices are the product, so they come only from Coingecko and nothing is guessed. All calls are in `src/pricing.ts`, through the client in `src/coingecko.ts` (key only in a header, 429 and 5xx retried with `Retry-After`, answers cached on disk).

| Need | Endpoint |
|---|---|
| Is the token a listed coin, and its symbol | `/coins/solana`, `/coins/solana/contract/{mint}` |
| Price history for a listed coin | `/coins/solana/market_chart/range`, `/coins/solana/contract/{mint}/market_chart/range` |
| Long-tail tokens with no listing: find the pools and their liquidity | `/onchain/networks/solana/tokens/{mint}/pools` |
| Long-tail price: daily candles (open, high, low, close) | `/onchain/networks/solana/tokens/{mint}/ohlcv/day` |

What the data decides: the price at the date (the last one known at or before it, never a later one), the **liquidity** of the pool behind it (below $10,000 means THIN_LIQUIDITY), how **old** the price is (over 2 days means STALE_PRICE), and the day's **high/low** (over 3 times means PRICE_SPIKE). Each row in the viewer shows the endpoint and the time of the price it used.

## How Solana is used

The wallet's own history is read from Solana (`src/solana.ts`): `getBalance` and `getTokenAccountsByOwner` for what the wallet holds now (SPL Token and Token-2022), and `getSignaturesForAddress` plus `getTransaction` for each transaction's before and after balances. The balance on an earlier date is the balance on chain now minus every later change, so it is exact without reading the whole history. The chain's own "balance after" numbers also give the ledger check, which finds a missing transaction.

## What is new

Everything in this repository was written from 10 Dec 2026 on (see the commit history). The idea of a "fingerprint" over report lines was first used in Tally, an earlier entry of the same author for another event; the code here is new and shares none of it.

| Part | Where |
|---|---|
| Exact money maths: integer token units, USD scaled by 1e12, no floating point | `src/money.ts` |
| Solana reader: SOL and token balance changes per transaction, rate-limit parking, disk cache | `src/solana.ts` |
| Balance on a date = balance on chain now minus later changes (exact without the full history) | `src/books.ts` |
| Prices from the Coingecko API at the date, never from after it | `src/pricing.ts` |
| Trust flags: NO_PRICE, THIN_LIQUIDITY, LARGE_VS_POOL, STALE_PRICE, PRICE_SPIKE, DUST | `src/flags.ts` |
| FIFO cost basis, ledger continuity check, fingerprint (Merkle root) | `src/books.ts`, `src/fingerprint.ts` |
| Report JSON, Markdown statement, `verify` command | `src/report.ts`, `src/markdown.ts`, `src/run.ts`, `src/cli.ts` |
| Static viewer | `web/` |

## Run it (5 commands)

```bash
git clone https://github.com/mokshupadhyay/wallet-books && cd wallet-books
npm ci
cp .env.example .env            # then put your Coingecko key after COINGECKO_API_KEY=
npx tsx src/cli.ts 6awyHMshBGVjJ3ozdSJdyyDE1CTAXUwrpNMaRGMsb4sf --date 2026-12-05
npx serve web                   # open the page, "Choose report.json" and pick out/report.json
```

The command writes `out/report.json` and `out/statement.md`. To check a saved report:

```bash
npm run verify -- examples/demo-report-2026-12-05.json   # reads the chain and Coingecko again; prints MATCH or the differences
```

`SOLANA_RPC_URL` in `.env` replaces the public Solana RPC, which rate-limits. Finished transactions are cached in `.cache/`, so a rerun is fast.

## How it works

```
Solana RPC ──► balances now ─┐
            └► transactions ─┴► ledger ─► balance on the date (now minus later changes)
Coingecko ──► price history  ─────────────► price at the date ─► value + flags ─► report.json ─► viewer / statement.md
 (coin first, then the most liquid onchain pool for the long tail)                    └► fingerprint
```

Rules in the code, not in a prompt: there is no AI in the numbers. Amounts are integers; a price is the last one known at or before the date; a token with no price is counted in neither total; every flag is shown with its reason.

## Tests and checks

`npm run check` runs the type check (code and viewer) and **72 tests** (vitest). CI runs the same on every push and also fails if the committed viewer file is not what the source builds to. Tests worth knowing:

- a price from after the date is never used (we broke the code on purpose to confirm the test fails);
- the ledger continuity check finds a missing transaction;
- hostile token names and links do nothing in the viewer or the Markdown;
- the API key never appears in a URL, a cache file or an error;
- a rerun fingerprint matches, and an edited report is caught (`verify` on the real demo wallet returned MATCH; `--fresh` asks the chain and Coingecko again with no cache).

Measured on the demo wallet: 300 transactions read (175 up to the date, 109 after, rest before the window of cost basis), 87 holdings (38 trusted, 7 flagged, 42 with no price), ledger check 477 links and 0 breaks, a cached rerun takes about 2 seconds, a first run makes about 165 Coingecko calls. The first run on the public RPC was slow because of its rate limits; that time was not measured.

## Limits (what is not done)

- **Only the newest transactions are read** (300 by default). Balances and values on the date are exact as long as the window reaches back to it. Profit and loss counts only from the first transaction read (7 Nov 2026 for the demo wallet).
- **"Profit and loss" is the change in market value since arrival.** A plain wallet history cannot tell a swap from a transfer, so every inflow counts as bought at the market price when it arrived. For the demo vault the unrealized figure is -$472,389.51: that is falling prices, not money lost on what was paid.
- **42 holdings have no price** (no listing, or a pool with no trades). They are shown but counted in neither total.
- Only SOL and SPL tokens (including Token-2022). Not read: NFTs, staked SOL accounts, positions inside DeFi programs (a position that is a token is read as that token).
- Network fees are inside the SOL change, not shown on their own.
- Prices are hourly points (listed coins) or daily candles (long tail): a daily candle gives its open during the day and its close only once the day is over.
- **"Trusted" means "passed these checks", not "safe".** The checks are: a price exists, a pool has at least $10,000 of liquidity (today's liquidity, as the pools endpoint gives it, not the liquidity on the date), the price is under 2 days old, the day's range is under 3x, and the holding is under 10% of its pool. A token priced from a coin listing has no liquidity check. A token can be named like a famous one; names are shown as given by the pool.
- A `.env` file in the folder you run the command from is loaded, so run it from a folder you trust.
- The fingerprint covers what is fixed for the date (balances, prices, price times, flag codes, trusted). It leaves out what changes later: the balance now, the changes since, and the pool's liquidity, which the pools endpoint gives as of the moment of the run. A first `--fresh` check showed that these had made the fingerprint drift; that is why.
- Needs a Coingecko key. The Pro host is used; a `COINGECKO_PLAN=demo` switch exists and was **not tested**. Whether the onchain endpoints work on a free plan was not checked.
- Not tried on a real phone on mobile data.
- No pretend features: no live "paste any wallet" page. A hosted page would need the Coingecko key on a server; the viewer shows a real report and the command line makes new ones.
- The demo wallet is a public DAO vault found in a third-party list; its owner is unconfirmed.

## Security and privacy

- The Coingecko key is read from `.env` (never committed; `.env.example` has the names only), sent only in a header, never in a URL, a cache file, a log or an error. Tests check this.
- The Solana RPC you use sees the wallet address and your IP. Coingecko sees token addresses and your key, never the wallet address. Nothing else leaves your machine. The viewer makes no request except to load the demo report.
- The tool stores no accounts, cookies or personal data. Wallet addresses are public. This is not a statement of legal compliance in any country.
- Token names come from whoever created the token, so they are treated as untrusted: stripped of control characters, shortened, shown as plain text (never HTML), escaped in Markdown. Explorer links are built only from strings that look like addresses. The hosting config (`vercel.json`) sets a strict Content-Security-Policy.
- Security review (11 Dec 2026): one agent looked for problems, a second tried to disprove each of its 12 findings by running real inputs. 11 were confirmed or partly confirmed and 1 was disproved (the esbuild version is pinned now anyway). Fixed: a signature from a hostile RPC node could write a file outside the cache folder; a transaction the node no longer has was cached as empty and dropped; `verify` could print MATCH for an edited report; a negative balance counted as trusted; prices below 1e-10 became $0; a candle with a missing high or low skipped the spike check; a mint with path characters reached a Coingecko URL; absurd token amounts or decimals crashed the run; a token name could become a clickable link in the Markdown; the viewer's digit grouping was slow on a 1 MB number; `verify` always reused the cache (`--fresh` now asks again). Partly fixed: scam tokens in a big pool (new LARGE_VS_POOL flag; the limits below say what remains). Not fixed, documented: the `.env` in the current folder is loaded. Each fix has a test, and we broke the code on purpose to check the important ones fail. This was two agents, not a professional audit.

## AI use

Written with Claude Code (Anthropic) under the author's direction: the code in `src/`, the tests, this README and the changes to the viewer. The first draft of the viewer in `web/` (page, styles, first version of `app.ts`) came from a free helper model (Pi); it was read, tested and changed before it was committed. The author reviews and owns every commit. Prices and sums are computed by exact integer maths in `src/`, not by a model.

## Licence

MIT, see `LICENSE`. [Powered by Coingecko API](https://www.coingecko.com/en/api/).
