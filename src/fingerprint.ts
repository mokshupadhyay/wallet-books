import { createHash } from "node:crypto";

/** Stable JSON: keys sorted, bigint as decimal string. Same input always gives the same bytes. */
export function canonicalJson(value: unknown): string {
  if (typeof value === "bigint") return JSON.stringify(value.toString());
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj).filter((k) => obj[k] !== undefined).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

const sha256 = (data: string): string => createHash("sha256").update(data).digest("hex");

export function lineHash(line: unknown): string {
  return sha256(canonicalJson(line));
}

/** Merkle root of the line hashes; an odd node is paired with itself. Empty input has a fixed root. */
export function merkleRoot(hashes: readonly string[]): string {
  if (hashes.length === 0) return sha256("empty");
  let level = [...hashes];
  while (level.length > 1) {
    const next: string[] = [];
    for (let i = 0; i < level.length; i += 2) {
      const left = level[i] as string;
      const right = level[i + 1] ?? left;
      next.push(sha256(left + right));
    }
    level = next;
  }
  return level[0] as string;
}

export function fingerprint(lines: readonly unknown[]): { lineHashes: string[]; root: string } {
  const lineHashes = lines.map(lineHash);
  return { lineHashes, root: merkleRoot(lineHashes) };
}
