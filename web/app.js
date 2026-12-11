"use strict";
(() => {
  // web/app.ts
  var NA = "n/a";
  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== void 0) node.textContent = text;
    return node;
  }
  var obj = (v) => typeof v === "object" && v !== null && !Array.isArray(v) ? v : {};
  var str = (v) => typeof v === "string" && v.trim() !== "" ? v : null;
  var num = (v) => typeof v === "number" && isFinite(v) ? v : null;
  var list = (v) => Array.isArray(v) ? v : [];
  function group(raw) {
    const negative = raw.charAt(0) === "-";
    const [whole, fraction] = (negative ? raw.slice(1) : raw).split(".");
    let digits = whole;
    if (whole.length <= 40) {
      digits = "";
      for (let i = 0; i < whole.length; i++) digits += (i > 0 && (whole.length - i) % 3 === 0 ? "," : "") + whole.charAt(i);
    }
    return (negative ? "-" : "") + digits + (fraction === void 0 ? "" : "." + fraction);
  }
  function usd(v) {
    const s = str(v);
    if (s === null) return NA;
    const g = group(s);
    return g.charAt(0) === "-" ? "-$" + g.slice(1) : "$" + g;
  }
  var amount = (v) => str(v) === null ? NA : group(str(v));
  var count = (v) => num(v) === null ? NA : String(num(v));
  var shorten = (s, head = 6, tail = 4) => s.length <= head + tail + 1 ? s : s.slice(0, head) + "\u2026" + s.slice(-tail);
  function copyButton(value) {
    const btn = el("button", "copy", "Copy");
    btn.type = "button";
    btn.addEventListener("click", (event) => {
      event.stopPropagation();
      void copyValue(value, btn);
    });
    return btn;
  }
  async function copyValue(text, btn) {
    let ok = false;
    try {
      await navigator.clipboard.writeText(text);
      ok = true;
    } catch {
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
    window.setTimeout(() => {
      btn.textContent = "Copy";
    }, 1500);
  }
  var B58 = /^[1-9A-HJ-NP-Za-km-z]{32,100}$/;
  function explorer(kind, id, label) {
    if (id !== null && B58.test(id)) {
      const a = el("a", "ext", label);
      a.href = `https://solscan.io/${kind}/${id}`;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      return a;
    }
    return el("span", void 0, label);
  }
  var signed = (v) => {
    const s = str(v);
    if (s === null) return NA;
    return (s.charAt(0) === "-" ? "" : "+") + group(s);
  };
  var SOURCE_LABEL = { coin: "coin", pool: "onchain pool" };
  function headerCard(r) {
    const card = el("section", "card head-card");
    const top = el("div", "head-top");
    const wallet = str(r.wallet);
    const addr = el("span", "addr mono", wallet === null ? NA : shorten(wallet));
    if (wallet !== null) addr.title = wallet;
    top.append(addr);
    if (wallet !== null) top.append(explorer("account", wallet, "Open in Solscan"));
    card.append(top);
    const facts = el("p", "head-facts");
    facts.append("As of ", el("strong", void 0, str(r.asOf) ?? NA));
    facts.append(" \xB7 ", el("strong", void 0, count(r.transactionsRead)), " transactions read");
    card.append(facts);
    const cont = obj(r.continuity);
    if (num(cont.linksChecked) !== null) {
      const breaks = list(cont.breaks).length;
      card.append(el("p", breaks === 0 ? "note ok" : "warning", breaks === 0 ? `Ledger check passed: ${count(cont.linksChecked)} links between consecutive transactions, each balance before matches the balance after the one before.` : `Ledger check found ${breaks} possible missing transactions out of ${count(cont.linksChecked)} links. Balances may be off.`));
    }
    if (r.truncated === true) {
      const since = typeof r.pnlStartsAt === "string" ? r.pnlStartsAt : "";
      card.append(el("p", "warning", since ? `Only the newest transactions were read. Balances and values on this date are exact. Profit and loss counts only from ${since}.` : "History was cut short: older transactions are not included."));
    }
    return card;
  }
  function totalsCard(r) {
    const totals = obj(r.totals);
    const card = el("section", "card");
    const grid = el("div", "totals");
    const side = (label, value, trusted) => {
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
  function attribution() {
    const p = el("p", "attribution");
    const link = (text, href) => {
      const a = el("a", "ext", text);
      a.href = href;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      return a;
    };
    p.append("Prices: ", link("Powered by Coingecko API", "https://www.coingecko.com/en/api/"), ". Pool prices: ", link("On-chain data provided by GeckoTerminal", "https://www.geckoterminal.com"), ".");
    return p;
  }
  function checkCard(r) {
    const rows = list(r.holdings).map(obj);
    const flagged = rows.filter((h) => h.trusted !== true && str(h.valueUsd) !== null);
    const unpriced = rows.filter((h) => str(h.valueUsd) === null).length;
    if (flagged.length === 0 && unpriced === 0) return null;
    const card = el("section", "card check-card");
    card.append(el("h2", void 0, "Needs a check"));
    card.append(el("p", "note", "These values are in the All priced total but not in the Trusted total, because the price has a warning."));
    const ul = el("ul", "check-list");
    for (const h of flagged) {
      const li = el("li");
      const name = str(h.symbol) ?? shorten(str(h.mint) ?? NA);
      li.append(el("strong", void 0, name), " ", el("span", "check-value", usd(h.valueUsd)), " ");
      for (const f of list(h.flags).map(obj)) if (f.blocksTrust !== false) li.append(el("span", "flag-code", str(f.code) ?? "FLAG"), " ", el("span", "flag-detail", (str(f.detail) ?? "") + " "));
      ul.append(li);
    }
    card.append(ul);
    if (unpriced > 0) card.append(el("p", "note", `${unpriced} more holdings have no price at all and are not counted in either total. Use the filter "No price" below to see them.`));
    return card;
  }
  var COLUMNS = [
    ["Token", ""],
    ["Balance", "num"],
    ["Price (USD)", "num"],
    ["Value (USD)", "num"],
    ["Price source", ""],
    ["Trust", ""]
  ];
  function holdingsCard(r) {
    const card = el("section", "card");
    card.append(el("h2", void 0, "Holdings"));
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
    for (const [v, label] of [["all", "All holdings"], ["trusted", "Trusted"], ["check", "Needs a check"], ["unpriced", "No price"]]) {
      const o = el("option", void 0, label);
      o.value = v;
      mode.append(o);
    }
    const sort = el("select");
    sort.setAttribute("aria-label", "Sort holdings");
    for (const [v, label] of [["value", "Largest value first"], ["name", "Name A to Z"]]) {
      const o = el("option", void 0, label);
      o.value = v;
      sort.append(o);
    }
    const tools = el("div", "tools");
    tools.append(search, mode, sort);
    card.append(tools, attribution());
    const head = el("tr");
    for (const [label, cls] of COLUMNS) {
      const th = el("th", cls || void 0, label);
      th.scope = "col";
      head.append(th);
    }
    const thead = el("thead");
    thead.append(head);
    const tbody = el("tbody");
    const shown = el("p", "note");
    const nameOf = (h) => (str(h.symbol) ?? str(h.mint) ?? "").toLowerCase();
    const render = () => {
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
  function holdingRows(h) {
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
      el("td", void 0, source === null ? NA : SOURCE_LABEL[source] ?? source),
      trustCell
    );
    const subRow = (node) => {
      const td = el("td");
      td.colSpan = COLUMNS.length;
      td.append(node);
      const tr = el("tr", "sub-row");
      tr.append(td);
      return tr;
    };
    const out = [row];
    const flags = list(h.flags).map(obj);
    if (flags.length > 0) {
      const ul = el("ul", "flags");
      for (const flag of flags) {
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
    const flip = () => {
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
  function evidenceBox(h) {
    const box = el("div", "evidence");
    const line = (key, value) => {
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
  function pnlCard(r) {
    const pnl = obj(r.pnl);
    const card = el("section", "card");
    card.append(el("h2", void 0, "Change in market value since received"));
    const grid = el("div", "pnl");
    const cell = (label, value) => {
      const box = el("div", "pnl-item");
      box.append(el("div", "total-label", label), el("div", "pnl-value", value));
      grid.append(box);
    };
    cell("Realized (sold)", usd(pnl.realizedUsd));
    cell("Unrealized (still held)", usd(pnl.unrealizedUsd));
    cell("Disposals with unknown cost", count(pnl.unknownBasisDisposals));
    cell("Open lots", count(pnl.openLots));
    card.append(grid);
    const shortfall = list(pnl.shortfallMints).filter((m) => typeof m === "string");
    if (shortfall.length > 0) {
      card.append(el("p", "warning", "More was sold than the history shows for: " + shortfall.join(", ")));
    }
    card.append(el("p", "fineprint", (str(pnl.basis) ?? "Every inflow counts as bought at the market price when it arrived.") + " Matching is first in, first out."));
    return card;
  }
  var TX_PAGE = 100;
  function transactionsCard(r) {
    const ledger = obj(r.ledger);
    const all = list(ledger.transactions).map(obj);
    if (all.length === 0) return null;
    const card = el("section", "card");
    card.append(el("h2", void 0, "Transactions"));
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
    const render = () => {
      const view = all.filter((t) => box.checked || t.afterDate !== true);
      tbody.replaceChildren(...view.slice(0, limit).map(txRow));
      more.hidden = view.length <= limit;
      more.textContent = `Show all ${view.length}`;
    };
    more.addEventListener("click", () => {
      limit = Number.MAX_SAFE_INTEGER;
      render();
    });
    box.addEventListener("change", () => {
      limit = TX_PAGE;
      render();
    });
    const head = el("tr");
    for (const label2 of ["Time (UTC)", "Transaction", "Changes"]) {
      const th = el("th", void 0, label2);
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
  function txRow(t) {
    const tr = el("tr", t.afterDate === true ? "tx-after" : void 0);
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
      line.append(el("span", amt !== null && amt.charAt(0) === "-" ? "out" : "in", signed(c.amount)), " ", el("strong", void 0, str(c.symbol) ?? shorten(str(c.mint) ?? NA)));
      line.append(" ", el("span", "tx-usd", str(c.valueUsd) === null ? "no price" : usd(c.valueUsd)));
      changes.append(line);
    }
    tr.append(changes);
    return tr;
  }
  function fingerprintCard(r) {
    const fp = obj(r.fingerprint);
    const card = el("section", "card");
    card.append(el("h2", void 0, "Fingerprint"));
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
    card.append(el(
      "p",
      "fineprint",
      "Run books verify report.json to read the chain and Coingecko again and compare the holdings fingerprint. A match means the same balances, prices and flags."
    ));
    return card;
  }
  function renderReport(raw) {
    const r = obj(raw);
    const view = el("div", "report");
    for (const part of [headerCard(r), totalsCard(r), checkCard(r), holdingsCard(r), transactionsCard(r), pnlCard(r), fingerprintCard(r)]) if (part) view.append(part);
    return view;
  }
  var reportRoot = document.getElementById("report");
  var statusEl = document.getElementById("status");
  var fileInput = document.getElementById("file");
  function setStatus(message, isError = false) {
    statusEl.textContent = message;
    statusEl.classList.toggle("error", isError);
  }
  function loadFromText(text, source) {
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      setStatus(source + " is not valid JSON \u2014 nothing was loaded.", true);
      return;
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      setStatus(source + " is not a report object \u2014 nothing was loaded.", true);
      return;
    }
    reportRoot.replaceChildren(renderReport(parsed));
    setStatus("Showing " + source + ".");
  }
  async function loadFromFile(file) {
    try {
      loadFromText(await file.text(), file.name);
    } catch {
      setStatus("Could not read " + file.name + ".", true);
    }
  }
  fileInput.addEventListener("change", () => {
    const file = fileInput.files?.[0];
    if (file) void loadFromFile(file);
    fileInput.value = "";
  });
  async function loadDemo(automatic) {
    try {
      const res = await fetch("demo-report.json");
      if (!res.ok) throw new Error(String(res.status));
      loadFromText(await res.text(), "the demo wallet report (a public DAO vault on 5 Dec 2026)");
    } catch {
      setStatus(automatic ? "Choose a report.json, or open this page from a web server to see the demo wallet." : "The demo report could not be loaded. Choose a report.json instead.", !automatic);
    }
  }
  document.getElementById("demo")?.addEventListener("click", () => {
    void loadDemo(false);
  });
  if (location.protocol === "http:" || location.protocol === "https:") void loadDemo(true);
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
})();
