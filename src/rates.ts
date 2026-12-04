import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export type Rates = Record<string, string>;

const DEFAULT_PATH = fileURLToPath(new URL("../rates.json", import.meta.url));

/** Loads fixed rates from rates.json (keys starting with "_" are comments). */
export function loadRates(path = DEFAULT_PATH): Rates {
  const raw = JSON.parse(readFileSync(path, "utf8")) as Record<string, string>;
  return Object.fromEntries(Object.entries(raw).filter(([key]) => !key.startsWith("_")));
}
