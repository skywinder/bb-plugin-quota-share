import { afterEach, describe, it, expect } from "vitest";
import Database from "better-sqlite3";
import { Ledger, DEFAULT_POLICY, subKey, windowStart } from "../ledger.js";
import type { UsageEvent } from "../types.js";

const dbs: Database.Database[] = [];
function db() {
  const d = new Database(":memory:");
  dbs.push(d);
  return new Ledger(d);
}
afterEach(() => {
  for (const d of dbs.splice(0)) d.close();
});
const now = Date.UTC(2030, 0, 1, 12, 0),
  end = now + 3_600_000;
const meta = { host: "local", provider: "codex", account: "account1" };
// Rate keys produced by 0.11.17 for the 5h gpt-x window with these account details.
const legacyRate = "rate:6f748ac6b07eb4f9c5c37bdad5536e8e";
const legacyWeightedRate = "rate:26aecad5784f7f18923ed283a8f473f7";
function event(id: string, tokens: number, more: Partial<UsageEvent> = {}): UsageEvent {
  return {
    ...meta,
    id,
    threadId: "my-thread",
    at: now,
    model: "gpt-x",
    tokens,
    input: tokens,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    reasoning: 0,
    ...more,
  };
}
const observe = (l: Ledger, used: number, at = now, reset = end) =>
  l.limits({ ...meta, windows: [{ label: "5h", used, end: reset }], at });
describe("period ledger", () => {
  it("handles distinct periods, account switches, unassigned traffic and duplicate events across reloads", () => {
    const l = db();
    l.limits({
      ...meta,
      at: now,
      windows: [
        { label: "5h", used: 10, end },
        { label: "Weekly", used: 70, end: end + 86400_000 },
      ],
    });
    l.ingest(event("1", 100));
    l.ingest(event("2", 80, { at: now - 5 * 3_600_000, model: "m2" }));
    l.ingest(event("3", 50, { ambiguous: true }));
    const restarted = new Ledger(l.db);
    expect(restarted.ingest(event("1", 100))).toBe(false);
    expect(restarted.windows(now).map((w) => w.tokens)).toEqual([100, 180]);
    expect(restarted.unassigned()).toBe(50);
    l.limits({ ...meta, account: "account2", at: now + 1, windows: [{ label: "5h", used: 6, end }] });
    l.ingest(event("4", 34, { account: "account2" }));
    expect(l.windows(now + 1).filter((w) => w.account === "account2")[0]).toMatchObject({
      tokens: 34,
      used: null,
      total: 6,
    });
    expect(l.windows(now + 1).find((w) => w.account === "account1" && w.label === "5h")).toMatchObject({
      stale: true,
      tokens: 100,
    });
  });
  it("a provider increment on another machine cannot establish a rate", () => {
    const l = db();
    observe(l, 45);
    observe(l, 60, now + 10);
    expect(l.windows(now + 12)[0].used).toBe(0);
    l.ingest(event("1", 20, { at: now + 15 }));
    expect(l.windows(now + 20)[0]).toMatchObject({ used: null, source: "unknown", blocked: false });
  });
  it("applies confirmed calibration per window, never divides raw tokens by total subscription use", () => {
    const l = db();
    observe(l, 36);
    l.set(legacyRate, { tokens: 200_000, pp: 4, at: now });
    l.ingest(event("one", 200_000, { at: now + 1 }));
    observe(l, 40, now + 5);
    l.ingest(event("two", 1_000_000, { at: now + 9 }));
    observe(l, 60, now + 12);
    expect(l.windows(now + 12)[0]).toMatchObject({
      used: 24,
      total: 60,
      personalUsed: 24,
      blocked: false,
      source: "calibrated",
    });
    l.ingest(event("three", 1_300_000, { at: now + 14 }));
    expect(l.windows(now + 14)[0]).toMatchObject({ used: 50, blocked: true });
    observe(l, 0, end + 100, end + 18_000_000);
    expect(l.windows(end + 101)[0]).toMatchObject({ tokens: 0, blocked: false, start: end });
  });
  it("separates local token targets from provider spend and enforces device allocation", () => {
    const l = db();
    observe(l, 7);
    l.configure(subKey(meta), { ...DEFAULT_POLICY, budget: 10_000, device: 20 });
    l.ingest(event("1", 1_001));
    expect(l.windows(now)[0]).toMatchObject({
      used: 10.01,
      allowance: 10,
      cap: 50,
      source: "budget",
      blocked: true,
      total: 7,
    });
    l.configure(subKey(meta), { ...DEFAULT_POLICY, budget: 10_000, device: 20, enabled: false });
    expect(l.windows(now)[0].blocked).toBe(false);
  });
  it("avoids contaminating the previous period at a reset", () => {
    const l = db();
    observe(l, 70);
    l.ingest(event("1", 58, { at: end - 1 }));
    l.ingest(event("2", 76, { at: end }));
    expect(l.windows(end - 1)[0].tokens).toBe(58);
    observe(l, 1, end + 10, end + 5 * 3_600_000);
    expect(l.windows(end + 10)[0].tokens).toBe(76);
    expect(windowStart("Monthly", Date.UTC(2032, 2, 31), now)).toBe(Date.UTC(2032, 1, 29));
  });
  it("rejects duplicate pool mappings", () => {
    const l = db();
    observe(l, 40);
    const other = { ...meta, provider: "claude-code" };
    l.limits({ ...other, at: now, windows: [] });
    l.configure(subKey(meta), { ...DEFAULT_POLICY, pool: "alpha" });
    expect(() => l.configure(subKey(other), { ...DEFAULT_POLICY, pool: "alpha" })).toThrow();
  });
});

it("splits provider sessions within a single BB thread and reconciles the totals", () => {
  const l = db();
  observe(l, 25);
  l.ingest(event("a", 500, { session: "first" }));
  l.ingest(event("b", 200, { session: "second" }));
  l.ingest(event("c", 100, { session: "second", model: "other" }));
  const w = l.windows(now)[0];
  expect(w.sessions).toHaveLength(3);
  expect(w.models).toHaveLength(2);
  expect(w.sessions.every((row) => row.threadId === "my-thread")).toBe(true);
  expect(w.sessions.reduce((n, row) => n + row.tokens, 0)).toBe(800);
  expect(w.models[0].tokens).toBe(700);
});
it("a reset with no connection never charges the previous period to a new local month", () => {
  const l = db();
  observe(l, 60);
  l.configure(subKey(meta), { ...DEFAULT_POLICY, budget: 100 });
  l.ingest(event("old", 95, { at: end - 1 }));
  l.ingest(event("next", 5, { at: end + 1 }));
  expect(l.windows(end + 2)[0]).toMatchObject({
    label: "5h",
    total: null,
    end: null,
    tokens: 5,
    blocked: false,
    stale: true,
  });
  const week = 7 * 86_400_000;
  expect(windowStart("Weekly", end + week * 3, end + week * 2 + 100, end)).toBe(end + week * 2);
});
it("a falling counter alone is not a reset, and undated sessions age out", () => {
  const l = db();
  const limits = (at: number, used: number) =>
    l.limits({ ...meta, at, windows: [{ label: "Session", end: null, used }] });
  limits(now, 80);
  l.ingest(event("a", 310));
  const old = l.windows(now)[0];
  limits(now + 95, 1);
  const reset = l.windows(now + 96)[0];
  expect(reset.id).toEqual(old.id);
  expect(reset).toMatchObject({ tokens: 310, approximateStart: true });
  expect(l.windows(now + 6 * 3600_000)[0].tokens).toBe(0);
});
it("does not lift a triggered threshold when an uncalibrated model appears", () => {
  const l = db();
  observe(l, 1);
  l.set(legacyRate, { tokens: 100, pp: 5, at: now });
  l.ingest(event("a", 100, { at: now + 1 }));
  observe(l, 6, now + 2);
  l.ingest(event("b", 910, { at: now + 4 }));
  expect(l.windows(now + 4)[0].blocked).toBe(true);
  l.ingest(event("c", 55, { at: now + 5, model: "unmeasured" }));
  expect(l.windows(now + 6)[0]).toMatchObject({ used: null, blocked: true });
});
it("cancels a legacy sample after restart without changing its saved rate", () => {
  const l = db();
  observe(l, 10);
  const { id } = l.windows(now)[0];
  l.set(legacyRate, { tokens: 100, pp: 5, at: now });
  l.set("sample:" + id, { at: now, used: 10, end, since: 0 });
  l.ingest(event("one", 100));
  const restarted = new Ledger(l.db);
  expect(restarted.windows(now)[0]).toMatchObject({ calibrating: true, used: 5 });
  restarted.cancelCalibration(id);
  expect(new Ledger(l.db).windows(now)[0]).toMatchObject({ calibrating: false, used: 5, source: "calibrated" });
});

it("leaves the legacy turn table untouched and skips it on new installations", () => {
  const l = db();
  expect(l.db.prepare("SELECT 1 FROM sqlite_master WHERE name='aq_turns'").get()).toBeUndefined();
  l.db.exec("CREATE TABLE aq_turns (eventId TEXT PRIMARY KEY, turnKey TEXT NOT NULL)");
  l.db
    .prepare("INSERT INTO aq_events VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)")
    .run("legacy", now, null, "thread", "", "first", 10, 0, 0, 0, 0, 10, "");
  l.db.prepare("INSERT INTO aq_turns VALUES(?,?)").run("legacy", "old-key");
  const updated = new Ledger(l.db);
  updated.ingest(event("new", 100, { turnId: "new-turn" }));
  expect(updated.unassigned()).toBe(10);
  expect(updated.windows(now)[0].tokens).toBe(100);
  expect(l.db.prepare("SELECT * FROM aq_turns").all()).toEqual([{ eventId: "legacy", turnKey: "old-key" }]);
});

it("reclassifies old Antigravity labels without touching the ledger, explicit scope wins", () => {
  const l = db();
  l.limits({
    ...meta,
    at: now,
    windows: [
      { label: "Gemini 5h", used: 60, end },
      { label: "Claude/GPT 5h", used: 0, end: null },
      { label: "Gemini 7d", used: 25, end, model: "claude" },
      { label: "Weekly", used: 40, end },
    ],
  });
  l.ingest(event("1", 800, { model: "gemini-4-neon" }));
  l.ingest(event("2", 100, { model: "claude-sonnet-4-6" }));
  l.ingest(event("3", 20, { model: "gpt-6.3-astra" }));
  l.configure(subKey(meta), { ...DEFAULT_POLICY, budget: 1000 });
  const reload = new Ledger(l.db);
  const rows = reload.windows(now);
  expect(rows.map((w) => w.tokens)).toEqual([800, 120, 100, 920]);
  expect(rows.map((w) => w.blocked)).toEqual([true, false, false, true]);
  expect(rows.map((w) => w.group)).toEqual(["gemini", "claude/gpt", "claude", undefined]);
});

it("slides undated 5h periods even without a poll", () => {
  const l = db();
  const limits = (at: number, used: number) =>
    l.limits({ ...meta, at, windows: [{ label: "5h", used, end: null }] });
  limits(now, 60);
  l.configure(subKey(meta), { ...DEFAULT_POLICY, budget: 100 });
  l.ingest(event("old", 63));
  const hour = 3600_000;
  limits(now + hour, 59);
  expect(l.windows(now + hour)[0]).toMatchObject({ blocked: true, approximateStart: true, tokens: 63 });
  l.ingest(event("recent", 7, { at: now + 4 * hour }));
  const w = l.windows(now + 6 * hour)[0];
  expect(w).toMatchObject({ blocked: false, tokens: 7, start: now + hour });
});

it("preserves individual token budgets across resets and keeps the raw counters unweighted", () => {
  const l = db();
  const limits = (at: number, reset: number) =>
    l.limits({
      ...meta,
      at,
      windows: [
        { label: "5h", used: 1, end: reset },
        { label: "Weekly", used: 65, end: now + 86400_000 },
      ],
    });
  limits(now, end);
  const [short, week] = l.windows(now);
  expect(short.budgetKey).not.toEqual(week.budgetKey);
  l.configure(subKey(meta), {
    ...DEFAULT_POLICY,
    budget: 2000,
    budgets: { [short.budgetKey!]: 100 },
    weights: { input: 10, output: 10, cacheRead: 0.1, cacheWrite: 1 },
  });
  l.ingest(event("1", 60));
  expect(l.windows(now).map((w) => [w.used, w.budget, w.blocked])).toEqual([
    [60, 100, true],
    [3, 2000, false],
  ]);
  limits(end + 1, end + 18000_000);
  expect(l.windows(end + 1)[0]).toMatchObject({
    budgetKey: short.budgetKey,
    budget: 100,
    used: 0,
    blocked: false,
  });
});

it("weights calibration by input, output and caches without double counting reasoning", () => {
  const l = db();
  observe(l, 10);
  const weights = { input: 1, cacheRead: 0.1, cacheWrite: 2, output: 4 };
  l.configure(subKey(meta), { ...DEFAULT_POLICY, weights });
  l.set(legacyWeightedRate, { tokens: 10, pp: 1, at: now });
  l.ingest(event("1", 100, { at: now + 1, input: 0, cacheRead: 100 }));
  observe(l, 11, now + 2);
  l.ingest(event("2", 10, { at: now + 4, input: 2, cacheWrite: 4, output: 4, reasoning: 3 }));
  expect(l.windows(now + 4)[0].used).toBeCloseTo(3.6);
  expect(l.windows(now + 4)[0].tokens).toBe(110);
  l.configure(subKey(meta), DEFAULT_POLICY);
  expect(l.windows(now + 4)[0].used).toBeNull();
  l.configure(subKey(meta), { ...DEFAULT_POLICY, weights });
  expect(l.windows(now + 4)[0].used).toBeNull();
});

it("preserves incomplete first snapshots across a restart", () => {
  const l = db();
  observe(l, 10);
  l.ingest(event("1", 20, { at: now + 1, incomplete: true }));
  observe(l, 11, now + 2);
  expect(new Ledger(l.db).windows(now + 3)[0]).toMatchObject({
    incomplete: true,
    used: null,
    calibrating: false,
  });
});

it("deactivates a signed-out anonymous plan, ends calibration and preserves its events", () => {
  const anon = { ...meta, account: null };
  const l = db();
  l.limits({ ...anon, at: now, windows: [{ label: "5h", used: 40, end }] });
  l.ingest(event("1", 70, { account: null }));
  const w = l.windows(now)[0];
  l.set("sample:" + w.id, { at: now, used: 40, end, since: 1 });
  l.limits({ ...anon, at: now + 1, inactive: true, windows: [] });
  expect(l.windows(now + 1)[0]).toMatchObject({ stale: true, calibrating: false, tokens: 70 });
  l.configure(w.subscription, { ...DEFAULT_POLICY, budget: 100 });
  expect(l.windows(now + 1)[0].blocked).toBe(false);
});

it.each(["5-hour limit", "5‑hour limit", "5 hours", "5h"])(
  "expires undated %s even while offline",
  (label) => {
    const l = db();
    l.limits({ ...meta, at: now, windows: [{ label, used: 60, end: null }] });
    l.configure(subKey(meta), { ...DEFAULT_POLICY, budget: 1000 });
    l.ingest(event("1", 500));
    expect(l.windows(now)[0].blocked).toBe(true);
    expect(l.windows(now + 21600_000)[0]).toMatchObject({ tokens: 0, blocked: false });
  },
);
it("marks scoped counters incomplete for unknown model or an unassigned gap", () => {
  for (const ambiguous of [false, true]) {
    const l = db();
    l.limits({ ...meta, at: now, windows: [{ label: "Gemini 5h", used: 60, end }] });
    l.ingest(
      event("1", 180, {
        model: "unknown",
        ...(ambiguous && { account: null, ambiguous, incomplete: true, gapAccount: meta.account }),
      }),
    );
    expect(l.windows(now)[0]).toMatchObject({ incomplete: true, tokens: 0 });
    expect(l.unassigned()).toEqual(ambiguous ? 180 : 0);
  }
});
