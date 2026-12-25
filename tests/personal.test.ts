import { expect, it } from "vitest";
import { personalForecast } from "../personal.js";
import type { QuotaWindow, Session } from "../types.js";

const hour = 3_600_000;
const start = Date.UTC(2030, 0, 1);
const asOf = start + 4 * hour;
const installed = start + 2 * hour;
const session: Session = {
  title: "",
  threadId: "first",
  model: "model",
  tokens: 300,
  input: 300,
  cacheRead: 0,
  cacheWrite: 0,
  output: 0,
  reasoning: 0,
  last: asOf,
  eventCount: 3,
};
const w: QuotaWindow = {
  id: "weekly",
  subscription: "sub",
  provider: "codex",
  host: "local",
  account: "a",
  label: "Weekly",
  start,
  asOf,
  end: start + 168 * hour,
  stale: false,
  policy: { pool: "", personal: 50, device: 50, enabled: true, budget: 3000 },
  used: 10,
  personalUsed: 10,
  total: 94,
  cap: 50,
  allowance: 25,
  deviceShare: 50,
  members: [],
  source: "budget",
  tokens: 300,
  blocked: false,
  models: [session],
  sessions: [session],
  calibrating: false,
  shared: false,
};

it("uses only the BB share and the observed part of the window, bounded by device allowance and personal cap", () => {
  const forecast = personalForecast(Object.freeze(w), installed);
  expect(forecast).toEqual({ perHour: 5, projected: 830, exhaustion: asOf + 3 * hour });
  expect(personalForecast({ ...w, total: 1 }, installed)).toEqual(forecast);
  expect(personalForecast({ ...w, source: "calibrated", cap: 20 }, start - hour)).toEqual({
    perHour: 2.5,
    projected: 420,
    exhaustion: asOf + 4 * hour,
  });
  expect(w.blocked).toBe(false);
});

it("accepts a reliable automatic reading, omits a crossing at reset, and falls back to the device", () => {
  const observed: QuotaWindow = {
    ...w,
    source: "automatic",
    estimate: { method: "observed", reliable: true, samples: 3, points: 4 },
    personalUsed: null,
  };
  expect(personalForecast({ ...observed, end: asOf + 3 * hour }, installed)).toEqual({
    perHour: 5,
    projected: 25,
    exhaustion: null,
  });
  expect(personalForecast({ ...observed, end: asOf + hour }, installed)?.exhaustion).toBeNull();
});

it("waits for installation time, at least fifteen minutes and three actual updates", () => {
  expect(personalForecast(w)).toBeUndefined();
  for (const bad of [0, NaN, Infinity, asOf + 1, asOf - 15 * 60000 + 1])
    expect(personalForecast(w, bad)).toBeUndefined();
  expect(personalForecast(w, asOf - 15 * 60000)).toBeDefined();
  expect(
    personalForecast({ ...w, sessions: [{ ...session, eventCount: 2 }] }, installed),
  ).toBeUndefined();
  expect(
    personalForecast(
      {
        ...w,
        sessions: [
          { ...session, eventCount: 2 },
          { ...session, threadId: "second", eventCount: 1 },
        ],
      },
      installed,
    ),
  ).toBeDefined();
});

it("suppresses incomplete, inconsistent, exhausted, shared or weakly estimated windows", () => {
  const changes: Partial<QuotaWindow>[] = [
    { shared: true },
    { policy: { ...w.policy, pool: "pool" } },
    { incomplete: true },
    { approximateStart: true },
    { stale: true },
    { source: "unknown" },
    { source: "automatic" },
    { source: "automatic", estimate: { method: "plan", samples: 0, points: 0, reliable: false } },
    { source: "automatic", estimate: { method: "observed", samples: 3, points: 5, reliable: false } },
    { calibrating: true },
    { personalUsed: null, used: null },
    { personalUsed: 0 },
    { personalUsed: NaN },
    { personalUsed: w.allowance },
    { allowance: 0 },
    { cap: NaN },
    { end: null },
    { end: asOf },
    { asOf: null },
    { asOf: Infinity },
    { start: NaN },
    { sessions: [] },
    { sessions: [{ ...session, last: asOf + 1 }] },
    { sessions: [{ ...session, last: installed - 1 }] },
  ];
  for (const change of changes) expect(personalForecast({ ...w, ...change }, installed)).toBeUndefined();
});
