import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { computePnL, valueWallet } from "./books.js";
import { ATTRIBUTION, Coingecko, PRO_BASE } from "./coingecko.js";
import { buildPricing } from "./pricing.js";
import { buildReport, endOfDayUtc } from "./report.js";
import { fetchLedger } from "./solana.js";

const USAGE = `books <wallet> --date YYYY-MM-DD [--max-tx 300] [--rpc <url>] [--concurrency 2] [--out out]
  Writes out/report.json (what the wallet held that day, priced, with trust flags). ${ATTRIBUTION}.
  The key is read from COINGECKO_API_KEY (a .env file in this folder is loaded). Set COINGECKO_PLAN=demo for a free key.`;

function flags(args: string[]) {
  const pos: string[] = [];
  const f: Record<string, string> = {};
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a.startsWith("--")) f[a.slice(2)] = args[++i] ?? "";
    else pos.push(a);
  }
  return { pos, f };
}

async function main() {
  const { pos, f } = flags(process.argv.slice(2));
  const wallet = pos[0];
  if (!wallet || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(wallet) || !f.date) { console.log(USAGE); process.exitCode = wallet ? 1 : 0; return; }
  const asOf = endOfDayUtc(f.date);
  if (existsSync(".env")) process.loadEnvFile(".env"); // the app reading its own key; the value is never printed
  const demo = process.env.COINGECKO_PLAN === "demo";
  const cg = new Coingecko({
    apiKey: process.env.COINGECKO_API_KEY ?? "",
    baseUrl: demo ? "https://api.coingecko.com/api/v3" : PRO_BASE,
    keyHeader: demo ? "x-cg-demo-api-key" : "x-cg-pro-api-key",
    cacheDir: ".cache/coingecko",
  });
  const max = f["max-tx"] ? Number(f["max-tx"]) : 300;
  if (!(max >= 1 && max <= 5000)) throw new Error("--max-tx must be between 1 and 5000");
  process.stderr.write(`Reading up to ${max} transactions of ${wallet}...\n`);
  const ledger = await fetchLedger(wallet, { url: f.rpc ?? process.env.SOLANA_RPC_URL ?? "https://api.mainnet-beta.solana.com", maxTransactions: max, cacheDir: ".cache/solana", concurrency: f.concurrency ? Number(f.concurrency) : 2, onProgress: (d, t) => d % 25 === 0 && process.stderr.write(`  ${d}/${t}\n`) });
  process.stderr.write(`Pricing ${new Set(ledger.entries.map((e) => e.mint)).size} tokens...\n`);
  const pricing = await buildPricing(cg, ledger.entries, asOf, (d, t) => d % 10 === 0 && process.stderr.write(`  ${d}/${t}\n`));
  const valuation = valueWallet(ledger.entries, asOf, pricing.lookup, pricing.symbols);
  const pnl = computePnL(ledger.entries, asOf, pricing.lookup);
  const report = buildReport({ wallet, asOfDate: f.date, asOf, transactionsRead: ledger.signaturesSeen, truncated: ledger.truncated, valuation, pnl });
  const dir = f.out ?? "out";
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "report.json"), JSON.stringify(report, null, 2));
  const trusted = report.holdings.filter((h) => h.trusted).length;
  console.log(`${wallet}  as of ${f.date}\nAll priced: $${report.totals.allUsd}   Trusted only: $${report.totals.trustedUsd}   (${trusted} of ${report.holdings.length} holdings trusted, ${report.totals.unpricedCount} unpriced)`);
  if (report.truncated) console.log("WARNING: history was cut short; older transactions are not included.");
  console.log(`Coingecko calls: ${cg.calls.network} network, ${cg.calls.cached} cached. Wrote ${join(dir, "report.json")}. ${ATTRIBUTION}`);
}
main().catch((e) => { console.error(`Error: ${(e as Error).message}`); process.exitCode = 1; });
