import { describe, expect, it } from "vitest";
import { canonicalJson, fingerprint, merkleRoot } from "../src/fingerprint.js";

describe("canonicalJson", () => {
  it("is independent of key order and handles bigint", () => {
    expect(canonicalJson({ b: 1n, a: [2, { d: 1, c: 2 }] })).toBe(canonicalJson({ a: [2, { c: 2, d: 1 }], b: 1n }));
    expect(canonicalJson({ a: undefined, b: 1 })).toBe('{"b":1}');
  });
});

describe("fingerprint", () => {
  const lines = [{ mint: "A", v: 1n }, { mint: "B", v: 2n }, { mint: "C", v: 3n }];
  it("is stable", () => {
    expect(fingerprint(lines).root).toBe(fingerprint(lines.map((l) => ({ ...l }))).root);
  });
  it("changes when any line, or the order, changes", () => {
    const base = fingerprint(lines).root;
    expect(fingerprint([{ mint: "A", v: 1n }, { mint: "B", v: 9n }, { mint: "C", v: 3n }]).root).not.toBe(base);
    expect(fingerprint([...lines].reverse()).root).not.toBe(base);
    expect(fingerprint(lines.slice(0, 2)).root).not.toBe(base);
  });
  it("gives a fixed root for no lines and a single line root equal to its hash", () => {
    expect(merkleRoot([])).toMatch(/^[0-9a-f]{64}$/);
    const one = fingerprint([{ x: 1 }]);
    expect(one.root).toBe(one.lineHashes[0]);
  });
});
