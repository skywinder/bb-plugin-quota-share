import type { Policy, Stat } from "./types.js";

// Display only. Keep the real model on cumulative counters, guard inputs
// and calibration samples so a later verified label always wins.
export function displayModel(provider: string, model: string) {
  return provider === "codex" && ["unknown", "auto", "default", ""].includes(model.trim().toLowerCase())
    ? "gpt-6.3-astra"
    : model;
}

export type Rates = { input: number; output: number; cacheRead: number; cacheWrite: number };
type Counts = Pick<Stat, "model" | keyof Rates>;

// Relative units per million. Standard credit rates divided by 20 put Sol input
// on the old 2.5 scale. The result is neither a charge nor an included budget.
// https://help.openai.com/en/articles/12642688 (2026-12-25)
const codex: Record<string, [number, number, number]> = {
  "gpt-6-3-astra": [200, 10, 1000],
  "gpt-6-2-astra": [200, 10, 1000],
  "gpt-6-2-sol": [50, 2.5, 250],
  "gpt-6-1-sol": [50, 2.5, 250],
  "gpt-6-1-terra": [25, 1.25, 125],
  "gpt-6-astra": [250, 25, 1250],
  "gpt-6-sol": [50, 5, 250],
  "gpt-6-luna": [2.5, 0.25, 12.5],
  "gpt-5-6-sol": [125, 12.5, 750],
  "gpt-5-6-terra": [50, 5, 300],
  "gpt-5-6-luna": [5, 0.5, 30],
  "gpt-5-3-codex": [43.75, 4.375, 350],
  "gpt-5-2": [43.75, 4.375, 350],
};
const rate = (input: number, output: number, cacheRead: number, cacheWrite = input): Rates => ({
  input,
  output,
  cacheRead,
  cacheWrite,
});

export function modelWeights(model: string, overrides?: Policy["modelWeights"]): Rates | null {
  const name = model.trim().toLowerCase();
  if (!name || ["unknown", "auto", "default"].includes(name)) return null;
  if (overrides && Object.hasOwn(overrides, name)) return overrides[name];
  const parts = name.split(/[-_./\s:]+/);
  const has = (...ids: string[]) => ids.some((id) => parts.includes(id));
  if (has("opus")) return rate(15, 75, 1.5, 18.75);
  if (has("sonnet", "fable")) return rate(3, 15, 0.3, 3.75);
  if (has("haiku")) return rate(0.8, 4, 0.08, 1);
  if (has("carbon", "hydrogen", "helium") || (has("gemini") && has("flash")))
    return rate(0.3, 2.5, 0.03);
  if (has("gemini", "neon", "ultra")) return rate(2.5, 15, 0.25);
  const gpt = parts.indexOf("gpt");
  const major = gpt === -1 ? "" : parts[gpt + 1];
  if (has("pro") && (has("o3") || major === "5" || major === "6")) return rate(15, 60, 1.5);
  if ((gpt >= 0 || has("o1", "o3", "o4")) && has("mini", "nano")) return rate(0.4, 1.6, 0.1);
  if (gpt >= 0) {
    const key = parts.slice(gpt).join("-");
    if (Object.hasOwn(codex, key)) {
      const [input, read, output] = codex[key];
      return rate(input / 20, output / 20, read / 20, 0);
    }
  }
  if (major === "4") return rate(2.5, 10, 1.25);
  if (major === "5" || major === "6" || has("o1", "o3", "o4", "codex")) return rate(2.5, 10, 0.25);
  return null;
}

export function weightedUnits(
  row: Counts,
  weights?: Policy["weights"],
  overrides?: Policy["modelWeights"],
): number | null {
  const base = modelWeights(row.model, overrides);
  if (!base) return null;
  const exact = overrides && Object.hasOwn(overrides, row.model.trim().toLowerCase());
  const w =
    weights && !exact
      ? rate(
          weights.input * base.input,
          weights.output * base.input,
          weights.cacheRead * base.input,
          weights.cacheWrite * base.input,
        )
      : base;
  // Cached input was already separated and reasoning is part of output.
  const n =
    (w.input * row.input +
      w.output * row.output +
      w.cacheRead * row.cacheRead +
      w.cacheWrite * row.cacheWrite) /
    1e6;
  return Number.isFinite(n) && n >= 0 ? n : null;
}

// Explicit, stable order for SDK objects and settings loaded from SQLite.
export function weightSignature(policy: Policy) {
  const values = (x: Rates) => [x.input, x.output, x.cacheRead, x.cacheWrite];
  return JSON.stringify([
    "standard-2026-12",
    policy.weights ? values(policy.weights) : null,
    Object.entries(policy.modelWeights ?? {})
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, v]) => [k, values(v)]),
  ]);
}
