import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Wording from Coingecko's attribution guide (brand.coingecko.com/resources/attribution-guide, read 11 Dec 2026): a linked text,
 * visible and close to the data. Pool prices come from the onchain (GeckoTerminal) endpoints and have their own line.
 */
export const ATTRIBUTION = "Powered by Coingecko API";
export const ATTRIBUTION_URL = "https://www.coingecko.com/en/api/";
export const ONCHAIN_ATTRIBUTION = "On-chain data provided by GeckoTerminal";
export const ONCHAIN_ATTRIBUTION_URL = "https://www.geckoterminal.com";
export const PRO_BASE = "https://pro-api.coingecko.com/api/v3";

export interface CgOptions {
  apiKey: string;
  baseUrl?: string;
  keyHeader?: string; // "x-cg-pro-api-key" for the Pro host, "x-cg-demo-api-key" for the free host
  cacheDir?: string; // responses are kept here so a second run makes no calls
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  maxAttempts?: number;
}

/** Thin, polite Coingecko client. The key goes only in a header: never in a URL, a cache key, a log or an error. */
export class Coingecko {
  readonly calls = { network: 0, cached: 0 };
  constructor(private readonly o: CgOptions) {
    if (!o.apiKey) throw new Error("COINGECKO_API_KEY is empty. Put it in .env (see .env.example).");
  }

  /** GET a path with query params. Resolves undefined on 404 ("not found" is an answer, not an error). */
  async get<T>(path: string, params: Record<string, string | number> = {}): Promise<T | undefined> {
    const query = Object.entries(params).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`).join("&");
    const url = `${this.o.baseUrl ?? PRO_BASE}${path}${query ? "?" + query : ""}`;
    const cacheFile = this.o.cacheDir ? join(this.o.cacheDir, createHash("sha256").update(`${this.o.baseUrl ?? PRO_BASE}${path}?${query}`).digest("hex") + ".json") : undefined;
    if (cacheFile && existsSync(cacheFile)) {
      this.calls.cached++;
      const hit = JSON.parse(readFileSync(cacheFile, "utf8")) as { body: T | null };
      return hit.body ?? undefined;
    }
    const f = this.o.fetchImpl ?? fetch;
    const sleep = this.o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    const max = this.o.maxAttempts ?? 6;
    for (let attempt = 1; ; attempt++) {
      this.calls.network++;
      const res = await f(url, { headers: { accept: "application/json", [this.o.keyHeader ?? "x-cg-pro-api-key"]: this.o.apiKey } });
      if (res.status === 429 || res.status >= 500) {
        if (attempt >= max) throw new Error(`Coingecko ${path}: HTTP ${res.status} after ${attempt} attempts`);
        const retryAfter = Number(res.headers.get("retry-after"));
        await sleep(Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : Math.min(15_000, 1000 * 2 ** attempt));
        continue;
      }
      if (res.status === 401 || res.status === 403) throw new Error(`Coingecko ${path}: HTTP ${res.status}. The key was rejected, or the plan does not include this endpoint.`);
      let body: T | undefined;
      if (res.status === 404) body = undefined;
      else if (!res.ok) throw new Error(`Coingecko ${path}: HTTP ${res.status}`);
      else body = (await res.json()) as T;
      if (cacheFile) {
        mkdirSync(this.o.cacheDir!, { recursive: true });
        writeFileSync(cacheFile, JSON.stringify({ body: body ?? null }));
      }
      return body;
    }
  }
}
