import { ATTRIBUTION_URL, ONCHAIN_ATTRIBUTION, ONCHAIN_ATTRIBUTION_URL } from "./coingecko.js";
import type { Report } from "./run.js";

/** Report text is untrusted (token names come from outside), so every cell is made safe for a Markdown table and link. */
export function cell(s: string | null | undefined): string {
  if (s === null || s === undefined || s === "") return "n/a";
  // ":" and "@" and "www." are escaped too, so a token called "http://evil.io" cannot become a clickable link.
  return s.replace(/\r?\n/g, " ").replace(/www\./gi, (m) => `${m.slice(0, 3)}\\.`).replace(/[\\`*_{}\[\]()<>#+|!~:@]/g, (c) => `\\${c}`);
}
const usd = (v: string | null): string => (v === null ? "n/a" : v.startsWith("-") ? `-$${v.slice(1)}` : `$${v}`);
const short = (s: string): string => (s.length > 12 ? `${s.slice(0, 6)}...${s.slice(-4)}` : s);

/** A plain Markdown statement of the report, for people who do not open the viewer. */
export function toMarkdown(r: Report): string {
  const out: string[] = [];
  out.push(`# Wallet statement: ${cell(short(r.wallet))} on ${r.asOf}`, "", `Wallet \`${r.wallet}\` (UTC end of day ${r.asOf}). [${r.attribution}](${ATTRIBUTION_URL}). [${ONCHAIN_ATTRIBUTION}](${ONCHAIN_ATTRIBUTION_URL}).`, "");
  out.push(`| | |`, `|---|---|`, `| Trusted value | ${usd(r.totals.trustedUsd)} |`, `| All priced value | ${usd(r.totals.allUsd)} |`, `| Holdings without a price (not counted) | ${r.totals.unpricedCount} |`, "");
  out.push(`Rows add up to ${usd(r.reconciliation.rowsSumUsd)} against a total of ${usd(r.reconciliation.totalUsd)} (difference ${usd(r.reconciliation.differenceUsd)}). ${r.reconciliation.note}`, "");
  const check = r.holdings.filter((h) => !h.trusted && h.valueUsd !== null);
  out.push("## Needs a check", "");
  if (check.length === 0) out.push("Every priced holding has a trusted price.", "");
  else {
    out.push("| Token | Value | Why |", "|---|---|---|");
    for (const h of check) out.push(`| ${cell(h.symbol ?? short(h.mint))} | ${usd(h.valueUsd)} | ${cell(h.flags.filter((f) => f.blocksTrust).map((f) => f.code).join(", "))} |`);
    out.push("");
  }
  out.push("## Holdings", "", "| Token | Balance | Price | Value | Source | Price time | Trust |", "|---|---:|---:|---:|---|---|---|");
  for (const h of r.holdings) out.push(`| ${cell(h.symbol ?? short(h.mint))} | ${cell(h.balance)} | ${usd(h.priceUsd)} | ${usd(h.valueUsd)} | ${cell(h.source)} | ${cell(h.priceTime)} | ${h.trusted ? "trusted" : "check"} |`);
  out.push("", "## Profit and loss", "", r.pnl.basis, "", `- Realized: ${usd(r.pnl.realizedUsd)} over ${r.pnl.realizedDisposals} disposals`, `- Unrealized: ${usd(r.pnl.unrealizedUsd)} over ${r.pnl.openLots} open lots (${r.pnl.unrealizedUnpriced} left out for lack of a price)`);
  if (r.pnlStartsAt) out.push(`- Counted from ${r.pnlStartsAt}: older transactions were not read.`);
  const tx = r.ledger.transactions.filter((t) => !t.afterDate);
  out.push("", `## Transactions up to ${r.asOf} (${tx.length})`, "", "| Time (UTC) | Transaction | Changes |", "|---|---|---|");
  for (const t of tx) out.push(`| ${cell(t.time.slice(0, 16).replace("T", " "))} | ${cell(short(t.signature))} | ${t.changes.map((c) => `${cell(c.symbol ?? short(c.mint))} ${cell(c.amount)} (${usd(c.valueUsd)})`).join("; ")} |`);
  if (r.continuity) out.push("", `Ledger check: ${r.continuity.linksChecked} links between consecutive transactions, ${r.continuity.breaks.length} breaks.`);
  out.push("", `Fingerprint: \`${r.fingerprint.root}\` over ${r.fingerprint.lineCount} holdings. Ledger fingerprint: \`${r.fingerprint.ledgerRoot}\`.`, "");
  return out.join("\n");
}
