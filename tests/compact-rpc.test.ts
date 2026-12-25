import { createFakePluginHost, makeMessageDispatchHookContext } from "@get-bb/plugin-sdk/testing";
import { afterEach, expect, it, vi } from "vitest";
import { DEFAULT_POLICY, Ledger, STALE_MS, subKey } from "../ledger.js";
import plugin from "../server.js";
import { Peer } from "../sync.js";
import type { CompactSnapshot, Dashboard } from "../types.js";

const dispose: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const fn of dispose.splice(0)) await fn();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const meta = { provider: "codex", host: "private-host", account: "private-account" };
function fixture() {
  // The collector's boot timer must not run during a read-only RPC.
  vi.useFakeTimers();
  const usageLimits = vi.fn(async () => ({}));
  const { bb, harness } = createFakePluginHost({
    pluginId: "quota-share-peers",
    sdk: {
      hosts: { list: async () => [] },
      threads: { list: async () => [] },
      system: { usageLimits },
    },
  });
  dispose.push(() => harness.lifecycle.dispose());
  const ledger = new Ledger(bb.storage.database());
  const now = Date.now();
  ledger.limits({
    ...meta,
    at: now,
    planLabel: "Pro",
    windows: [
      { label: "Weekly limit", used: 78, end: now + 5 * 86400_000 },
      { label: "5h", used: 92, end: now + 3600_000 },
    ],
  });
  ledger.ingest({
    ...meta,
    at: now - 500,
    id: "private-event",
    threadId: "private-thread",
    session: "private-session",
    title: "private-title",
    model: "gpt-6.3-astra",
    tokens: 100000,
    input: 100000,
    cacheRead: 0,
    cacheWrite: 0,
    output: 0,
    reasoning: 0,
  });
  const read = () => harness.callRpc("compact") as Promise<CompactSnapshot>;
  return { bb, harness, ledger, read, usageLimits, now };
}

it("serves a cached, client-only projection with the same active periods as the dashboard", async () => {
  const { bb, harness, ledger, read, usageLimits, now } = fixture();
  await plugin(bb);
  const snapshot = (await harness.callRpc("dashboard")) as Dashboard;
  const row = snapshot.windows[0];
  expect(row.sessions[0].title).toBe("private-title");
  const before = ledger.db.serialize();
  const result = await read();
  expect(result).toEqual(JSON.parse(JSON.stringify(result)));
  expect(result).toMatchObject({ now, attention: false, paused: 0 });
  expect(result.windows).toHaveLength(2);
  expect(result.windows[0]).toEqual({
    id: row.id,
    subscription: row.subscription,
    provider: "codex",
    label: "Weekly limit",
    start: row.start,
    end: row.end,
    asOf: now,
    stale: false,
    approximateStart: false,
    incomplete: false,
    total: 78,
    used: row.used,
    personalUsed: row.personalUsed,
    cap: 50,
    allowance: 50,
    source: "automatic",
    tokens: 100000,
    blocked: false,
    warning: false,
    shared: false,
    action: "wait",
    partial: false,
    budgetWeighted: false,
    estimated: true,
  });
  expect(JSON.stringify(result)).not.toMatch(/private-|gpt-6|policy|models|sessions|account|url/);
  vi.setSystemTime(now + STALE_MS + 1);
  expect((await read()).windows.every((w) => w.stale)).toBe(true);
  expect(usageLimits).not.toHaveBeenCalled();
  expect(ledger.db.serialize()).toEqual(before);
  await expect(
    harness.callRpc("compact", null, {
      experimental_caller: { kind: "plugin", pluginId: "another" },
    }),
  ).rejects.toThrow(/another plugin/);
  await expect(harness.callRpc("compact", { includeSessions: true })).rejects.toThrow();
});

it("exposes only a pause count and a connection warning, and retains the device ceiling", async () => {
  const { bb, harness, ledger, read } = fixture();
  ledger.configure(subKey(meta), { ...DEFAULT_POLICY, device: 50, budget: 4, unit: "weighted" });
  ledger.set("connection", {
    member: "private-member",
    device: "private-device",
    url: "https://private-url",
    error: "private-error",
    lastSync: null,
  });
  await plugin(bb);
  const run = harness.registrations.hooks["message.dispatch"]!;
  expect(
    (
      await run(
        makeMessageDispatchHookContext({
          host: { id: meta.host },
          thread: { id: "private-request", providerId: meta.provider },
          initiator: "user",
          requestedExecution: { providerId: meta.provider, model: "gpt-6.3-astra" },
        }),
      )
    ).action,
  ).toBe("wait");
  const result = await read();
  expect(result.paused).toBe(1);
  expect(result.attention).toBe(true);
  expect(result.windows[0]).toMatchObject({
    blocked: true,
    budgetWeighted: true,
    estimated: false,
    allowance: 25,
    used: 25,
  });
  expect(JSON.stringify(result)).not.toContain("private-");
});

it("marks incomplete Desktop snapshots without exporting local diagnostics", async () => {
  const { ledger, bb, read } = fixture();
  ledger.configure(subKey(meta), { ...DEFAULT_POLICY, includeDesktop: true, action: "notify" });
  await plugin(bb);
  const result = await read();
  expect(result.windows[0]).toMatchObject({ partial: true, incomplete: false, action: "notify" });
  expect(result.windows[0]).not.toHaveProperty("mac");
});

it("keeps calendar month allocations stable and displays the English name on both BB surfaces", async () => {
  const { bb, harness, ledger, read, now } = fixture();
  const monthly = { ...meta, provider: "claude-code" };
  ledger.limits({ ...monthly, at: now, windows: [] });
  const current = ledger.windows(now).find((w) => w.provider === monthly.provider)!;
  expect(current.label).toBe("Месяц UTC"); // Stable key for earlier peers and budgets.
  await plugin(bb);
  const full = (await harness.callRpc("dashboard")) as Dashboard;
  for (const view of [full, await read()]) {
    const w = view.windows.find((r) => r.id === current.id);
    expect(w).toMatchObject({ label: "UTC month", end: current.end, total: null });
  }
  expect(ledger.windows(now).find((w) => w.id === current.id)?.label).toBe(current.label);
});

it("filters whole subscriptions without changing Hub sharing, history or offline policy", async () => {
  const { bb, harness, ledger, read, now, usageLimits } = fixture();
  const subscription = subKey(meta);
  const local = { ...meta, provider: "claude-code" };
  ledger.limits({ ...local, at: now, windows: [] });
  ledger.configure(subscription, { ...DEFAULT_POLICY, pool: "private-pool" });
  await plugin(bb);
  const previous = (await harness.callRpc("dashboard")) as Dashboard;
  expect(previous.display).toEqual({ sharedOnly: false, hidden: [] });
  expect(previous.windows).toHaveLength(3);
  expect(previous.windows.every((w) => !w.shared)).toBe(true);
  const sync = vi.spyOn(Peer.prototype, "sync");
  const stage = vi.spyOn(Peer.prototype, "stage");
  const history = () => harness.callRpc("history", { period: "7d", subscription });
  const before = await history();
  await harness.callRpc("action", { type: "sharedOnly", enabled: true });
  const waiting = await read();
  expect(waiting.hasHidden).toBe(true);
  expect(waiting.windows.map((w) => w.subscription)).toEqual([subscription, subscription]);
  expect(JSON.stringify(waiting)).not.toMatch(/private-|policy|hidden|sharedOnly/);
  const hide = { type: "visibility", subscription, visible: false };
  await harness.callRpc("action", hide);
  const full = (await harness.callRpc("action", hide)) as Dashboard;
  expect(full.display).toEqual({ sharedOnly: true, hidden: [subscription] });
  expect(full.windows).toEqual(previous.windows);
  expect(await read()).toMatchObject({ hasHidden: true, windows: [] });
  expect(await history()).toEqual(before);
  expect(JSON.parse((await harness.runCli(["status", "--json"])).stdout).windows).toHaveLength(3);

  const restart = fixture();
  restart.ledger.set("display", ledger.get("display"));
  await plugin(restart.bb);
  const reloaded = (await restart.harness.callRpc("dashboard")) as Dashboard;
  expect(reloaded.display).toEqual(full.display);
  await harness.callRpc("action", { type: "sharedOnly", enabled: false });
  expect((await read()).windows.map((w) => w.subscription)).toEqual([subKey(local)]);
  await harness.callRpc("action", { ...hide, visible: true });
  const restored = await read();
  expect(restored.hasHidden).toBeUndefined();
  expect(restored.windows).toHaveLength(3);
  expect(sync).not.toHaveBeenCalled();
  expect(stage).not.toHaveBeenCalled();
  expect(usageLimits).not.toHaveBeenCalled();
});

it("rejects invalid display changes and still pauses a hidden subscription at its limit", async () => {
  const { bb, harness, ledger, read } = fixture();
  const subscription = subKey(meta);
  ledger.configure(subscription, { ...DEFAULT_POLICY, budget: 100000 });
  await plugin(bb);
  const hide = { type: "visibility", subscription, visible: false };
  for (const invalid of [
    { ...hide, subscription: "invalid" },
    { ...hide, subscription: "0".repeat(32) },
    { ...hide, visible: "false" },
    { ...hide, policy: DEFAULT_POLICY },
    { type: "sharedOnly", enabled: "true" },
  ]) {
    await expect(harness.callRpc("action", invalid)).rejects.toThrow();
  }
  await expect(
    harness.callRpc("action", hide, {
      experimental_caller: { kind: "plugin", pluginId: "another" },
    }),
  ).rejects.toThrow(/another plugin/);
  expect((await read()).windows).toHaveLength(2);
  await harness.callRpc("action", hide);
  const run = harness.registrations.hooks["message.dispatch"]!;
  const decision = await run(
    makeMessageDispatchHookContext({
      host: { id: meta.host },
      thread: { id: "private-request", providerId: meta.provider },
      initiator: "user",
      requestedExecution: { providerId: meta.provider, model: "gpt-6.3-astra" },
    }),
  );
  expect(decision.action).toBe("wait");
  expect(await read()).toMatchObject({ windows: [], hasHidden: true, paused: 1 });
});
