import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { cell, toMarkdown } from "../src/markdown.js";
import { compareReports, type Report } from "../src/run.js";

const demo = JSON.parse(readFileSync(join(import.meta.dirname, "../examples/demo-report-2026-12-05.json"), "utf8")) as Report;

describe("Markdown statement", () => {
  it("makes hostile text safe for a table cell and a link", () => {
    expect(cell("a|b\nc")).toBe("a\\|b c");
    expect(cell("[x](javascript:alert(1))")).not.toMatch(/\[x\]\(/);
    expect(cell("<img src=x onerror=alert(1)>")).not.toMatch(/(^|[^\\])[<>]/); // every < and > is escaped
    expect(cell("")).toBe("n/a");
  });
  it("does not let a token name turn into a clickable link", () => {
    expect(cell("http://evil.io")).not.toContain("http://");
    expect(cell("www.evil.io")).not.toMatch(/(^|[^\\])www\./i);
    expect(cell("a@evil.io")).toContain("\\@");
  });
  it("carries the totals, the needs-a-check list, the attribution and the fingerprint", () => {
    const md = toMarkdown(demo);
    expect(md).toContain(`Trusted value | $${demo.totals.trustedUsd}`);
    expect(md).toContain("## Needs a check");
    expect(md).toContain("[Powered by Coingecko API](https://www.coingecko.com/en/api/)");
    expect(md).toContain("On-chain data provided by GeckoTerminal");
    expect(md).toContain(demo.fingerprint.root);
  });
  it("does not let a hostile token name break the table", () => {
    const evil = structuredClone(demo);
    evil.holdings[0]!.symbol = "x|y\n| fake | row |";
    const row = toMarkdown(evil).split("\n").find((l) => l.includes("fake"))!;
    expect(row.startsWith("| x\\|y")).toBe(true);
  });
});

describe("verify: compareReports", () => {
  it("is not fooled by a holding edited without fixing the fingerprint, or by edited totals", () => {
    const edited = structuredClone(demo);
    edited.holdings[0]!.valueUsd = "1.00"; // fingerprint.root left alone
    edited.totals.trustedUsd = "1.00";
    const r = compareReports(edited, structuredClone(demo));
    expect(r.same).toBe(false);
    expect(r.differences.map((d) => d.what).join("|")).toMatch(/was edited/);
    expect(r.differences.map((d) => d.what).join("|")).toMatch(/totals\.trustedUsd/);
  });
  it("is the same for identical reports", () => {
    expect(compareReports(demo, structuredClone(demo))).toEqual({ same: true, differences: [] });
  });
  it("names what changed when a price or a balance differs", () => {
    const fresh = structuredClone(demo);
    fresh.holdings[0]!.priceUsd = "9.99";
    fresh.holdings[1]!.balance = "1";
    fresh.fingerprint.root = "0".repeat(64);
    const r = compareReports(demo, fresh);
    expect(r.same).toBe(false);
    expect(r.differences.map((d) => d.what).join("|")).toMatch(/priceUsd.*9\.99/);
    expect(r.differences.some((d) => d.what.startsWith("balance"))).toBe(true);
  });
});
