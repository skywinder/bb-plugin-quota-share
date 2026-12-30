import { afterEach, expect, it } from "vitest";
import Database from "better-sqlite3";
import { Ledger, subKey } from "../ledger.js";
import { withInsights } from "../insights.js";
import { Peer } from "../sync.js";
import { rpcContract } from "../server.js";
import type { Policy, SharedRecord, UsageEvent } from "../types.js";
import { modelWeights, weightedUnits, weightSignature } from "../weights.js";

const astra = "gpt-6.3-astra";
const terra = "gpt-6.1-terra";
const sol = "gpt-6.2-sol";
const special = { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 0 };
const defaults = { input: 1, output: 1, cacheRead: 1, cacheWrite: 1 };
const meta = { host: "local", provider: "codex", account: "test-account" };
const key = subKey(meta);
const now = Date.UTC(2030, 0, 5, 12);
const legacy: Policy = { pool: "", personal: 50, device: 100, enabled: true, budget: 12e6 };
const weighted: Policy = { ...legacy, unit: "weighted", budget: 25 };
const dbs: Database.Database[] = [];
afterEach(() => {
  for (const db of dbs.splice(0)) db.close();
});
function setup(policy: Policy = weighted) {
  const db = new Database(":memory:");
  dbs.push(db);
  const ledger = new Ledger(db);
  const observe = (used: number, at = now) =>
    ledger.limits({ ...meta, windows: [{ label: "Weekly", end: now + 86400000, used }], at });
  observe(45);
  ledger.configure(key, policy);
  return { ledger, observe };
}
function event(id: string, model: string, extra: Partial<UsageEvent> = {}): UsageEvent {
  return {
    ...meta,
    id,
    model,
    session: id,
    threadId: "local-thread",
    at: now,
    tokens: 1e6,
    input: 1e6,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    reasoning: 0,
    ...extra,
  };
}
const view = (l: Ledger) => withInsights(l, l.windows(now)[0]);

it.each([
  ["gemini-4-neon", 2.5, 15, 0.25],
  ["gemini-3-flash-mini", 0.3, 2.5, 0.03],
  ["claude-opus-5-5", 15, 75, 1.5],
  ["anthropic/claude-sonnet-5", 3, 15, 0.3],
  ["o4-mini", 0.4, 1.6, 0.1],
  [" OpenAI/GPT_6.3_ASTRA ", 10, 50, 0.5],
  [sol, 2.5, 12.5, 0.125],
  [terra, 1.25, 6.25, 0.0625],
] as const)("matches model components for %s", (model, input, output, cacheRead) => {
  expect(modelWeights(model)).toMatchObject({ input, output, cacheRead });
});

it("ignores substrings, reserves placeholders and lets exact overrides win over generic category ratios", () => {
  for (const model of ["uncommon-opuslike", "supergemini", "notcodex", "constructor"])
    expect(modelWeights(model)).toBeNull();
  for (const model of ["unknown", "auto", "default"])
    expect(modelWeights(model, { [model]: special })).toBeNull();
  const custom = { [astra]: special, "custom-engine": special };
  expect(weightedUnits(event("a", "custom-engine"), undefined, custom)).toBe(3);
  expect(weightedUnits(event("b", "CUSTOM-ENGINE-2"), undefined, custom)).toBeNull();
  const cached = event("c", astra.toUpperCase(), { input: 0, cacheRead: 1e6 });
  expect(weightedUnits(cached, defaults, custom)).toBeCloseTo(0.3);
  expect(weightedUnits(cached, defaults)).toBe(10);
  expect(weightedUnits(cached)).toBe(0.5);
});

it("validates model keys, limits and the four category rates at the RPC boundary", () => {
  const accepts = (modelWeights: unknown) =>
    rpcContract.action.input.safeParse({
      type: "save",
      subscription: key,
      policy: { ...weighted, modelWeights },
    }).success;
  expect(accepts({ [astra]: special })).toBe(true);
  expect(accepts({ unknown: special })).toBe(false);
  expect(accepts({ constructor: special })).toBe(false);
  expect(accepts({ [astra]: { ...special, input: 0 } })).toBe(false);
  expect(accepts({ [terra]: { ...special, cacheRead: -1 } })).toBe(false);
  expect(accepts({ [terra]: { ...special, output: Infinity } })).toBe(false);
  expect(
    accepts(Object.fromEntries(Array.from({ length: 65 }, (_, i) => ["model-" + i, special]))),
  ).toBe(false);
});

it("preserves a legacy budget across reload and unit changes, with additive shares for each session", () => {
  const { ledger } = setup(legacy);
  ledger.ingest(event("new", astra));
  ledger.ingest(event("reuse", astra, { input: 0, cacheRead: 1e6 }));
  ledger.ingest(event("answer", terra, { input: 0, output: 1e6, reasoning: 7e5 }));
  const l = new Ledger(ledger.db);
  expect(view(l)).toMatchObject({ used: 25, blocked: false, tokens: 3e6 });
  l.configure(key, weighted);
  const w = view(l);
  expect(w).toMatchObject({ source: "budget", used: 67, weighted: 16.75, blocked: true, tokens: 3e6 });
  expect(Object.fromEntries(w.sessions.map((s) => [s.session, s.portion]))).toEqual({
    new: 40,
    reuse: 2,
    answer: 25,
  });
  expect(Object.fromEntries(w.models.map((m) => [m.model, m.portion]))).toEqual({
    [astra]: 42,
    [terra]: 25,
  });
  l.configure(key, { ...legacy, unit: "tokens", modelWeights: { [astra]: special } });
  const raw = view(l);
  expect(raw).toMatchObject({ used: 25, blocked: false, tokens: 3e6 });
  for (const row of raw.sessions) expect(row.portion).toBeCloseTo(25 / 3);
});

it("retains confirmed minimums while unknown and unassigned work cannot acquire a personal share", () => {
  const { ledger: l } = setup({ ...weighted, budget: 20 });
  l.ingest(event("known", astra));
  l.ingest(event("unpriced", "custom-engine"));
  l.ingest(
    event("unassigned", astra, {
      account: null,
      ambiguous: true,
      incomplete: true,
      gapAccount: meta.account,
    }),
  );
  const w = view(l);
  expect(w).toMatchObject({
    used: null,
    personalUsed: null,
    minimum: 50,
    incomplete: true,
    blocked: true,
    tokens: 2e6,
  });
  expect(w.weighted).toBeUndefined();
  expect(w.sessions.find((s) => s.session === "known")?.portion).toBe(50);
  expect(w.sessions.find((s) => s.session === "unpriced")?.portion).toBeUndefined();
  expect(l.unassigned()).toBe(1e6);
  l.configure(key, { ...weighted, budget: 20, modelWeights: { "custom-engine": special } });
  expect(view(l)).toMatchObject({ used: 65, incomplete: true, tokens: 2e6 });
});

it("keeps a known free category distinct from an unknown model", () => {
  const { ledger: l } = setup();
  l.ingest(event("cache", astra, { input: 0, cacheWrite: 1e6 }));
  const w = view(l);
  expect(w).toMatchObject({ used: 0, weighted: 0, blocked: false, incomplete: false });
  expect(w.models[0].portion).toBe(0);
  expect(w.sessions[0].portion).toBe(0);
});

it("splits a provider-capped automatic estimate across model and session weights even outside budget mode", () => {
  const { ledger: l, observe } = setup({ ...legacy, budget: null, modelWeights: { [terra]: special } });
  l.ingest(event("in", astra));
  l.ingest(event("read", astra, { input: 0, cacheRead: 1e6 }));
  l.ingest(event("override", terra));
  observe(3);
  const w = view(l);
  expect(w).toMatchObject({ source: "automatic", used: 3, weighted: 13.5, blocked: false });
  const rows = new Map(w.sessions.map((s) => [s.session, s.portion]));
  expect(rows.get("in")).toBeCloseTo((3 * 10) / 13.5);
  expect(rows.get("read")).toBeCloseTo((3 * 0.5) / 13.5);
  expect(rows.get("override")).toBeCloseTo((3 * 3) / 13.5);
  expect(w.models.reduce((total, model) => total + model.portion!, 0)).toBeCloseTo(3);
});

it("uses saved weighted units and invalidates the manual rate when the model scale changes", () => {
  const policy = { ...weighted, budget: null };
  const { ledger: l, observe } = setup(policy);
  // Stored by 0.11.17 for the weekly Astra window with weighted units.
  l.set("rate:607b1a071c22d51d8ac222a2341df896", { tokens: 0.5, pp: 1, at: now });
  l.ingest(event("cache", astra, { at: now + 1, input: 0, cacheRead: 1e6 }));
  observe(46, now + 2);
  l.ingest(event("fresh", astra, { at: now + 4 }));
  expect(l.windows(now + 5)[0]).toMatchObject({ used: 21, source: "calibrated" });
  l.configure(key, { ...policy, modelWeights: { [astra]: special } });
  expect(l.windows(now + 5)[0].used).toBeNull();
  l.configure(key, policy);
  expect(l.windows(now + 5)[0].used).toBeNull();
});

it("separates Hub records by unit, budget and weight signature while preserving raw token counters", () => {
  const base = { ...legacy, pool: "shared", budget: 1000 };
  const { ledger: l } = setup(base);
  l.ingest(event("new", astra, { tokens: 100, input: 100 }));
  l.set("connection", { member: "alice", device: "mac" });
  const peer = new Peer(l, { read: async () => "", write: async () => {} });
  const record = (policy: Policy) => {
    l.configure(key, policy);
    peer.stage(l.windows(now));
    const pending = l.db.prepare("SELECT body FROM aq_pending").all() as { body: string }[];
    expect(pending).toHaveLength(1);
    return JSON.parse(pending[0].body) as SharedRecord;
  };
  const token = record(base);
  const units = record({ ...base, unit: "weighted" });
  expect(token).toMatchObject({ window: "Weekly · T1000", tokens: 100, used: 10 });
  expect(units.window).toMatch(/^Weekly · W1000-[a-f0-9]{16}$/);
  expect(units.tokens).toBe(100);
  expect(units.used).toBeCloseTo(0.0001, 8);
  const custom: Policy = {
    ...base,
    unit: "weighted",
    modelWeights: { [astra]: special, [terra]: defaults },
  };
  const reordered = { ...custom, modelWeights: { [terra]: defaults, [astra]: special } };
  expect(weightSignature(custom)).toBe(weightSignature(reordered));
  const changed = record(custom);
  expect(changed.window).not.toBe(units.window);
  expect(changed.window).toBe(record(reordered).window);
  expect(changed.window).not.toBe(record({ ...custom, budget: 1100 }).window);
});
