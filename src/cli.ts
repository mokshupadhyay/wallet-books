import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ATTRIBUTION, Coingecko, PRO_BASE } from "./coingecko.js";
import { toMarkdown } from "./markdown.js";
import { compareReports, runBooks, type Report } from "./run.js";

const USAGE = `books <wallet> --date YYYY-MM-DD [--max-tx 300] [--rpc <url>] [--concurrency 2] [--out out]
  Writes out/report.json and out/statement.md: what the wallet held that day, priced, with trust flags, a transaction list and a check of the ledger. ${ATTRIBUTION}.
books verify <report.json> [--fresh] [--max-tx 300] [--rpc <url>]
  Runs the same wallet and date again and says whether it matches. Without --fresh it reuses cached answers; --fresh asks the chain and Coingecko again (about 165 Coingecko calls).
The key is read from COINGECKO_API_KEY (a .env file in this folder is loaded). Set COINGECKO_PLAN=demo for a free key.`;

function flags(args: string[]) {
  const pos: string[] = [];
  const f: Record<string, string> = {};
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "--fresh") f.fresh = "yes"; // a switch, not a value
    else if (a.startsWith("--")) f[a.slice(2)] = args[++i] ?? "";
    else pos.push(a);
  }
  return { pos, f };
}

const WALLET = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

function client(fresh = false) {
  if (existsSync(".env")) process.loadEnvFile(".env"); // the app reading its own key; the value is never printed
  const demo = process.env.COINGECKO_PLAN === "demo";
  return new Coingecko({
    apiKey: process.env.COINGECKO_API_KEY ?? "",
    baseUrl: demo ? "https://api.coingecko.com/api/v3" : PRO_BASE,
    keyHeader: demo ? "x-cg-demo-api-key" : "x-cg-pro-api-key",
    ...(fresh ? {} : { cacheDir: ".cache/coingecko" }),
  });
}

function options(f: Record<string, string>) {
  const maxTx = f["max-tx"] ? Number(f["max-tx"]) : 300;
  if (!(maxTx >= 1 && maxTx <= 5000)) throw new Error("--max-tx must be between 1 and 5000");
  return { maxTx, rpcUrl: f.rpc ?? process.env.SOLANA_RPC_URL ?? "https://api.mainnet-beta.solana.com", concurrency: f.concurrency ? Number(f.concurrency) : 2, ...(f.fresh ? {} : { cacheDir: ".cache/solana" }), log: (l: string) => process.stderr.write(`${l}\n`) };
}

async function main() {
  const { pos, f } = flags(process.argv.slice(2));
  if (pos[0] === "verify") {
    const file = pos[1];
    if (!file) { console.log(USAGE); process.exitCode = 1; return; }
    const saved = JSON.parse(readFileSync(file, "utf8")) as Report;
    if (!WALLET.test(saved.wallet) || !/^\d{4}-\d{2}-\d{2}$/.test(saved.asOf)) throw new Error("That file is not a Wallet Books report.");
    const cg = client(Boolean(f.fresh));
    const fresh = await runBooks({ wallet: saved.wallet, date: saved.asOf, cg, ...options(f) });
    const { same, differences } = compareReports(saved, fresh);
    console.log(same ? `MATCH: fingerprint ${fresh.fingerprint.root.slice(0, 16)}... is the same for ${saved.wallet} on ${saved.asOf}.` : `DIFFERENT: ${differences.length} differences.`);
    for (const d of differences.slice(0, 20)) console.log(`  ${d.mint.slice(0, 8)}  ${d.what}`);
    console.log(`Ledger fingerprint (transactions up to the date): ${saved.fingerprint.ledgerRoot === fresh.fingerprint.ledgerRoot ? "same" : "different, the window of transactions read may differ"}. ${ATTRIBUTION}`);
    process.exitCode = same ? 0 : 2;
    return;
  }
  const wallet = pos[0];
  if (!wallet || !WALLET.test(wallet) || !f.date) { console.log(USAGE); process.exitCode = wallet ? 1 : 0; return; }
  const cg = client();
  const report = await runBooks({ wallet, date: f.date, cg, ...options(f) });
  const dir = f.out ?? "out";
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "report.json"), JSON.stringify(report, null, 2));
  writeFileSync(join(dir, "statement.md"), toMarkdown(report));
  const trusted = report.holdings.filter((h) => h.trusted).length;
  console.log(`${wallet}  as of ${f.date}\nAll priced: $${report.totals.allUsd}   Trusted only: $${report.totals.trustedUsd}   (${trusted} of ${report.holdings.length} holdings trusted, ${report.totals.unpricedCount} unpriced)`);
  console.log(`Transactions: ${report.ledger.inRange} up to the date, ${report.ledger.afterDate} after it. Ledger check: ${report.continuity?.linksChecked ?? 0} links, ${report.continuity?.breaks.length ?? 0} breaks.`);
  if (report.truncated) console.log(`Only the newest transactions were read: balances are exact, profit and loss counts from ${report.pnlStartsAt ?? "the first one read"}.`);
  console.log(`Coingecko calls: ${cg.calls.network} network, ${cg.calls.cached} cached. Wrote ${join(dir, "report.json")} and ${join(dir, "statement.md")}. ${ATTRIBUTION}`);
}
main().catch((e) => { console.error(`Error: ${(e as Error).message}`); process.exitCode = 1; });
