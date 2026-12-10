// Money is never float arithmetic. Token amounts are bigint raw units; USD prices are bigint
// scaled by 1e12 (USD_SCALE). Prices arrive from the API as JSON numbers, so they are converted
// once, at the edge, from their exact decimal expansion with an explicit rounding rule.

export const USD_SCALE = 12;
const TEN = 10n;

export function pow10(n: number): bigint {
  return TEN ** BigInt(n);
}

/** Convert a non-negative price (number or decimal string) to a bigint scaled by 10^scale, rounding half up. */
export function decimalToScaled(value: number | string, scale = USD_SCALE): bigint {
  let text: string;
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value < 0) throw new Error(`bad price: ${value}`);
    text = value.toFixed(Math.min(scale + 8, 100)); // exact decimal expansion, never exponent form
  } else if (/^\d+(\.\d+)?$/.test(value)) {
    text = value;
  } else {
    return decimalToScaled(Number(value), scale); // exponent form such as "1e-7"
  }
  const [whole = "0", frac = ""] = text.split(".");
  const kept = frac.slice(0, scale).padEnd(scale, "0");
  let result = BigInt(whole) * pow10(scale) + BigInt(kept || "0");
  const next = frac.charAt(scale);
  if (next !== "" && next >= "5") result += 1n;
  return result;
}

/** raw token amount (can be negative) x unit price (scaled) -> USD scaled, rounded half away from zero. */
export function valueOf(raw: bigint, decimals: number, priceScaled: bigint): bigint {
  const num = raw * priceScaled;
  const den = pow10(decimals);
  const half = den / 2n;
  return num >= 0n ? (num + half) / den : -((-num + half) / den);
}

/** Show a scaled USD amount as text with `places` decimals (default 2), rounded half away from zero. */
export function usdToString(scaled: bigint, places = 2, scale = USD_SCALE): string {
  const neg = scaled < 0n;
  const abs = neg ? -scaled : scaled;
  const drop = pow10(scale - places);
  const rounded = (abs + drop / 2n) / drop;
  const base = pow10(places);
  const whole = rounded / base;
  const frac = (rounded % base).toString().padStart(places, "0");
  return `${neg ? "-" : ""}${whole}${places > 0 ? "." + frac : ""}`;
}

/** Show a raw token amount with its decimals, trimming trailing zeros. */
export function amountToString(raw: bigint, decimals: number): string {
  const neg = raw < 0n;
  const abs = neg ? -raw : raw;
  const base = pow10(decimals);
  const whole = abs / base;
  const frac = (abs % base).toString().padStart(decimals, "0").replace(/0+$/, "");
  return `${neg ? "-" : ""}${whole}${frac ? "." + frac : ""}`;
}
