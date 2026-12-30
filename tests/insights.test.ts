import { afterEach, expect, it } from "vitest";
import Database from "better-sqlite3";
import { Ledger, DEFAULT_POLICY, subKey } from "../ledger.js";
import { withInsights, forecast } from "../insights.js";
const now = Date.UTC(2030, 4, 1);
const hour = 3600000;
const meta = { host: "local", provider: "codex", account: "a" };
const dbs: Database.Database[] = [];
afterEach(() => {
  for (const d of dbs.splice(0)) d.close();
});
function fixture() {
  const db = new Database(":memory:");
  dbs.push(db);
  const ledger = new Ledger(db);
  const limits = (used: number, at = now) =>
    ledger.limits({
      ...meta,
      at,
      planLabel: "Plus",
      windows: [{ label: "Weekly", end: now + 84 * hour, used }],
    });
  limits(75);
  const add = (id: string, n: number, at = now, cache = false) =>
    ledger.ingest({
      ...meta,
      id,
      threadId: id,
      at,
      model: "gpt-6.1",
      input: cache ? 0 : n,
      cacheRead: cache ? n : 0,
      cacheWrite: 0,
      output: 0,
      reasoning: 0,
      tokens: n,
    });
  const set = (policy: Partial<typeof DEFAULT_POLICY>) =>
    ledger.configure(subKey(meta), { ...DEFAULT_POLICY, ...policy });
  const window = (at = now) => ledger.windows(at)[0];
  return { ledger, window, set, add, limits };
}
it("forecasts only whole dated subscriptions and never gates on their usage", () => {
  const { ledger, window } = fixture();
  const w = window();
  const r = withInsights(ledger, w);
  expect(forecast(r)).toEqual({ perHour: 75 / 84, projected: 150, exhaustion: now + 28 * hour });
  expect(r.blocked).toBe(false);
  expect(r.warning).toBe(false);
  for (const bad of [
    { end: null },
    { stale: true },
    { approximateStart: true },
    { asOf: w.start + 1 },
    { total: null },
  ]) {
    expect(forecast({ ...w, ...bad })).toBeUndefined();
  }
});
it("allocates the device estimate across sessions by model weights and honors manual overrides", () => {
  const { ledger, window, add, set } = fixture();
  add("a", 1000000);
  add("b", 1000000, now, true);
  const r = withInsights(ledger, window());
  expect(r.used).toBeCloseTo(5.5);
  expect(r.sessions.find((x) => x.threadId === "a")?.portion).toBeCloseTo(5);
  expect(r.sessions.find((x) => x.threadId === "b")?.portion).toBeCloseTo(0.5);
  expect(r.models[0].portion).toBeCloseTo(5.5);
  set({ budget: 4000000 });
  expect(withInsights(ledger, window())).toMatchObject({ source: "budget", blocked: true, used: 50 });
  set({ automatic: false });
  expect(withInsights(ledger, window())).toMatchObject({ source: "unknown", used: null });
});
it("observes a weak estimate by default, allows explicit queue holds and never releases on a late denominator", () => {
  const { ledger, window, add, set } = fixture();
  add("a", 10000000);
  expect(withInsights(ledger, window())).toMatchObject({
    warning: true,
    blocked: false,
    source: "automatic",
  });
  set({ autoPause: "always" });
  const hold = withInsights(ledger, window());
  expect(hold.blocked).toBe(true);
  add("b", 500, now + 1);
  expect(withInsights(ledger, window(now + 1), false, hold)).toMatchObject({
    blocked: true,
    stale: true,
  });
  set({ enabled: false });
  expect(withInsights(ledger, window(now + 1), false, hold).blocked).toBe(false);
});
it("warns at a configured share and pauses only on consistent activity", () => {
  const { ledger, window, add, limits, set } = fixture();
  set({ personal: 3, warnAt: 60 });
  withInsights(ledger, window(), true);
  for (let i = 1; i <= 3; i++) {
    const at = now + i * 60000;
    add(String(i), 200000, at - 50);
    limits(75 + i, at);
    const r = withInsights(ledger, window(at), true);
    expect(r.warning).toBe(i >= 2);
    expect(r.blocked).toBe(i === 3);
    expect(r.estimate?.reliable).toBe(i === 3);
  }
  set({ personal: 3, autoPause: "never" });
  expect(withInsights(ledger, window(now + 180000)).blocked).toBe(false);
});

it("omits unsupported forecasts from BB JSON instead of returning undefined fields", () => {
  const { ledger, window } = fixture();
  const w = withInsights(ledger, { ...window(), end: null, asOf: null, total: null, stale: true });
  expect(Object.hasOwn(w, "forecast")).toBe(false);
});

it("keeps personal observations isolated across a pooled interval", () => {
  const { add, set, ledger, window, limits } = fixture();
  add("one", 1e6);
  withInsights(ledger, window(), true);
  const before = ledger.list<{ discard: boolean }>("auto:v1:");
  expect(before).toHaveLength(1);
  expect(before[0].discard).toBe(false);
  set({ pool: "example" });
  expect(ledger.list<{ discard: boolean }>("auto:v1:")[0].discard).toBe(true);
  add("two", 2e6, now + 45000);
  limits(80, now + 60000);
  const inPool = withInsights(ledger, window(now + 60000), true);
  expect(inPool.used).toBeNull();
  expect(inPool.split).toBe("waiting");
  set({ pool: "" });
  const after = withInsights(ledger, window(now + 60000), true);
  expect(after.estimate?.samples).toBe(0);
});
