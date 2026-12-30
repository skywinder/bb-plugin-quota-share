import { createFakePluginHost, makeMessageDispatchHookContext } from "@get-bb/plugin-sdk/testing";
import { afterEach, expect, it, vi } from "vitest";
import { DEFAULT_POLICY, Ledger, STALE_MS } from "../ledger.js";
import plugin from "../server.js";
import type { Dashboard } from "../types.js";

const now = new Date(2026, 11, 25, 12).getTime();
const providerId = "antigravity-plus";
const model = "gemini-4-neon";
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0)) await fn();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

async function fixture(end = now + 3600_000) {
  vi.useFakeTimers();
  vi.setSystemTime(now);
  const thread = {
    id: "t",
    providerId,
    status: "active",
    createdAt: now,
    updatedAt: now,
    environmentId: null,
  };
  const events: { seq: number; createdAt: number; type: string; scope: object; data: object }[] = [];
  function push(type: string, data: object, createdAt = Date.now()) {
    events.push({ seq: events.length + 1, type, data, createdAt, scope: { kind: "turn", turnId: "one" } });
  }
  const usageLimits = vi.fn(async () => ({
    [providerId]: {
      status: "ok",
      accountEmail: null,
      planLabel: null,
      windows: ["Gemini 5h", "Claude/GPT 5h", "Gemini 7d"].map((label) => ({
        label,
        kind: "custom",
        model: null,
        usedPercent: 35,
        resetsAt: new Date(end).toISOString(),
      })),
    },
  }));
  const stop = vi.fn(async () => ({ status: "idle" }));
  const { bb, harness } = createFakePluginHost({
    pluginId: "quota-share-peers",
    sdk: {
      hosts: { list: async () => [] },
      system: { usageLimits },
      threads: {
        get: async () => thread,
        stop,
        list: async ({ archived }) => (archived ? [] : [thread]),
        events: {
          list: async ({ afterSeq = 0, types, limit, order }) => {
            const rows = events.filter(
              (row) => row.seq > Number(afterSeq) && (!types || types.some((type) => type === row.type)),
            );
            return (order === "desc" ? rows.reverse() : rows).slice(0, Number(limit ?? 100));
          },
        },
      },
    },
  });
  cleanup.push(() => harness.lifecycle.dispose());
  await plugin(bb);
  await vi.advanceTimersByTimeAsync(0);
  push("client/turn/requested", { execution: { model }, request: { params: { model } } });
  push("turn/started", { providerThreadId: "session" });
  let total = 0;
  const raw = (n: number) => ({ totalTokens: n, inputTokens: n, outputTokens: 0 });
  const add = (n: number, at = Date.now()) => {
    total += n;
    push(
      "thread/tokenUsage/updated",
      {
        providerThreadId: "session",
        tokenUsage: { total: raw(total), last: raw(n) },
      },
      at,
    );
  };
  const dashboard = () => harness.callRpc("dashboard") as Promise<Dashboard>;
  const subscription = (await dashboard()).windows[0].subscription;
  const refresh = () => harness.callRpc("action", { type: "refresh" });
  const save = (policy: Partial<typeof DEFAULT_POLICY>) =>
    harness.callRpc("action", { type: "save", subscription, policy: { ...DEFAULT_POLICY, ...policy } });
  const dispatch = () =>
    harness.registrations.hooks["message.dispatch"]!(
      makeMessageDispatchHookContext({
        host: { id: "local" },
        thread: { id: "next", providerId },
        requestedExecution: { providerId, model },
        initiator: "user",
      }),
    );
  return { add, refresh, dashboard, harness, save, dispatch, subscription, usageLimits, stop };
}

it("batches local events within a page and keeps empty Hub ticks off the ledger", async () => {
  const { add, refresh, dashboard, harness, subscription } = await fixture();
  const scans = vi.spyOn(Ledger.prototype, "windows");
  const initial = await dashboard();
  await vi.advanceTimersByTimeAsync(30_000);
  expect(scans).not.toHaveBeenCalled();
  expect((await dashboard()).historyRevision).toBe(initial.historyRevision);
  for (let i = 0; i < 30; i++) add(100);
  await refresh();
  expect(scans.mock.calls.length).toBeLessThanOrEqual(3);
  const full = await dashboard();
  expect(full.windows.map((w) => w.tokens)).toEqual([3000, 0, 3000]);
  expect(full.historyRevision).not.toBe(initial.historyRevision);
  expect(await harness.callRpc("history", { subscription, period: "7d" })).toMatchObject({ tokens: 3000 });
  scans.mockClear();
  await refresh();
  expect(scans.mock.calls.length).toBeLessThanOrEqual(2);
  const again = await dashboard();
  expect(again.windows).toEqual(full.windows);
  expect(again.historyRevision).not.toBe(full.historyRevision);
  vi.setSystemTime(now + 86400_000);
  expect((await dashboard()).historyRevision).not.toBe(again.historyRevision);
});

it("evaluates all provider readings from one host together", async () => {
  const { usageLimits, refresh, dashboard } = await fixture();
  const single = await usageLimits();
  const readings = { ...single, other: single[providerId], third: single[providerId] };
  usageLimits.mockResolvedValue(readings);
  const scans = vi.spyOn(Ledger.prototype, "windows");
  await refresh();
  expect((await dashboard()).windows).toHaveLength(9);
  expect(scans.mock.calls.length).toBeLessThanOrEqual(2);
});

it("rechecks local periods at reset even without a Hub or a provider refresh", async () => {
  const { add, refresh, save, dispatch, usageLimits } = await fixture(now + 20_000);
  await save({ budget: 1000 });
  add(500);
  await refresh();
  expect((await dispatch()).action).toBe("wait");
  const pollCount = usageLimits.mock.calls.length;
  await vi.advanceTimersByTimeAsync(30_000);
  expect(usageLimits).toHaveBeenCalledTimes(pollCount);
  expect((await dispatch()).action).toBe("proceed");
});

it("updates history and holds when the clock reaches a future-dated event", async () => {
  const { add, refresh, save, dispatch, dashboard, harness, subscription } = await fixture();
  await save({ budget: 1000 });
  add(600, now + 1000);
  await refresh();
  const before = await dashboard();
  expect(before.windows[0].tokens).toBe(0);
  expect((await dispatch()).action).toBe("proceed");
  await vi.advanceTimersByTimeAsync(30_000);
  const after = await dashboard();
  expect(after.windows[0].tokens).toBe(600);
  expect((await dispatch()).action).toBe("wait");
  expect(after.historyRevision).not.toBe(before.historyRevision);
  expect(await harness.callRpc("history", { subscription, period: "7d" })).toMatchObject({ tokens: 600 });
});

it("stops a confirmed live turn at a fixed budget even when the page has more rows", async () => {
  const { add, refresh, save, stop, dashboard } = await fixture();
  await save({ budget: 1000 });
  add(200);
  add(300);
  add(50);
  await refresh();
  expect(stop).toHaveBeenCalledExactlyOnceWith({ threadId: "t" });
  expect((await dashboard()).windows[0]).toMatchObject({ tokens: 550, blocked: true });
});

it("preserves a hold reached before a post-poll delta and expires it without new readings", async () => {
  const { add, refresh, save, dashboard, usageLimits } = await fixture();
  await save({ autoPause: "always", personal: 1 });
  add(1e6);
  add(1, now + 1);
  vi.setSystemTime(now + 1);
  // The source's last reading precedes the final delta.
  usageLimits.mockRejectedValue(Error("offline"));
  await refresh();
  expect((await dashboard()).windows[0]).toMatchObject({ blocked: true, stale: true });
  vi.setSystemTime(now + STALE_MS + 1);
  await vi.advanceTimersByTimeAsync(30_000);
  expect((await dashboard()).windows[0].blocked).toBe(false);
});
