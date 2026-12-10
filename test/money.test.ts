import { describe, expect, it } from "vitest";
import { amountToString, decimalToScaled, usdToString, valueOf } from "../src/money.js";

describe("decimalToScaled", () => {
  it("converts plain prices exactly", () => {
    expect(decimalToScaled("1.5")).toBe(1_500_000_000_000n);
    expect(decimalToScaled(0)).toBe(0n);
    expect(decimalToScaled("0.000000000001")).toBe(1n);
  });
  it("handles tiny numbers that JSON prints in exponent form", () => {
    expect(decimalToScaled(1e-7)).toBe(100_000n);
    expect(decimalToScaled("1e-7")).toBe(100_000n);
  });
  it("rounds half up past 12 places", () => {
    expect(decimalToScaled("0.0000000000005")).toBe(1n);
    expect(decimalToScaled("0.0000000000004")).toBe(0n);
  });
  it("rejects negative or non-finite prices", () => {
    expect(() => decimalToScaled(-1)).toThrow();
    expect(() => decimalToScaled(Number.NaN)).toThrow();
    expect(() => decimalToScaled(Infinity)).toThrow();
  });
});

describe("valueOf", () => {
  it("multiplies raw units by a scaled price with no float error", () => {
    // 0.1 token (9 decimals) at $0.2 is $0.02, not 0.020000000000000004
    expect(valueOf(100_000_000n, 9, decimalToScaled(0.2))).toBe(decimalToScaled("0.02"));
  });
  it("is symmetric for negative amounts", () => {
    const p = decimalToScaled("1.2345");
    expect(valueOf(-5_000_000n, 6, p)).toBe(-valueOf(5_000_000n, 6, p));
  });
});

describe("formatting", () => {
  it("formats USD with rounding half away from zero", () => {
    expect(usdToString(decimalToScaled("1234.565"))).toBe("1234.57");
    expect(usdToString(-decimalToScaled("0.005"))).toBe("-0.01");
    expect(usdToString(0n)).toBe("0.00");
  });
  it("formats token amounts without trailing zeros", () => {
    expect(amountToString(1_500_000_000n, 9)).toBe("1.5");
    expect(amountToString(-250n, 2)).toBe("-2.5");
    expect(amountToString(7n, 0)).toBe("7");
  });
});
