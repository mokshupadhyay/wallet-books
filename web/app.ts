/// <reference lib="es2022" />
/* Wallet Books — offline viewer for a "Wallet Books" Solana report.
 *
 * Loaded from a local report.json (picker or drop) or from the sample inlined
 * below, so the page needs no server and makes no network request.
 *
 * Two rules shape most of this file:
 *  - Money is a decimal string. We only add thousands separators to the digits,
 *    never parseFloat, so nothing gets re-rounded or re-computed for display.
 *  - Every string from the report is untrusted, so it enters the DOM through
 *    textContent (el() does that) and never through innerHTML.
 */

/* sample-report.json, inlined so "Load sample" works from a bare file:// page */
const SAMPLE_JSON = "{\"wallet\":\"SAMPLEwallet1111111111111111111111111111111\",\"asOf\":\"2026-12-01\",\"asOfUnix\":1796083200,\"transactionsRead\":212,\"truncated\":false,\"attribution\":\"Data by Coingecko API\",\"totals\":{\"allUsd\":\"1523.40\",\"trustedUsd\":\"1012.35\",\"unpricedCount\":1},\"holdings\":[{\"mint\":\"SOL\",\"symbol\":\"SOL\",\"decimals\":9,\"balance\":\"6.25\",\"priceUsd\":\"162.4\",\"valueUsd\":\"1015.00\",\"source\":\"coin\",\"liquidityUsd\":null,\"trusted\":true,\"flags\":[],\"endpoint\":\"/coins/solana/market_chart/range\"},{\"mint\":\"MINTusdcSAMPLE\",\"symbol\":\"USDC\",\"decimals\":6,\"balance\":\"0.35\",\"priceUsd\":\"1.0\",\"valueUsd\":\"0.35\",\"source\":\"coin\",\"liquidityUsd\":null,\"trusted\":true,\"flags\":[{\"code\":\"DUST\",\"detail\":\"Worth under $1.\",\"blocksTrust\":false}],\"endpoint\":\"/coins/usd-coin/market_chart/range\"},{\"mint\":\"MINTfrogSAMPLE\",\"symbol\":\"FROG\",\"decimals\":6,\"balance\":\"250000\",\"priceUsd\":\"0.002\",\"valueUsd\":\"500.00\",\"source\":\"pool\",\"liquidityUsd\":1800,\"trusted\":false,\"flags\":[{\"code\":\"THIN_LIQUIDITY\",\"detail\":\"Priced from a pool with $1,800 liquidity (limit $10,000).\",\"blocksTrust\":true},{\"code\":\"PRICE_SPIKE\",\"detail\":\"Price moved 4.2x within the day, so one daily price is not reliable.\",\"blocksTrust\":true}],\"endpoint\":\"/onchain/networks/solana/pools/POOLSAMPLE/ohlcv/day\"},{\"mint\":\"MINTghostSAMPLE\",\"symbol\":null,\"decimals\":9,\"balance\":\"42000\",\"priceUsd\":null,\"valueUsd\":null,\"source\":null,\"liquidityUsd\":null,\"trusted\":false,\"flags\":[{\"code\":\"NO_PRICE\",\"detail\":\"Coingecko returned no price for this token.\",\"blocksTrust\":true}],\"endpoint\":null},{\"mint\":\"MINToldSAMPLE\",\"symbol\":\"OLD\",\"decimals\":6,\"balance\":\"8\",\"priceUsd\":\"1.05\",\"valueUsd\":\"8.40\",\"source\":\"coin\",\"liquidityUsd\":null,\"trusted\":false,\"flags\":[{\"code\":\"STALE_PRICE\",\"detail\":\"Nearest price is 6 days from the requested date.\",\"blocksTrust\":true}],\"endpoint\":\"/coins/old/market_chart/range\"}],\"pnl\":{\"realizedUsd\":\"-12.50\",\"realizedDisposals\":7,\"unknownBasisDisposals\":2,\"shortfallMints\":[],\"openLots\":9,\"unrealizedUsd\":\"230.10\",\"unrealizedUnpriced\":3},\"fingerprint\":{\"root\":\"9f2c1d0a7b6e4c3d8a5f10b2e7d94c61a3b8f5e0d2c7a4b9e1f6038d5a2c7b41\",\"lineCount\":5}}";

const NA = "n/a";

/** Create an element and set its text with textContent (never innerHTML). */
function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

/* ---------- tolerant readers: every field of the report may be missing ---------- */
type Json = Record<string, unknown>;

const obj = (v: unknown): Json => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Json) : {});
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v : null);
const num = (v: unknown): number | null => (typeof v === "number" && isFinite(v) ? v : null);
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/* ---------- money and counts, string handling only ---------- */

/** Insert thousands separators into the digit string; no numeric conversion. */
function group(raw: string): string {
  const negative = raw.charAt(0) === "-";
  const [whole, fraction] = (negative ? raw.slice(1) : raw).split(".");
  const digits = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return (negative ? "-" : "") + digits + (fraction === undefined ? "" : "." + fraction);
}

/** "$1,523.40" from a decimal string; "n/a" when the amount is absent. */
function usd(v: unknown): string {
  const s = str(v);
  if (s === null) return NA;
  const g = group(s);
  return g.charAt(0) === "-" ? "-$" + g.slice(1) : "$" + g;
}

/** A token amount (no currency sign), or "n/a". */
const amount = (v: unknown): string => (str(v) === null ? NA : group(str(v) as string));

/** A count, or "n/a". 0 must survive, so no truthiness test. */
const count = (v: unknown): string => (num(v) === null ? NA : String(num(v)));

/** Shorten an address so both ends stay recognisable. */
const shorten = (s: string, head = 6, tail = 4): string =>
  s.length <= head + tail + 1 ? s : s.slice(0, head) + "…" + s.slice(-tail);

/* ---------- clipboard, with a fallback for file:// pages ---------- */
function copyButton(value: string): HTMLButtonElement {
  const btn = el("button", "copy", "Copy");
  btn.type = "button";
  btn.addEventListener("click", (event) => {
    event.stopPropagation(); // never toggle the row this button sits in
    void copyValue(value, btn);
  });
  return btn;
}

async function copyValue(text: string, btn: HTMLButtonElement): Promise<void> {
  let ok = false;
  try {
    await navigator.clipboard.writeText(text);
    ok = true;
  } catch {
    // Some file:// contexts refuse the async clipboard; fall back to a selection.
    const helper = el("textarea");
    helper.value = text;
    helper.setAttribute("readonly", "");
    document.body.append(helper);
    helper.select();
    try {
      ok = document.execCommand("copy");
    } catch {
      ok = false;
    }
    helper.remove();
  }
  btn.textContent = ok ? "Copied" : "Copy failed";
  window.setTimeout(() => { btn.textContent = "Copy"; }, 1500);
}

const SOURCE_LABEL: Record<string, string> = { coin: "coin", pool: "onchain pool" };

/* ---------- 1. header ---------- */
function headerCard(r: Json): HTMLElement {
  const card = el("section", "card head-card");
  const top = el("div", "head-top");

  const wallet = str(r.wallet);
  const addr = el("span", "addr mono", wallet === null ? NA : shorten(wallet));
  if (wallet !== null) addr.title = wallet; // full address on hover
  top.append(addr);
  card.append(top);

  const facts = el("p", "head-facts");
  facts.append("As of ", el("strong", undefined, str(r.asOf) ?? NA));
  facts.append(" · ", el("strong", undefined, count(r.transactionsRead)), " transactions read");
  card.append(facts);

  if (r.truncated === true) {
    // Balances come from the chain's balance now minus later changes, so they stay exact; only cost basis needs the older history.
    const since = typeof r.pnlStartsAt === "string" ? r.pnlStartsAt : "";
    card.append(el("p", "warning", since
      ? `Only the newest transactions were read. Balances and values on this date are exact. Profit and loss counts only from ${since}.`
      : "History was cut short: older transactions are not included."));
  }
  return card;
}

/* ---------- 2. the two totals: the point of the product ---------- */
function totalsCard(r: Json): HTMLElement {
  const totals = obj(r.totals);
  const card = el("section", "card");
  const grid = el("div", "totals");

  const side = (label: string, value: unknown, trusted: boolean): void => {
    const box = el("div", trusted ? "total trusted" : "total");
    box.append(el("div", "total-label", label), el("div", "total-value", usd(value)));
    grid.append(box);
  };
  side("Trusted value", totals.trustedUsd, true);
  side("All priced value", totals.allUsd, false);
  card.append(grid);

  const note = el("p", "note", "Trusted excludes holdings whose price has a warning.");
  const unpriced = num(totals.unpricedCount) ?? 0;
  if (unpriced > 0) note.append(" ", `${unpriced} holdings have no price and are not counted.`);
  card.append(note);
  return card;
}

/* ---------- 3. holdings ---------- */
const COLUMNS: [string, string][] = [
  ["Token", ""], ["Balance", "num"], ["Price (USD)", "num"], ["Value (USD)", "num"],
  ["Price source", ""], ["Trust", ""],
];

function holdingsCard(r: Json): HTMLElement {
  const card = el("section", "card");
  card.append(el("h2", undefined, "Holdings"));

  const rows = list(r.holdings).map(obj);
  if (rows.length === 0) {
    card.append(el("p", "empty", "This report lists no holdings."));
    return card;
  }

  const head = el("tr");
  for (const [label, cls] of COLUMNS) {
    const th = el("th", cls || undefined, label);
    th.scope = "col";
    head.append(th);
  }
  const thead = el("thead");
  thead.append(head);

  const tbody = el("tbody");
  for (const holding of rows) tbody.append(...holdingRows(holding));

  const table = el("table");
  table.append(thead, tbody);
  const scroller = el("div", "table-scroll");
  scroller.append(table);
  card.append(scroller);
  return card;
}

/** One holding: its data row, an optional flag list, and a hidden evidence row. */
function holdingRows(h: Json): HTMLElement[] {
  const mint = str(h.mint);
  const symbol = str(h.symbol);
  const toggle = el("button", "row-toggle", symbol ?? (mint === null ? NA : shorten(mint)));
  toggle.type = "button";
  toggle.setAttribute("aria-expanded", "false");

  const tokenCell = el("td");
  tokenCell.append(toggle);

  const trusted = h.trusted === true;
  const trustCell = el("td");
  trustCell.append(el("span", trusted ? "badge badge-ok" : "badge badge-check", trusted ? "Trusted" : "Check"));

  const source = str(h.source);
  const row = el("tr", "holding");
  row.append(
    tokenCell,
    el("td", "num", amount(h.balance)),
    el("td", "num", usd(h.priceUsd)),
    el("td", "num", usd(h.valueUsd)),
    el("td", undefined, source === null ? NA : (SOURCE_LABEL[source] ?? source)),
    trustCell,
  );

  const subRow = (node: HTMLElement): HTMLTableRowElement => {
    const td = el("td");
    td.colSpan = COLUMNS.length;
    td.append(node);
    const tr = el("tr", "sub-row");
    tr.append(td);
    return tr;
  };

  const out: HTMLElement[] = [row];

  const flags = list(h.flags).map(obj);
  if (flags.length > 0) {
    const ul = el("ul", "flags");
    for (const flag of flags) {
      // blocksTrust:false is context only, so it stays grey instead of amber
      const li = el("li", flag.blocksTrust === false ? "flag info" : "flag blocking");
      li.append(el("strong", "flag-code", str(flag.code) ?? "FLAG"));
      li.append(" ", el("span", "flag-detail", str(flag.detail) ?? ""));
      ul.append(li);
    }
    out.push(subRow(ul));
  }

  const evidence = subRow(evidenceBox(h));
  evidence.hidden = true;
  out.push(evidence);

  // The button carries keyboard access; a click anywhere on the row works too.
  const flip = (): void => {
    // Newer DOM typings allow "until-found" here; it still means "closed".
    const open = Boolean(evidence.hidden);
    evidence.hidden = !open;
    toggle.setAttribute("aria-expanded", String(open));
    row.classList.toggle("open", open);
  };
  toggle.addEventListener("click", (event) => {
    event.stopPropagation();
    flip();
  });
  row.addEventListener("click", flip);

  return out;
}

function evidenceBox(h: Json): HTMLElement {
  const box = el("div", "evidence");
  const line = (key: string, value: string | HTMLElement): void => {
    const row = el("div", "ev");
    const val = el("span", "ev-val mono");
    if (typeof value === "string") val.textContent = value;
    else val.append(value);
    row.append(el("span", "ev-key", key), val);
    box.append(row);
  };

  line("Endpoint", str(h.endpoint) ?? NA);
  const liquidity = num(h.liquidityUsd);
  if (liquidity !== null) line("Liquidity", "$" + group(String(liquidity)));

  const mint = str(h.mint);
  const mintValue = el("span");
  mintValue.append(str(mint) ?? NA);
  if (mint !== null) mintValue.append(copyButton(mint));
  line("Mint", mintValue);
  return box;
}

/* ---------- 4. P&L ---------- */
function pnlCard(r: Json): HTMLElement {
  const pnl = obj(r.pnl);
  const card = el("section", "card");
  card.append(el("h2", undefined, "Profit and loss"));

  const grid = el("div", "pnl");
  const cell = (label: string, value: string): void => {
    const box = el("div", "pnl-item");
    box.append(el("div", "total-label", label), el("div", "pnl-value", value));
    grid.append(box);
  };
  cell("Realized", usd(pnl.realizedUsd));
  cell("Unrealized", usd(pnl.unrealizedUsd));
  cell("Disposals with unknown cost", count(pnl.unknownBasisDisposals));
  cell("Open lots", count(pnl.openLots));
  card.append(grid);

  const shortfall = list(pnl.shortfallMints).filter((m): m is string => typeof m === "string");
  if (shortfall.length > 0) {
    card.append(el("p", "warning", "More was sold than the history shows for: " + shortfall.join(", ")));
  }
  card.append(el("p", "fineprint",
    "Cost basis is FIFO. Every inflow counts as a purchase and every outflow as a sale at the market price of that moment."));
  return card;
}

/* ---------- 5. fingerprint ---------- */
function fingerprintCard(r: Json): HTMLElement {
  const fp = obj(r.fingerprint);
  const card = el("section", "card");
  card.append(el("h2", undefined, "Fingerprint"));

  const root = str(fp.root);
  const row = el("div", "fingerprint");
  row.append(el("code", "root mono", root ?? NA));
  if (root !== null) row.append(copyButton(root));
  card.append(row);

  card.append(el("p", "linecount", "Line count: " + count(fp.lineCount)));
  card.append(el("p", "fineprint",
    "Anyone can re-run the tool on the same wallet and date and compare this fingerprint."));
  return card;
}

function renderReport(raw: unknown): HTMLElement {
  const r = obj(raw);
  const view = el("div", "report");
  view.append(headerCard(r), totalsCard(r), holdingsCard(r), pnlCard(r), fingerprintCard(r));
  return view;
}

/* ---------- loading: file picker, drag and drop, sample ---------- */
const reportRoot = document.getElementById("report") as HTMLElement;
const statusEl = document.getElementById("status") as HTMLElement;
const fileInput = document.getElementById("file") as HTMLInputElement;

function setStatus(message: string, isError = false): void {
  statusEl.textContent = message;
  statusEl.classList.toggle("error", isError);
}

function loadFromText(text: string, source: string): void {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    setStatus(source + " is not valid JSON — nothing was loaded.", true);
    return;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    setStatus(source + " is not a report object — nothing was loaded.", true);
    return;
  }
  reportRoot.replaceChildren(renderReport(parsed));
  setStatus("Showing " + source + ".");
}

async function loadFromFile(file: File): Promise<void> {
  try {
    loadFromText(await file.text(), file.name);
  } catch {
    setStatus("Could not read " + file.name + ".", true);
  }
}

fileInput.addEventListener("change", () => {
  const file = fileInput.files?.[0];
  if (file) void loadFromFile(file);
  fileInput.value = ""; // so picking the same file again fires change
});

document.getElementById("sample")?.addEventListener("click", () => {
  loadFromText(SAMPLE_JSON, "the sample report");
});

// Drop anywhere on the page, so there is no small target to aim at.
document.addEventListener("dragover", (event) => {
  event.preventDefault();
  document.body.classList.add("dragging");
});
document.addEventListener("dragleave", () => document.body.classList.remove("dragging"));
document.addEventListener("drop", (event) => {
  event.preventDefault();
  document.body.classList.remove("dragging");
  const file = event.dataTransfer?.files?.[0];
  if (file) void loadFromFile(file);
});
