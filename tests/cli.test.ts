import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { afterEach, expect, it, vi } from "vitest";
import { registerCli } from "../cli.js";
import * as insights from "../insights.js";
import { Ledger } from "../ledger.js";
import * as personal from "../personal.js";
import type { Dashboard } from "../types.js";

const dispose: (() => Promise<void>)[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const fn of dispose.splice(0)) await fn();
});
function fixture(panel?: (data: Dashboard) => Dashboard) {
  const { bb, harness } = createFakePluginHost({ pluginId: "quota-share-peers" });
  dispose.push(() => harness.lifecycle.dispose());
  const ledger = new Ledger(bb.storage.database());
  const now = Date.now();
  const meta = { provider: "codex", host: "/Users/private-host", account: "private-account" };
  ledger.limits({
    ...meta,
    at: now,
    planLabel: "Pro person@example.org",
    windows: [
      { label: "Weekly limit", end: now + 3600_000, used: 22 },
      { label: "5h person@example.org", end: now + 3600_000, used: 3 },
    ],
  });
  const event = {
    ...meta,
    id: "private-row",
    threadId: "private-thread",
    session: "private-session",
    title: "private-title",
    at: now,
    model: "gpt-6.3-astra",
    tokens: 10,
    input: 2,
    cacheRead: 5,
    cacheWrite: 1,
    output: 2,
    reasoning: 1,
  };
  ledger.ingest(event);
  ledger.ingest({ ...event, id: "other", model: "/Users/private-model", at: now - 12 * 86400_000 });
  ledger.ingest({ ...event, id: "recent", model: "claude-sonnet" });
  const snapshot = (): Dashboard => ({
    windows: ledger.windows(now),
    now,
    error: "private-error",
    paused: [],
    unassigned: 0,
    hub: {
      url: "https://private-url",
      member: "private-member",
      device: "private-device",
      lastSync: null,
      error: "secret",
    },
  });
  registerCli(bb, ledger, snapshot, panel ? () => panel(snapshot()) : snapshot);
  return { harness, ledger };
}

it("prints only local quota fields and never mutates history", async () => {
  const { harness, ledger } = fixture();
  const before = ledger.db.serialize();
  expect(harness.registrations.cli?.name).toBe("quota-share-peers");
  const result = await harness.runCli(["status", "--json"]);
  expect(result.exitCode).toBe(0);
  const parsed = JSON.parse(result.stdout);
  expect(parsed.windows[0]).toMatchObject({
    provider: "codex",
    plan: "Pro",
    label: "Weekly limit",
    total: 22,
    cap: 50,
    tokens: 20,
  });
  expect(parsed.windows[0].forecast).toMatchObject({ perHour: expect.any(Number), projected: expect.any(Number) });
  expect(parsed.windows[0].models).toContainEqual({
    model: "gpt-6.3-astra",
    tokens: 10,
    input: 2,
    output: 2,
    cacheRead: 5,
    cacheWrite: 1,
    reasoning: 1,
  });
  for (const args of [
    ["status"],
    ["status", "--json"],
    ["history", "--days", "30"],
    ["history", "--json", "--days", "30"],
  ]) {
    const run = await harness.runCli(args);
    expect(run.exitCode).toBe(0);
    expect(run.stdout).not.toMatch(/private|@|secret|[\da-f]{20,}|\/Users/);
  }
  expect(ledger.db.serialize()).toEqual(before);
});

it("reads one plan per subscription and reserves model details and forecasts for status --json", async () => {
  const readModels = vi.fn(() => []);
  const { harness, ledger } = fixture((data) => {
    for (const w of data.windows) Object.defineProperty(w, "models", { get: readModels });
    return data;
  });
  const find = vi.spyOn(ledger, "find");
  const forecast = vi.spyOn(insights, "forecast");
  const personalForecast = vi.spyOn(personal, "personalForecast");
  const text = await harness.runCli(["status"]);
  expect(text.stdout.match(/codex · Pro/g)).toHaveLength(2);
  expect(readModels).not.toHaveBeenCalled();
  expect(find).toHaveBeenCalledTimes(1);
  expect(forecast).not.toHaveBeenCalled();
  expect(personalForecast).not.toHaveBeenCalled();
  const result = await harness.runCli(["status", "--json"]);
  expect(JSON.parse(result.stdout).windows[0].models).toHaveLength(2);
  expect(find).toHaveBeenCalledTimes(2);
  expect(forecast).toHaveBeenCalledTimes(2);
  expect(personalForecast).toHaveBeenCalledTimes(2);
});

it.each([false, true])("labels partial usage, with app breakdown %s", async (apps) => {
  const { harness } = fixture((data) => {
    const [row] = data.windows;
    return {
      ...data,
      hub: { ...data.hub!, error: null },
      windows: [{
        ...row, shared: true, split: "waiting", personalUsed: null, localEstimate: 3.5, partialLocal: true,
        ...(apps && { apps: { bb: 2.5, desktop: 1 } }),
        members: [{
          member: data.hub!.member, cap: 50, tokens: row.tokens, used: null, lastSeen: data.now, models: [],
        }],
      }],
    };
  });
  const status = await harness.runCli(["status"]);
  expect(status.stdout).toContain("partial estimate ≈3.5% of 50%");
  expect(status.stdout).not.toContain(" tokens");
  const structured = await harness.runCli(["status", "--json"]);
  expect(JSON.parse(structured.stdout).windows[0].personalUsed).toBeNull();
});

it.each([false, true])("uses the current member's partial flag (%s) for matching apps", async (partialEstimate) => {
  const { harness } = fixture((data) => {
    const [w] = data.windows;
    return {
      ...data,
      hub: { ...data.hub!, error: null },
      windows: [{
        ...w, shared: true, split: "waiting", modelEstimate: true, localEstimate: 2, partialLocal: !partialEstimate,
        apps: { bb: 5, desktop: 1 },
        members: [{
          member: data.hub!.member, cap: 50, tokens: w.tokens, used: null, lastSeen: data.now, models: [],
          independent: 6, partialEstimate,
        }],
      }],
    };
  });
  const status = await harness.runCli(["status"]);
  expect(status.stdout).toContain((partialEstimate ? "my quota partial estimate" : "my quota") + " ≈6% of 50%");
});

it("never substitutes a saved split when the current report is missing", async () => {
  const { harness } = fixture((data) => {
    const [w] = data.windows;
    return {
      ...data,
      windows: [{
        ...w, shared: true, split: "waiting", personalUsed: null,
        savedSplit: { at: data.now - 60000, total: 19, shares: [15] },
        members: [{
          member: data.hub!.member, cap: 50, tokens: w.tokens, used: null, lastSeen: data.now, models: [],
        }],
      }],
    };
  });
  const status = await harness.runCli(["status"]);
  expect(status.stdout).toContain("plan 22% · my usage — of 50%");
  expect(status.stdout).not.toMatch(/15%|19%/);
});

it("defaults to seven days, sums across sessions once, and restricts the history range", async () => {
  const { harness } = fixture();
  const status = await harness.runCli(["history", "--json"]);
  expect(JSON.parse(status.stdout)).toMatchObject({
    days: 7,
    tokens: 20,
    subscriptions: [{ provider: "codex", tokens: 20, sessionCount: 1 }],
  });
  const full = await harness.runCli(["history", "--days", "30", "--json"]);
  expect(JSON.parse(full.stdout)).toMatchObject({
    days: 30,
    tokens: 30,
    subscriptions: [{ tokens: 30, sessionCount: 1 }],
  });
  const invalid = await harness.runCli(["history", "--days", "8"]);
  expect(invalid.exitCode).not.toBe(0);
});
