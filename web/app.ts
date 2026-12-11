/// <reference lib="es2022" />
/* Wallet Books — offline viewer for a "Wallet Books" Solana report.
 *
 * Loaded from a local report.json (picker or drop), or the demo wallet's report
 * (demo-report.json next to this page). No network request except that file.
 *
 * Two rules shape most of this file:
 *  - Money is a decimal string. We only add thousands separators to the digits,
 *    never parseFloat, so nothing gets re-rounded or re-computed for display.
 *  - Every string from the report is untrusted, so it enters the DOM through
 *    textContent (el() does that) and never through innerHTML.
 */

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
  // Linear on purpose: a hostile report can hold a huge digit string, and a regex here once took seconds on it.
  let digits = whole;
  if (whole.length <= 40) {
    digits = "";
    for (let i = 0; i < whole.length; i++) digits += (i > 0 && (whole.length - i) % 3 === 0 ? "," : "") + whole.charAt(i);
  }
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

/** Explorer links are built only from strings that look like base58 addresses or signatures; anything else is shown as plain text. */
const B58 = /^[1-9A-HJ-NP-Za-km-z]{32,100}$/;
function explorer(kind: "tx" | "token" | "account", id: string | null, label: string): HTMLElement {
  if (id !== null && B58.test(id)) {
    const a = el("a", "ext", label);
    a.href = `https://solscan.io/${kind}/${id}`;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    return a;
  }
  return el("span", undefined, label);
}

/** A signed token amount for the transaction list: "+1,234" or "-5". */
const signed = (v: unknown): string => {
  const s = str(v);
  if (s === null) return NA;
  return (s.charAt(0) === "-" ? "" : "+") + group(s);
};

const SOURCE_LABEL: Record<string, string> = { coin: "coin", pool: "onchain pool" };

/* ---------- 1. header ---------- */
function headerCard(r: Json): HTMLElement {
  const card = el("section", "card head-card");
  const top = el("div", "head-top");

  const wallet = str(r.wallet);
  const addr = el("span", "addr mono", wallet === null ? NA : shorten(wallet));
  if (wallet !== null) addr.title = wallet; // full address on hover
  top.append(addr);
  if (wallet !== null) top.append(explorer("account", wallet, "Open in Solscan"));
  card.append(top);

  const facts = el("p", "head-facts");
  facts.append("As of ", el("strong", undefined, str(r.asOf) ?? NA));
  facts.append(" · ", el("strong", undefined, count(r.transactionsRead)), " transactions read");
  card.append(facts);

  const cont = obj(r.continuity);
  if (num(cont.linksChecked) !== null) {
    const breaks = list(cont.breaks).length;
    card.append(el("p", breaks === 0 ? "note ok" : "warning", breaks === 0
      ? `Ledger check passed: ${count(cont.linksChecked)} links between consecutive transactions, each balance before matches the balance after the one before.`
      : `Ledger check found ${breaks} possible missing transactions out of ${count(cont.linksChecked)} links. Balances may be off.`));
  }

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
  card.append(note, attribution());
  const rec = obj(r.reconciliation);
  if (str(rec.rowsSumUsd) !== null) {
    card.append(el("p", "note", `Rows add up to ${usd(rec.rowsSumUsd)}; the total is ${usd(rec.totalUsd)} (difference ${usd(rec.differenceUsd)}). ${str(rec.note) ?? ""}`));
  }
  return card;
}

/** Coingecko's guide asks for a visible, linked attribution close to the data (brand.coingecko.com/resources/attribution-guide). */
function attribution(): HTMLElement {
  const p = el("p", "attribution");
  const link = (text: string, href: string): HTMLElement => {
    const a = el("a", "ext", text);
    a.href = href;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    return a;
  };
  p.append("Prices: ", link("Powered by Coingecko API", "https://www.coingecko.com/en/api/"), ". Pool prices: ", link("On-chain data provided by GeckoTerminal", "https://www.geckoterminal.com"), ".");
  return p;
}

/* ---------- 2b. what needs a check, before the long table ---------- */
function checkCard(r: Json): HTMLElement | null {
  const rows = list(r.holdings).map(obj);
  const flagged = rows.filter((h) => h.trusted !== true && str(h.valueUsd) !== null);
  const unpriced = rows.filter((h) => str(h.valueUsd) === null).length;
  if (flagged.length === 0 && unpriced === 0) return null;
  const card = el("section", "card check-card");
  card.append(el("h2", undefined, "Needs a check"));
  card.append(el("p", "note", "These values are in the All priced total but not in the Trusted total, because the price has a warning."));
  const ul = el("ul", "check-list");
  for (const h of flagged) {
    const li = el("li");
    const name = str(h.symbol) ?? shorten(str(h.mint) ?? NA);
    li.append(el("strong", undefined, name), " ", el("span", "check-value", usd(h.valueUsd)), " ");
    for (const f of list(h.flags).map(obj)) if (f.blocksTrust !== false) li.append(el("span", "flag-code", str(f.code) ?? "FLAG"), " ", el("span", "flag-detail", (str(f.detail) ?? "") + " "));
    ul.append(li);
  }
  card.append(ul);
  if (unpriced > 0) card.append(el("p", "note", `${unpriced} more holdings have no price at all and are not counted in either total. Use the filter "No price" below to see them.`));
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

  const search = el("input", "search");
  search.type = "search";
  search.placeholder = "Search token or address";
  search.setAttribute("aria-label", "Search holdings");
  const mode = el("select");
  mode.setAttribute("aria-label", "Filter holdings");
  for (const [v, label] of [["all", "All holdings"], ["trusted", "Trusted"], ["check", "Needs a check"], ["unpriced", "No price"]] as const) {
    const o = el("option", undefined, label);
    o.value = v;
    mode.append(o);
  }
  const sort = el("select");
  sort.setAttribute("aria-label", "Sort holdings");
  for (const [v, label] of [["value", "Largest value first"], ["name", "Name A to Z"]] as const) {
    const o = el("option", undefined, label);
    o.value = v;
    sort.append(o);
  }
  const tools = el("div", "tools");
  tools.append(search, mode, sort);
  card.append(tools, attribution());

  const head = el("tr");
  for (const [label, cls] of COLUMNS) {
    const th = el("th", cls || undefined, label);
    th.scope = "col";
    head.append(th);
  }
  const thead = el("thead");
  thead.append(head);
  const tbody = el("tbody");
  const shown = el("p", "note");

  const nameOf = (h: Json): string => (str(h.symbol) ?? str(h.mint) ?? "").toLowerCase();
  const render = (): void => {
    const q = search.value.trim().toLowerCase();
    let view = rows.filter((h) => {
      if (q && !(nameOf(h).includes(q) || (str(h.mint) ?? "").toLowerCase().includes(q))) return false;
      if (mode.value === "trusted") return h.trusted === true;
      if (mode.value === "check") return h.trusted !== true && str(h.valueUsd) !== null;
      if (mode.value === "unpriced") return str(h.valueUsd) === null;
      return true;
    });
    if (sort.value === "name") view = [...view].sort((a, b) => nameOf(a).localeCompare(nameOf(b)));
    tbody.replaceChildren(...view.flatMap(holdingRows));
    shown.textContent = `Showing ${view.length} of ${rows.length} holdings.`;
  };
  search.addEventListener("input", render);
  mode.addEventListener("change", render);
  sort.addEventListener("change", render);
  render();

  const table = el("table");
  table.append(thead, tbody);
  const scroller = el("div", "table-scroll");
  scroller.append(table);
  card.append(scroller, shown);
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
  const pt = str(h.priceTime);
  if (pt !== null) line("Price time", pt.replace("T", " ").slice(0, 16) + " UTC" + (str(h.priceBasis) ? " (" + str(h.priceBasis) + ")" : ""));
  const proof = obj(h.proof);
  if (str(proof.onDate) !== null) {
    line("Balance proof", `on chain now ${amount(proof.nowOnChain)}, minus changes since ${amount(proof.changesAfter)}, equals ${amount(proof.onDate)} on this date`);
  }
  const liquidity = num(h.liquidityUsd);
  if (liquidity !== null) line("Liquidity", "$" + group(String(liquidity)));

  const mint = str(h.mint);
  const mintValue = el("span");
  mintValue.append(str(mint) ?? NA);
  if (mint !== null) mintValue.append(copyButton(mint), " ", explorer("token", mint, "Solscan"));
  line("Mint", mintValue);
  return box;
}

/* ---------- 4. P&L ---------- */
function pnlCard(r: Json): HTMLElement {
  const pnl = obj(r.pnl);
  const card = el("section", "card");
  card.append(el("h2", undefined, "Change in market value since received"));

  const grid = el("div", "pnl");
  const cell = (label: string, value: string): void => {
    const box = el("div", "pnl-item");
    box.append(el("div", "total-label", label), el("div", "pnl-value", value));
    grid.append(box);
  };
  cell("Realized (sold)", usd(pnl.realizedUsd));
  cell("Unrealized (still held)", usd(pnl.unrealizedUsd));
  cell("Disposals with unknown cost", count(pnl.unknownBasisDisposals));
  cell("Open lots", count(pnl.openLots));
  card.append(grid);

  const shortfall = list(pnl.shortfallMints).filter((m): m is string => typeof m === "string");
  if (shortfall.length > 0) {
    card.append(el("p", "warning", "More was sold than the history shows for: " + shortfall.join(", ")));
  }
  card.append(el("p", "fineprint", (str(pnl.basis) ?? "Every inflow counts as bought at the market price when it arrived.") + " Matching is first in, first out."));
  return card;
}

/* ---------- 4b. transactions ---------- */
const TX_PAGE = 100;

function transactionsCard(r: Json): HTMLElement | null {
  const ledger = obj(r.ledger);
  const all = list(ledger.transactions).map(obj);
  if (all.length === 0) return null;
  const card = el("section", "card");
  card.append(el("h2", undefined, "Transactions"));
  card.append(el("p", "note", `${count(ledger.inRange)} transactions up to ${str(r.asOf) ?? "the date"}. ${count(ledger.afterDate)} later ones were read too: the chain's balance now minus those is how the balance on the date is worked out.`));

  card.append(attribution());
  const box = el("input");
  box.type = "checkbox";
  const label = el("label", "check-toggle");
  label.append(box, " Show the later transactions as well");
  card.append(label);

  const tbody = el("tbody");
  const more = el("button", "btn ghost");
  more.type = "button";
  let limit = TX_PAGE;
  const render = (): void => {
    const view = all.filter((t) => box.checked || t.afterDate !== true);
    tbody.replaceChildren(...view.slice(0, limit).map(txRow));
    more.hidden = view.length <= limit;
    more.textContent = `Show all ${view.length}`;
  };
  more.addEventListener("click", () => { limit = Number.MAX_SAFE_INTEGER; render(); });
  box.addEventListener("change", () => { limit = TX_PAGE; render(); });

  const head = el("tr");
  for (const label of ["Time (UTC)", "Transaction", "Changes"]) {
    const th = el("th", undefined, label);
    th.scope = "col";
    head.append(th);
  }
  const thead = el("thead");
  thead.append(head);
  const table = el("table", "tx");
  table.append(thead, tbody);
  const scroller = el("div", "table-scroll");
  scroller.append(table);
  card.append(scroller, more);
  render();
  return card;
}

function txRow(t: Json): HTMLElement {
  const tr = el("tr", t.afterDate === true ? "tx-after" : undefined);
  const time = str(t.time);
  tr.append(el("td", "mono nowrap", time === null ? NA : time.replace("T", " ").slice(0, 16)));
  const sig = str(t.signature);
  const sigCell = el("td", "mono");
  sigCell.append(explorer("tx", sig, sig === null ? NA : shorten(sig, 8, 6)));
  tr.append(sigCell);
  const changes = el("td");
  for (const c of list(t.changes).map(obj)) {
    const line = el("div", "change");
    const amt = str(c.amount);
    line.append(el("span", amt !== null && amt.charAt(0) === "-" ? "out" : "in", signed(c.amount)), " ", el("strong", undefined, str(c.symbol) ?? shorten(str(c.mint) ?? NA)));
    line.append(" ", el("span", "tx-usd", str(c.valueUsd) === null ? "no price" : usd(c.valueUsd)));
    changes.append(line);
  }
  tr.append(changes);
  return tr;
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

  card.append(el("p", "linecount", "Holdings covered: " + count(fp.lineCount)));
  const ledgerRoot = str(fp.ledgerRoot);
  if (ledgerRoot !== null) {
    const lr = el("div", "fingerprint");
    lr.append(el("code", "root mono", ledgerRoot), copyButton(ledgerRoot));
    card.append(el("p", "linecount", "Transactions up to the date:"), lr);
  }
  card.append(el("p", "fineprint",
    "Run books verify report.json to read the chain and Coingecko again and compare the holdings fingerprint. A match means the same balances, prices and flags."));
  return card;
}

function renderReport(raw: unknown): HTMLElement {
  const r = obj(raw);
  const view = el("div", "report");
  for (const part of [headerCard(r), totalsCard(r), checkCard(r), holdingsCard(r), transactionsCard(r), pnlCard(r), fingerprintCard(r)]) if (part) view.append(part);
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

async function loadDemo(automatic: boolean): Promise<void> {
  try {
    const res = await fetch("demo-report.json");
    if (!res.ok) throw new Error(String(res.status));
    loadFromText(await res.text(), "the demo wallet report (a public DAO vault on 5 Dec 2026)");
  } catch {
    setStatus(automatic ? "Choose a report.json, or open this page from a web server to see the demo wallet." : "The demo report could not be loaded. Choose a report.json instead.", !automatic);
  }
}
document.getElementById("demo")?.addEventListener("click", () => { void loadDemo(false); });
if (location.protocol === "http:" || location.protocol === "https:") void loadDemo(true);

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
