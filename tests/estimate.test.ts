import Database from "better-sqlite3";
import { afterEach, expect, it } from "vitest";
import { autoEstimate, bandShare, localShare, weightedUnits } from "../estimate.js";
import { displayAtPoll, withInsights } from "../insights.js";
import { Ledger, type LocalWindow } from "../ledger.js";
import type { Stat } from "../types.js";

const databases: Database.Database[] = [];
afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});

const start = Date.UTC(2030, 0, 2),
  minute = 60000,
  week = 7 * 24 * 60 * minute;
const meta = { host: "local", provider: "codex", account: "me" };
const raw = (input: number): Stat => ({
  model: "gpt-6.3-astra",
  input,
  tokens: input,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  reasoning: 0,
});
function setup() {
  const db = new Database(":memory:");
  databases.push(db);
  const l = new Ledger(db);
  let seq = 0;
  const observe = (i: number, used: number, amount = 0, reset = start + week, age = 1000) => {
    const at = start + i * minute;
    l.limits({ ...meta, windows: [{ label: "Weekly limit", used, end: reset }], at });
    if (amount) l.ingest({ ...meta, ...raw(amount), id: "x" + ++seq, threadId: "x", at: at - age });
    return l.windows(at)[0];
  };
  const learn = (w: LocalWindow) => autoEstimate(l, w, null, true);
  return { l, observe, learn };
}

it("weights each category once, including cached Gemini input and deliberate overrides", () => {
  const m = {
    ...raw(100),
    model: "gemini-4-neon",
    output: 50,
    reasoning: 20,
    cacheRead: 1e6,
    cacheWrite: 10,
  };
  expect(weightedUnits(m)).toBeCloseTo(0.251025, 8);
  expect(weightedUnits(m, { input: 1, output: 1, cacheRead: 1, cacheWrite: 1 })).toBeCloseTo(2.5004, 8);
  expect(weightedUnits({ ...m, model: "unknown" })).toBeNull();
  expect(weightedUnits({ ...raw(1e6), model: "claude-opus-4" })).toBe(15);
});

it("starts from local activity without assigning prior provider use, never writes in preview", () => {
  const { l, observe } = setup();
  const w = observe(1, 70, 1e6);
  const before = l.db.prepare("select total_changes() n").get();
  const pro = autoEstimate(l, w, "Pro", false);
  expect(pro).toMatchObject({ method: "plan", reliable: false, samples: 0, used: 2.5 });
  expect(autoEstimate(l, w, null, false)?.used).toBe(20);
  expect(l.db.prepare("select total_changes() n").get()).toEqual(before);
  expect(l.list("auto:")).toEqual([]);
});

it("learns after three independent pairs, ignores duplicate polls and idle jumps", () => {
  const { l, observe, learn } = setup();
  expect(learn(observe(0, 0))).toMatchObject({ used: 0, samples: 0 });
  const sample = observe(1, 1, 100000);
  expect(learn(sample)).toMatchObject({ samples: 1, method: "plan", reliable: false });
  expect(learn(sample)?.samples).toBe(1);
  expect(learn(observe(2, 2, 100000))?.reliable).toBe(false);
  const w = observe(3, 3, 100000);
  const r = learn(w);
  expect(r).toMatchObject({ method: "observed", used: 3, samples: 3, points: 3, reliable: true });
  expect(r?.byModel["gpt-6.3-astra"]).toBe(3);
  expect(autoEstimate(new Ledger(l.db), w, null, false)).toEqual(r);
  expect(learn(observe(4, 28))).toMatchObject({ used: 3, reliable: false, samples: 3 });
  expect(learn(sample)).toBeNull();
});

it("rejects overlaps, stale activity, unavailable data and unsupported budgets", () => {
  const { observe, learn } = setup();
  const w = observe(1, 60, 200000);
  for (const bad of [
    { shared: true },
    { policy: { ...w.policy, pool: "group" } },
    { end: null },
    { budget: 100 },
    { approximateStart: true },
    { incomplete: true },
    { stale: true },
    { total: null },
    { start: w.start + 1 },
    { asOf: w.asOf! - 2000 },
    { provider: "unknown" },
    { models: [{ ...raw(1), model: "unknown" }] },
  ])
    expect(learn({ ...w, ...bad })).toBeNull();
});

it("keeps model portions additive and below the observed total", () => {
  const { learn, observe } = setup();
  const w = observe(1, 4, 1e6);
  const estimate = learn({ ...w, models: [...w.models, { ...raw(1e6), model: "gpt-5" }] });
  expect(estimate).toMatchObject({
    used: 4,
    byModel: { "gpt-5": 0.8, "gpt-6.3-astra": 3.2 },
    reliable: false,
  });
});

it("skips long gaps, corrections, stale increments and pure provider jumps", () => {
  const { learn, observe } = setup();
  learn(observe(1, 40));
  for (const w of [
    observe(2, 42),
    observe(12, 44, 2e5),
    observe(13, 43, 2e5),
    observe(14, 44, 100000, start + week, minute + 1),
    observe(15, 45, 10),
    observe(16, 63, 2e5),
  ])
    expect(learn(w)?.samples).toBe(0);
});

it("keeps learning bounded by plan, weights, family and period while never pairing across resets", () => {
  const { l, learn, observe } = setup();
  learn(observe(0, 10));
  for (let i = 1; i <= 23; i++) learn(observe(i, 10 + i, 1e5));
  const nextWeek = observe(week / minute + 1, 30, 2e6, start + week * 2);
  expect(learn(nextWeek)).toMatchObject({ samples: 20, points: 20, used: 20, method: "observed" });
  expect(l.list("auto:")).toHaveLength(1);
  expect(autoEstimate(l, nextWeek, "Pro", false)?.samples).toBe(0);
  expect(learn({ ...nextWeek, group: "gpt" })?.samples).toBe(0);
  expect(learn({ ...nextWeek, subscription: "another" })?.samples).toBe(0);
  expect(
    learn({
      ...nextWeek,
      policy: { ...nextWeek.policy, weights: { input: 1, cacheRead: 1, cacheWrite: 1, output: 3 } },
    })?.samples,
  ).toBe(0);
  expect(learn(observe((week / minute) * 5 + 1, 5, 1e5, start + week * 6))?.samples).toBe(0);
});

it("does not treat contradictory samples or a clipped estimate as reliable", () => {
  const { learn, observe } = setup();
  learn(observe(0, 60));
  learn(observe(1, 61, 100000));
  learn(observe(2, 62, 100000));
  expect(learn(observe(3, 63, 400000))).toMatchObject({ method: "plan", reliable: false });
});

it("does not learn when a current step accompanies an older backfill or unassigned work", () => {
  const { l, learn, observe } = setup();
  learn(observe(1, 26));
  l.ingest({ ...meta, ...raw(1e5), id: "delayed", at: start + 1000, threadId: "x" });
  expect(learn(observe(2, 27, 1e5))?.samples).toBe(0);
  l.ingest({
    ...meta,
    ...raw(1e5),
    id: "unassigned",
    at: start + 2 * minute + 1000,
    threadId: "x",
    ambiguous: true,
  });
  expect(learn(observe(3, 28, 1e5))?.samples).toBe(0);
  expect(learn(observe(4, 29, 1e5))?.samples).toBe(1);
});

it("downgrades a clipped learned estimate after rollover", () => {
  const { learn, observe } = setup();
  learn(observe(1, 26));
  learn(observe(2, 27, 1e5));
  learn(observe(3, 28, 1e5));
  expect(learn(observe(4, 29, 1e5))?.reliable).toBe(true);
  expect(learn(observe(week / minute + 1, 2, 1e6, start + 2 * week))).toMatchObject({
    samples: 3,
    method: "observed",
    used: 2,
    reliable: false,
  });
});

it("scales the provisional allowance for Gemini windows", () => {
  const { learn, observe } = setup();
  const w = observe(1, 80, 1e6);
  const gemini = {
    ...w,
    provider: "antigravity-plus",
    models: [{ ...raw(1e6), model: "gemini-4-neon" }],
  };
  expect(learn(gemini)?.used).toBeCloseTo((2.5 * 100) / 60);
  const h5 = {
    ...gemini,
    start: gemini.asOf! - minute,
    end: gemini.asOf! + 299 * minute,
    budgetKey: "short",
  };
  expect(learn(h5)?.used).toBeCloseTo((2.5 * 100) / 7);
});

it("pairs all local activity through unchanged percentages and a delayed tick after idle", () => {
  const { l, learn, observe } = setup();
  learn(observe(0, 10));
  for (let i = 0; i < 3; i++) {
    const first = observe(i * 3 + 1, 10 + i, 1e5);
    const open = learn(first);
    expect(open?.samples).toBe(i);
    const second = observe(i * 3 + 2, 10 + i, 1e5);
    expect(learn(second)?.samples).toBe(i);
    expect(learn(first)).toBeNull();
    const step = observe(i * 3 + 3, 11 + i);
    const learned = autoEstimate(new Ledger(l.db), step, null, true);
    expect(learned?.samples).toBe(i + 1);
    if (i === 2) expect(learned).toMatchObject({ method: "observed", points: 3, used: 3, reliable: true });
  }
});

it("pairs the last step and the previous unrounded step as a single interval", () => {
  const { learn, observe } = setup();
  learn(observe(0, 10));
  learn(observe(1, 10, 1e5));
  learn(observe(2, 11, 1e5));
  learn(observe(3, 12, 2e5));
  expect(learn(observe(4, 13, 2e5))).toMatchObject({ used: 3, points: 3, samples: 3, reliable: true });
});

it("rejects a mixed-model interval without carrying the old model forward", () => {
  const { l, learn, observe } = setup();
  learn(observe(0, 10));
  learn(observe(1, 10, 1e5));
  l.ingest({
    ...meta,
    ...raw(1e5),
    model: "gpt-5",
    threadId: "other",
    id: "different",
    at: start + minute + 50,
  });
  expect(learn(observe(2, 11))?.samples).toBe(0);
  expect(learn(observe(3, 12, 1e5))?.samples).toBe(1);
});

it("does not salvage a partial interval following backfill, unknown ownership or timeout", () => {
  for (const fault of ["backfill", "unassigned", "timeout"]) {
    const { l, learn, observe } = setup();
    learn(observe(1, 10));
    learn(observe(2, 10, 1e5));
    const i = fault === "timeout" ? 8 : 3;
    if (fault !== "timeout")
      l.ingest({
        ...meta,
        ...raw(1e5),
        id: "delayed",
        at: start + 100,
        threadId: "x",
        ambiguous: fault === "unassigned",
      });
    learn(observe(i, 10));
    expect(learn(observe(i + 1, 11, 1e5))?.samples).toBe(0);
    expect(learn(observe(i + 2, 12, 1e5))?.samples).toBe(1);
  }
});

it("never bridges an incomplete poll and allows genuinely idle baselines to roll forward", () => {
  const { learn, observe } = setup();
  learn(observe(0, 15));
  learn(observe(20, 15));
  expect(learn(observe(21, 16, 2e5))?.samples).toBe(1);
  expect(learn({ ...observe(22, 16, 1e5), incomplete: true })).toBeNull();
  expect(learn(observe(23, 17, 1e5))?.samples).toBe(1);
  expect(learn(observe(24, 18, 2e5))?.samples).toBe(2);
});

it("preserves small deltas for forty minutes while polling, without authorizing a stop after a single tick", () => {
  const { observe, learn } = setup();
  learn(observe(0, 0));
  for (let i = 1; i < 40; i++) expect(learn(observe(i, 0, 7500))).toBeNull();
  expect(learn(observe(40, 3, 7500))).toMatchObject({
    method: "observed",
    used: 3,
    points: 3,
    samples: 1,
    reliable: false,
  });
});
it("isolates a large outlier and uses the middle rate, not the most expensive sample", () => {
  const { observe, learn } = setup();
  learn(observe(0, 20));
  learn(observe(1, 21, 1e5));
  learn(observe(2, 22, 1e5));
  expect(learn(observe(3, 23, 1.9e5))).toMatchObject({
    method: "observed",
    unitsPerPoint: 1,
    reliable: true,
  });
  expect(learn(observe(4, 24, 5e5))).toMatchObject({
    method: "observed",
    unitsPerPoint: 1,
    samples: 3,
    reliable: false,
  });
});
it("does not extrapolate a learned pause threshold onto a model without samples", () => {
  const { observe, learn } = setup();
  learn(observe(0, 20));
  learn(observe(1, 21, 1e5));
  learn(observe(2, 22, 1e5));
  const w = observe(3, 23, 1e5);
  expect(learn(w)?.reliable).toBe(true);
  expect(learn({ ...w, models: [...w.models, { ...raw(10), model: "gpt-6.1-terra" }] })?.reliable).toBe(
    false,
  );
});

it("calibrates only from adjacent completed bands, with the plan rate as a floor", () => {
  const { observe } = setup();
  const w = observe(1, 31, 1e6);
  const local = (bands: number[], extra = {}) =>
    localShare({ ...w, meterCosts: new Map(bands.map((n, k) => [k + 1, n])), ...extra }, "Pro", null);
  expect(local([8], { total: 1 })).toBeUndefined();
  expect(local([4, 8, 8, 8, 100, 8, 2])).toBe(5.75);
  expect(local([1, 1, 1, 1, 1, 1, 1])).toBe(1.75);
  expect(local([8, 8, 8, 8, 8, 2])).toBe(5.5);
  expect(local([4, 4, 4], { total: 2 })).toBeUndefined();
  expect(local([1], { stale: true })).toBeUndefined();
  expect(local([1], { total: 0 })).toBeUndefined();
  expect(local([1], { incomplete: true })).toBeUndefined();
});

it.each([false, true])("keeps the same poll on display during a turn, shared=%s", (shared) => {
  const { l, observe } = setup();
  const at = observe(1, 60, 200000);
  const w = shared
    ? {
        ...at,
        shared,
        policy: { ...at.policy, pool: "p" },
        split: "weighted" as const,
        reportRate: autoEstimate(l, at, "", false)!.unitsPerPoint,
        reported: 2,
        members: ["me", "friend"].map((member) => ({
          member,
          tokens: at.tokens,
          cap: 50,
          used: 2,
          lastSeen: at.asOf,
          models: [],
        })),
      }
    : at;
  const prior = withInsights(l, w);
  const current = withInsights(l, { ...w, sessions: w.sessions.map((s) => ({ ...s, last: at.asOf! + 1 })) });
  expect(prior.personalUsed).toBeGreaterThan(0);
  expect(displayAtPoll(current, prior).personalUsed).toBe(prior.personalUsed);
  expect(current.personalUsed).toBeNull();
  for (const changed of [
    { total: 61 },
    { asOf: at.asOf! + (shared ? 120000 : 10) },
    { stale: true },
    { policy: { ...w.policy, enabled: !w.policy.enabled } },
    ...(shared ? [{ members: [] }] : []),
  ]) {
    const next = { ...current, ...changed };
    expect(displayAtPoll(next, prior)).toBe(next);
  }
});

it("checks the Pro week in standard units, including cached input, reasoning and exclusive reset", () => {
  const { l } = setup();
  const end = start + week;
  const at = end - 1;
  l.limits({ ...meta, at, planLabel: "Pro", windows: [{ label: "Weekly limit", used: 30, end }] });
  const add = (id: string, time: number) => l.ingest({
    ...meta, ...raw(200000), id, threadId: "session", at: time, tokens: 710000, cacheRead: 400000,
    cacheWrite: 100000, output: 10000, reasoning: 8000,
  });
  add("before", start - 1);
  add("first", start);
  expect(add("first", start)).toBe(false);
  add("last", at);
  add("next", end);
  const w = l.windows(at)[0];
  expect(w.sessions[0].eventCount).toBe(2);
  const result = autoEstimate(l, w, "Pro", false);
  // Two steps of 2 + 0.2 + 0.5, no extra reasoning or cache-write charge.
  expect(result?.unitsPerPoint).toBe(4);
  expect(result?.used).toBeCloseTo(1.35);
  expect(w.meterCosts).toBeUndefined();
  expect(localShare(w, "Pro", result)).toBeCloseTo(1.35);
  expect(localShare({ ...w, asOf: end }, "Pro", result)).toBeUndefined();
  expect(localShare({ ...w, total: 1 }, "Pro", result)).toBeUndefined();
  expect(localShare({ ...w, policy: { ...w.policy, includeDesktop: true } }, "Pro", result)).toBeUndefined();
});

it("ignores a single ahead tick only for completed-band partial estimates", () => {
  const { observe } = setup();
  const w = observe(1, 3, 1000);
  const gaps = { unlocated: false, incomplete: new Set<number>(), bands: new Map(), tokens: new Map() };
  const costs = new Map([[1, 2], [2, 1], [3, 4], [4, 99]]);
  expect(bandShare(w, "Pro", costs)).toBeUndefined();
  expect(bandShare(w, "Pro", costs, gaps)?.used).toBe(0.75);
  costs.set(5, 2);
  expect(bandShare(w, "Pro", costs, gaps)).toBeUndefined();
});

it("retains an explicit single-seat hold after restart when the model estimate exceeds the meter", () => {
  const { l, observe } = setup();
  const w = observe(1, 60, 4e6);
  const pooled = {
    ...w, shared: true, cap: 50, allowance: 50, deviceShare: 100,
    members: [{ member: "owner", cap: 50, used: null, tokens: w.tokens, models: [], lastSeen: w.asOf }],
    policy: { ...w.policy, enabled: true, pool: "solo", autoPause: "always" as const },
  };
  expect(withInsights(new Ledger(l.db), pooled)).toMatchObject({ blocked: true, used: 60 });
  expect(withInsights(l, { ...pooled, policy: { ...pooled.policy, autoPause: "observed" } }).blocked).toBe(false);
});
