import { createFakePluginHost, makeMessageDispatchHookContext } from "@get-bb/plugin-sdk/testing";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import * as pricing from "../distribution.js";
import { DEFAULT_POLICY, Ledger, STALE_MS, subKey, windowKey } from "../ledger.js";
import plugin from "../server.js";
import { Peer } from "../sync.js";
import * as insights from "../insights.js";
import type { CompactSnapshot, Dashboard } from "../types.js";
import { UsageGrid } from "../ui/Compact.js";
import { DashboardView } from "../ui/Dashboard.js";
import { dateTime } from "../ui/format.js";

const dispose: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const fn of dispose.splice(0)) await fn();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const meta = { provider: "codex", host: "private-host", account: "private-account" };
function fixture(model = "gpt-6.3-astra") {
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
    model,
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

it("keeps remote model estimates through dashboard RPC and exposes only the matching cap on the rail", async () => {
  const { bb, harness, ledger, read, now } = fixture();
  ledger.set("connection", {
    url: "https://example.org",
    member: "guest",
    device: "bb",
    lastSync: now,
    error: null,
    invitedCaps: { [subKey(meta)]: 15 },
    remote: [
      {
        pool: "codex",
        window: "7d",
        end: now + 1000,
        meter: 36,
        members: [
          {
            member: "guest",
            cap: 15,
            tokens: 20000,
            lastSeen: now,
            used: null,
            projected: true,
            assumedAstra: true,
            independent: 7.4,
          },
        ],
      },
    ],
  });
  await plugin(bb);
  const dashboard = (await harness.callRpc("dashboard")) as Dashboard;
  expect(dashboard.hub?.remote?.[0].members[0]).toMatchObject({
    projected: true,
    assumedAstra: true,
    independent: 7.4,
  });
  expect(dashboard.hub).not.toHaveProperty("invitedCaps");
  expect((await read()).windows[0]).toMatchObject({ invitedCap: 15, cap: 50, shared: false });
});

it("projects presence only for a separate paired Hermes profile on the admin rail", async () => {
  const { bb, ledger, read, now } = fixture();
  const counts = { requests: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0 };
  const agent = {
    id: "11111111-1111-4111-8111-111111111111",
    name: "Lab",
    revoked: false,
    pendingUntil: null,
    lastSeen: now,
    week: counts,
    month: counts,
    models: [],
    moreModels: false,
  };
  const linked = { ...agent, id: "22222222-2222-4222-8222-222222222222", name: "Linked" };
  const connection = {
    member: "owner",
    device: "bb",
    url: "https://example.org",
    admin: true,
    lastSync: now,
    error: null,
    hermesQuota: { id: linked.id, subscription: subKey(meta), pool: "codex" },
    hermes: [
      agent,
      linked,
      { ...agent, name: "Invite", id: "33333333-3333-4333-8333-333333333333", pendingUntil: now + 1000 },
      { ...agent, name: "Gone", id: "44444444-4444-4444-8444-444444444444", revoked: true },
    ],
  };
  ledger.set("connection", connection);
  await plugin(bb);
  const result = await read();
  expect(result.guestsCurrent).toBe(true);
  expect(result.guests).toEqual([
    { name: "Lab", hue: expect.any(Number), lastSeen: now, requests: 0 },
  ]);
  vi.setSystemTime(now + 120001);
  expect((await read()).guestsCurrent).toBe(false);
  vi.setSystemTime(now);
  ledger.set("connection", { ...connection, reachable: false });
  expect((await read()).guestsCurrent).toBe(false);
  ledger.set("connection", { ...connection, admin: false });
  expect(await read()).not.toHaveProperty("guests");
  expect(await read()).not.toHaveProperty("guestsCurrent");
});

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
    personalUsed: row.personalUsed,
    cap: 50,
    source: "automatic",
    blocked: false,
    warning: false,
    shared: false,
    action: "wait",
    partial: false,
    budgetWeighted: false,
    estimated: true,
    me: row.personalUsed,
    others: 78 - row.personalUsed!,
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
    personalUsed: 25,
  });
  const full = (await harness.callRpc("dashboard")) as Dashboard;
  expect(full.windows[0]).toMatchObject({ allowance: 25, used: 25 });
  expect(JSON.stringify(result)).not.toContain("private-");
});

it("skips dashboard totals and forecasting on text status", async () => {
  const { bb, harness } = fixture();
  await plugin(bb);
  const unassigned = vi.spyOn(Ledger.prototype, "unassigned");
  const forecast = vi.spyOn(insights, "forecast");
  expect((await harness.runCli(["status"])).exitCode).toBe(0);
  expect(unassigned).not.toHaveBeenCalled();
  expect(forecast).not.toHaveBeenCalled();
  const result = await harness.runCli(["status", "--json"]);
  expect(result.exitCode).toBe(0);
  expect(unassigned).toHaveBeenCalledTimes(1);
  expect(forecast).toHaveBeenCalledTimes(JSON.parse(result.stdout).windows.length);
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
  expect(await harness.callRpc("action", hide)).toBeNull();
  const full = (await harness.callRpc("dashboard")) as Dashboard;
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

it("shares exactly the chosen subscriptions when joining and validates them before using the code", async () => {
  const { bb, harness, ledger } = fixture();
  const subscription = subKey(meta);
  ledger.configure(subscription, { ...DEFAULT_POLICY, includeDesktop: true, personal: 40 });
  await plugin(bb);
  const join = vi.spyOn(Peer.prototype, "join").mockImplementation(async () => {
    ledger.set("connection", {
      member: "friend",
      device: "bb",
      url: "https://example.org",
      error: null,
      lastSync: null,
    });
  });
  vi.spyOn(Peer.prototype, "sync").mockResolvedValue(undefined as never);
  const action = {
    type: "join",
    url: "https://example.org",
    invite: "a".repeat(43),
    pools: { codex: "team" },
    share: [subscription],
  };
  for (const bad of [
    { ...action, share: ["0".repeat(32)] },
    { ...action, pools: { gemini: "team" } },
    { ...action, share: [subscription, subscription] },
    { ...action, pools: { codex: "bad pool" } },
  ])
    await expect(harness.callRpc("action", bad)).rejects.toThrow();
  expect(join).not.toHaveBeenCalled();
  expect(ledger.find(subscription)?.policy.pool).toBe("");
  await harness.callRpc("action", action);
  expect(join).toHaveBeenCalledWith(action.url, action.invite, action.pools, false);
  expect(ledger.find(subscription)?.policy).toMatchObject({
    pool: "team",
    shareDesktop: true,
    includeDesktop: true,
    personal: 40,
  });
});

it("counts Codex outside BB from the first shared record only when the person joining asks for it", async () => {
  for (const desktop of [undefined, true, false]) {
    const { bb, harness, ledger } = fixture();
    const subscription = subKey(meta);
    ledger.configure(subscription, DEFAULT_POLICY);
    await plugin(bb);
    vi.spyOn(Peer.prototype, "join").mockImplementation(async () => {
      ledger.set("connection", {
        member: "friend",
        device: "bb",
        url: "https://example.org",
        lastSync: null,
        error: null,
      });
    });
    vi.spyOn(Peer.prototype, "sync").mockResolvedValue(undefined as never);
    await harness.callRpc("action", {
      type: "join",
      url: "https://example.org",
      invite: "a".repeat(43),
      pools: { codex: "team" },
      share: [subscription],
      ...(desktop !== undefined && { desktop }),
    });
    const { policy } = ledger.find(subscription)!;
    expect([!!policy.includeDesktop, !!policy.shareDesktop]).toEqual([!!desktop, !!desktop]);
    expect(policy.pool).toBe("team");
  }
});

it("saves shared quotas on the Hub first and keeps local ones untouched when it refuses", async () => {
  const { bb, harness, ledger } = fixture();
  const subscription = subKey(meta);
  const policy = { ...DEFAULT_POLICY, pool: "team", personal: 50 };
  ledger.configure(subscription, policy);
  ledger.set("connection", {
    member: "owner",
    device: "mac",
    url: "https://example.org",
    error: null,
    lastSync: null,
    quotas: [{ pool: "team", caps: { owner: 50, friend: 50 } }],
  });
  await plugin(bb);
  vi.spyOn(Peer.prototype, "sync").mockResolvedValue(undefined as never);
  const setQuota = vi.spyOn(Peer.prototype, "setQuota").mockRejectedValueOnce(Error("refused"));
  const save = { type: "save", subscription, policy, caps: { owner: 85, friend: 15 } };
  await expect(harness.callRpc("action", save)).rejects.toThrow(/refused/);
  expect(ledger.find(subscription)?.policy.personal).toBe(50);
  setQuota.mockResolvedValueOnce(undefined);
  await harness.callRpc("action", save);
  expect(setQuota).toHaveBeenLastCalledWith("team", { owner: 85, friend: 15 });
  expect(ledger.find(subscription)?.policy.personal).toBe(85);
  await expect(harness.callRpc("action", { ...save, policy: { ...policy, pool: "" } })).rejects.toThrow(
    /Share/,
  );
});

it("shows named member shares without IDs and drops saved manual calibration on request", async () => {
  const { bb, harness, ledger, read } = fixture();
  const subscription = subKey(meta);
  ledger.configure(subscription, { ...DEFAULT_POLICY, pool: "team" });
  const now = Date.now();
  const w = ledger.windows(now)[0];
  ledger.set("connection", {
    member: "owner",
    device: "mac",
    url: "https://example.org",
    error: null,
    lastSync: now,
  });
  const member = { cap: 50, tokens: 100000, used: 0.25, models: [], lastSeen: now };
  ledger.set("hubwin:" + windowKey("team", w.label, w.end!), {
    pool: "team",
    window: w.label,
    end: w.end!,
    cap: 50,
    deviceShare: 100,
    allowance: 50,
    version: 1,
    split: "weighted",
    reading: w.total,
    rate: 4,
    members: [
      { ...member, member: "owner" },
      { ...member, member: "private-friend", used: 20 },
    ],
  });
  await plugin(bb);
  const rename = async (name: string, member = "private-friend") => {
    expect(await harness.callRpc("action", { type: "rename", member, name })).toBeNull();
    return (await harness.callRpc("dashboard")) as Dashboard;
  };
  const renamed = await rename(" Аня ");
  expect(renamed.hub?.people).toEqual([{ member: "private-friend", name: "Аня", color: 0 }]);
  expect((await rename("Alex", "owner")).hub?.selfName).toBe("Alex");
  expect((await read()).windows.find((x) => x.id === w.id)?.selfName).toBe("Alex");
  for (const bad of [rename("x".repeat(41)), rename("a\nb"), rename("Аня", "owner"), rename("X", "nobody")])
    await expect(bad).rejects.toThrow();
  const row = (await read()).windows.find((x) => x.id === w.id)!;
  expect(row).toMatchObject({ shared: true, peers: [{ name: "Аня", color: 0, used: 20 }] });
  expect(row.others).toBeCloseTo(78 - row.personalUsed! - 20);
  expect(JSON.stringify(row)).not.toContain("private-");

  vi.spyOn(Peer.prototype, "sync").mockResolvedValue(undefined as never);
  const configure = vi.spyOn(Ledger.prototype, "configure");
  const policy = { ...DEFAULT_POLICY, pool: "team" };
  await harness.callRpc("action", { type: "save", subscription, policy, simple: true });
  expect(configure).toHaveBeenLastCalledWith(subscription, expect.anything(), true);
});

it("does not change Hub-wide reporting consent when sharing another subscription", async () => {
  const { bb, harness, ledger } = fixture();
  ledger.set("connection", {
    member: "me",
    device: "mac",
    url: "https://example.org",
    lastSync: null,
    error: null,
    weightedV1: true,
  });
  const guest = { ...meta, provider: "other" };
  ledger.limits({ ...guest, at: Date.now(), windows: [{ label: "7d", used: 10, end: Date.now() + 60000 }] });
  ledger.configure(subKey(guest), { ...DEFAULT_POLICY, pool: "other" });
  await plugin(bb);
  vi.spyOn(Peer.prototype, "sync").mockResolvedValue(undefined as never);
  const save = async () => {
    await harness.callRpc("action", {
      type: "save",
      subscription: subKey(meta),
      policy: { ...DEFAULT_POLICY, pool: "team" },
    });
    return (await harness.callRpc("dashboard")) as Dashboard;
  };
  expect((await save()).hub?.reportsEnabled).toBeUndefined();
  for (const enabled of [true, false]) {
    await harness.callRpc("action", { type: "reports", enabled });
    expect((await save()).hub?.reportsEnabled).toBe(enabled);
  }
});

it("includes missing seats and the same provisional balance in the rail and dashboard", async () => {
  const { bb, ledger, read, now, harness } = fixture();
  ledger.configure(subKey(meta), { ...DEFAULT_POLICY, pool: "team" });
  const w = ledger.windows(now)[0];
  ledger.set("connection", {
    member: "owner",
    device: "mac",
    url: "https://example.org",
    error: null,
    lastSync: now,
  });
  ledger.set("hubwin:" + windowKey("team", w.label, w.end!), {
    pool: "team",
    window: w.label,
    end: w.end,
    cap: 85,
    deviceShare: 100,
    allowance: 85,
    version: 1,
    split: "waiting",
    members: [
      { member: "owner", cap: 85, tokens: 100000, used: null, lastSeen: now, models: [] },
      { member: "private-friend", cap: 15, tokens: 0, used: null, lastSeen: null, models: [] },
    ],
  });
  await plugin(bb);
  const dash = (await harness.callRpc("dashboard")) as Dashboard;
  const row = (await read()).windows[0];
  expect(row).toMatchObject({ me: 0.25, others: 77.75, peers: [{ cap: 15, used: null }] });
  expect(row.me).toBe(dash.windows[0].localEstimate);
  expect(row.peers?.[0]).not.toHaveProperty("member");
  expect(JSON.stringify(dash)).not.toContain("meterCosts");
});

it("marks a local turn newer than the provider poll in the compact snapshot", async () => {
  const { bb, ledger, read, now } = fixture();
  ledger.configure(subKey(meta), { ...DEFAULT_POLICY, pool: "team" });
  vi.setSystemTime(now + 100);
  ledger.ingest({
    ...meta,
    at: now + 100,
    id: "later",
    threadId: "local",
    session: "local",
    title: "Local",
    model: "gpt-6.3-astra",
    tokens: 900,
    input: 900,
    cacheRead: 0,
    cacheWrite: 0,
    output: 0,
    reasoning: 0,
  });
  await plugin(bb);
  expect((await read()).windows[0].tokenReportState).toBe("invalid");
});

it.each([false, true])(
  "reports whether the provider poll covers peer activity (polled = %s)",
  async (polled) => {
    const { bb, ledger, read, now } = fixture();
    ledger.configure(subKey(meta), { ...DEFAULT_POLICY, pool: "team" });
    const w = ledger.windows(now)[0];
    const later = now + 100;
    vi.setSystemTime(later);
    ledger.set("connection", {
      member: "owner",
      device: "mac",
      url: "https://example.org",
      lastSync: later,
      error: null,
    });
    const seat = { cap: 50, used: null, models: [] };
    ledger.set("hubwin:" + windowKey("team", w.label, w.end!), {
      pool: "team",
      window: w.label,
      end: w.end,
      cap: 50,
      deviceShare: 100,
      allowance: 50,
      version: 1,
      split: "waiting",
      members: [
        { ...seat, member: "owner", tokens: 100000, lastSeen: now },
        { ...seat, member: "friend", tokens: 900000, lastSeen: later },
      ],
    });
    if (polled)
      ledger.limits({
        ...meta,
        at: later,
        planLabel: "Pro",
        windows: [{ label: "Weekly limit", used: 78, end: w.end! }],
      });
    await plugin(bb);
    const row = (await read()).windows[0];
    expect(row.peers?.[0].reported).toBe(true);
    expect(row.peers?.[0]).not.toHaveProperty("tokens");
    expect(row.asOf).toBe(polled ? later : now);
    expect(row.tokenReportState).toBe(polled ? undefined : "invalid");
  },
);

it.each([false, true])(
  "keeps only current zeroes without extended reports (local activity after sync = %s)",
  async (newWork) => {
    const { bb, ledger, read, now, harness } = fixture();
    ledger.db.exec("DELETE FROM aq_events");
    vi.setSystemTime(now + 1);
    ledger.limits({
      ...meta,
      at: now + 1,
      planLabel: "Pro",
      windows: [{ label: "Weekly limit", used: 0, end: now + 5 * 86400_000 }],
    });
    ledger.configure(subKey(meta), { ...DEFAULT_POLICY, pool: "team" });
    const w = ledger.windows(now + 1)[0];
    ledger.set("connection", {
      member: "owner",
      device: "mac",
      url: "https://example.org",
      lastSync: now + 1,
      reportsEnabled: false,
      error: null,
    });
    const seat = { cap: 50, tokens: 0, used: 0, lastSeen: now + 1, models: [] };
    ledger.set("hubwin:" + windowKey("team", w.label, w.end!), {
      pool: "team",
      window: w.label,
      end: w.end,
      cap: 50,
      deviceShare: 100,
      allowance: 50,
      version: 1,
      members: [
        { ...seat, member: "owner" },
        { ...seat, member: "friend" },
        { ...seat, member: "absent", used: null, lastSeen: null },
      ],
    });
    if (newWork) {
      vi.setSystemTime(now + 2);
      ledger.ingest({
        ...meta,
        at: now + 2,
        id: "local-turn",
        threadId: "local",
        session: "local",
        title: "Local",
        model: "gpt-6.3-astra",
        tokens: 900,
        input: 900,
        cacheRead: 0,
        cacheWrite: 0,
        output: 0,
        reasoning: 0,
      });
    }
    await plugin(bb);
    const dash = (await harness.callRpc("dashboard")) as Dashboard;
    expect(dash.windows[0]).toMatchObject({ split: "waiting", personalUsed: null, blocked: false });
    expect(dash.windows[0].tokens).toBe(newWork ? 900 : 0);
    expect((await read()).windows[0]).toMatchObject({
      total: 0,
      me: newWork ? null : 0,
      peers: [{ used: 0 }, { used: null }],
    });
  },
);

it.each([
  { linked: true, total: 6, expected: null },
  { linked: true, total: 6, expected: null, confirmed: true },
  { linked: true, total: 0, expected: 0 },
  { linked: false, total: 6, expected: 0 },
  { linked: true, total: 6, expected: 0, budget: 1000 },
])(
  "reads an idle owner offline (Hermes: $linked, plan: $total%, prior proof: $confirmed)",
  async ({ linked, total, expected, confirmed, budget }) => {
    const { bb, ledger, read, now, harness } = fixture();
    ledger.db.exec("DELETE FROM aq_events");
    vi.setSystemTime(now + 1);
    ledger.limits({
      ...meta,
      at: now + 1,
      planLabel: "Pro",
      windows: [{ label: "Weekly limit", used: total, end: now + 5 * 86400_000 }],
    });
    const subscription = subKey(meta);
    const policy = {
      ...DEFAULT_POLICY,
      pool: "team",
      includeDesktop: true,
      shareDesktop: true,
      budget: budget ?? null,
    };
    ledger.configure(subscription, policy);
    ledger.configure(subscription, { ...policy, shareCalibrated: true });
    const w = ledger.windows(now + 1)[0];
    ledger.set("connection", {
      member: "owner",
      device: "mac",
      url: "https://example.org",
      lastSync: now + 1,
      reportsEnabled: true,
      error: "offline",
      ...(linked && {
        admin: true,
        hermesQuota: { id: "22222222-2222-4222-8222-222222222222", subscription, pool: "team" },
      }),
    });
    const slot = "hubwin:" + windowKey("team", w.label, w.end!);
    const cache = {
      pool: "team",
      window: w.label,
      end: w.end,
      cap: 100,
      deviceShare: 100,
      allowance: 100,
      version: 1,
      members: [{ member: "owner", cap: 100, tokens: 0, used: 0, lastSeen: now + 1, models: [] }],
      ...(linked &&
        !budget && {
          remoteUsage: {
            tokens: 0,
            unpriced: false,
            awaitingCalibration: true,
            // The older version did not distinguish confirmed and assumed zeros.
            ...(confirmed && { memberZeroConfirmed: true }),
          },
        }),
    };
    ledger.set(slot, cache);
    await plugin(bb);
    const row = ((await harness.callRpc("dashboard")) as Dashboard).windows[0];
    expect(row).toMatchObject({ blocked: false, total, members: [{ used: expected, lastSeen: now + 1 }] });
    expect(row.members[0].previousShare).toBe(confirmed ? 0 : undefined);
    if (expected === null) {
      expect(row.personalUsed).toBeNull();
      expect((await read()).windows[0].me).toBeNull();
    }
    expect(ledger.get(slot)).toEqual(cache);
    if (linked) {
      await harness.callRpc("action", {
        type: "hermesQuota",
        id: "22222222-2222-4222-8222-222222222222",
        subscription: null,
      });
      const detached = (await harness.callRpc("dashboard")) as Dashboard;
      expect(detached.hub?.hermesQuota).toBeUndefined();
      expect(detached.windows[0].remoteUsage).toBeUndefined();
      expect(detached.windows[0]).toMatchObject({
        blocked: false,
        members: [{ used: expected, lastSeen: now + 1 }],
      });
      expect(detached.windows[0].members[0].previousShare).toBe(confirmed ? 0 : undefined);
      expect(ledger.get(slot)).toMatchObject({ members: [{ used: 0, lastSeen: now + 1 }] });
      if (expected === null) expect((await read()).windows[0].me).toBeNull();
    }
  },
);

it("keeps delayed report status on the rail without exposing member or device counters", async () => {
  const { bb, ledger, read, now } = fixture();
  ledger.configure(subKey(meta), { ...DEFAULT_POLICY, pool: "team", device: 50 });
  const w = ledger.windows(now)[0];
  ledger.set("connection", {
    member: "owner",
    device: "mac",
    url: "https://example.org",
    names: { "private-friend": "Alex" },
    lastSync: now,
    error: null,
  });
  const seat = { cap: 50, tokens: 200000, used: null, lastSeen: now, models: [] };
  ledger.set("hubwin:" + windowKey("team", w.label, w.end!), {
    pool: "team",
    window: w.label,
    end: w.end,
    cap: 50,
    deviceShare: 50,
    allowance: 25,
    version: 1,
    split: "waiting",
    members: [
      { ...seat, member: "owner" },
      { ...seat, member: "private-friend", lastSeen: now - 120001 },
    ],
  });
  await plugin(bb);
  const [week, short] = (await read()).windows;
  expect(week).toMatchObject({
    peers: [{ reported: true }],
    tokenReportState: "delayed",
    blocked: false,
  });
  expect(JSON.stringify([week, short])).not.toMatch(/"(tokens|memberTokens|hermesTokens)":/);
  expect(JSON.stringify(week)).not.toContain("private-");
});

it.each([
  { state: "never", lag: null, expected: undefined },
  { state: "expired", lag: 130000, expected: undefined },
  { state: "active but empty", lag: 1000, expected: undefined },
  { state: "marked but empty", lag: 1000, verified: true, measured: false, expected: undefined },
  { state: "confirmed", lag: 1000, measured: true, expected: 0 },
  { state: "lost admin access", lag: null, unbound: true, retry: 30000, expected: undefined },
  { state: "measured", lag: 130000, value: 0.5, expected: 0.5 },
  { state: "later heartbeat", lag: 500, renewed: true, verified: true, expected: 0 },
  { state: "revoked", lag: null, revoked: true, expected: undefined },
  { state: "recently revoked", lag: 30000, revoked: true, expected: undefined },
  { state: "legacy reading, later contact", lag: 1000, renewed: true, expected: undefined },
  { state: "first heartbeat", lag: 500, retry: 30000, expected: undefined },
  { state: "first heartbeat just after poll", lag: 500, retry: 3000, expected: undefined },
  { state: "verified on retry", lag: 500, retry: 30000, expected: 0, verified: true },
  { state: "subtotal on retry", lag: 500, retry: 30000, value: 0.5, expected: 0.5 },
])(
  "reads a cached Hermes snapshot without a new period result ($state)",
  async ({ lag, expected, retry, verified, revoked = false, renewed, unbound, measured, value = 0 }) => {
    const { bb, harness, ledger, read, now } = fixture();
    const subscription = subKey(meta);
    const policy = { ...DEFAULT_POLICY, pool: "team", includeDesktop: true, shareDesktop: true };
    ledger.configure(subscription, policy);
    ledger.configure(subscription, { ...policy, shareCalibrated: true });
    const w = ledger.windows(now)[0];
    // On retry /sync gets a new heartbeat, but /hermes/period fails.
    // The provider poll and the saved split still have the same timestamp.
    const at = retry ? now : now - 300000;
    const total = retry ? 78 : 75;
    const lastSync = retry ? now + retry : renewed ? now : at;
    if (retry) vi.setSystemTime(lastSync);
    const totals = { requests: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0 };
    const agent = {
      id: "22222222-2222-4222-8222-222222222222",
      name: "Lab",
      pendingUntil: null,
      revoked,
      lastSeen: lag == null ? null : lastSync - lag,
      week: totals,
      month: totals,
      models: [],
      moreModels: false,
    };
    ledger.set("connection", {
      member: "owner",
      device: "mac",
      url: "https://example.org",
      lastSync,
      admin: !unbound,
      reportsEnabled: true,
      reachable: !!retry,
      hermesUnavailable: !!retry,
      error: retry ? null : "offline",
      ...(!unbound && { hermes: [agent], hermesQuota: { id: agent.id, subscription, pool: "team" } }),
    });
    const slot = "hubwin:" + windowKey("team", w.label, w.end!);
    const apps = {
      bb: 1,
      desktop: 0.5,
      hermes: value,
      hermesTokens: value || (measured ?? verified) ? 100 : 0,
    };
    const cache = {
      pool: "team",
      window: w.label,
      end: w.end,
      cap: 100,
      deviceShare: 100,
      allowance: 100,
      version: 1,
      split: retry ? "waiting" : "partial",
      ...(!retry && {
        reading: total,
        apps,
        appsAt: at,
        remoteUsage: {
          tokens: apps.hermesTokens,
          estimate: value,
          ...(verified && { zeroConfirmed: true }),
          awaitingCalibration: false,
          unpriced: false,
        },
      }),
      members: [
        {
          member: "owner",
          cap: 100,
          tokens: 100000,
          used: retry ? null : 1.5 + value,
          lastSeen: lastSync,
          models: [],
        },
      ],
      // 0.11.13 had no confirmation flag. New readings can remember a
      // verified zero even after a subsequent heartbeat replaces lastSeen.
      savedSplit: {
        at,
        total,
        shares: [1.5 + value],
        apps,
        ...(verified && { hermesZeroConfirmed: true }),
      },
    };
    ledger.set(slot, cache);
    await plugin(bb);
    const dash = (await harness.callRpc("dashboard")) as Dashboard;
    const row = dash.windows.find((r) => r.id === w.id)!;
    if (retry) {
      expect(row.asOf).toBe(at);
      expect(row.remoteUsage).toBeUndefined();
    } else {
      expect(row.remoteUsage).toBeDefined();
      expect(row.remoteUsage?.estimate).toBe(expected);
    }
    expect(row.savedSplit).toMatchObject({
      at,
      total,
      shares: [1.5 + value],
      apps: { bb: 1, desktop: 0.5 },
    });
    expect(row.savedSplit?.apps?.hermes).toBe(expected);
    const rail = (await read()).windows.find((r) => r.id === w.id)!;
    expect(rail).toMatchObject({ savedAt: at, me: 1.5 + value, apps: { bb: 1, desktop: 0.5 } });
    expect(rail.apps?.hermes).toBe(expected);
    expect(ledger.get(slot)).toEqual(cache);
  },
);

it.each([false, true])("recovers the last shared bar without affecting pauses or leaking IDs (cached meter %s)", async (cached) => {
  const { bb, harness, ledger, read, now } = fixture();
  ledger.configure(subKey(meta), { ...DEFAULT_POLICY, pool: "team", autoPause: "always" });
  const w = ledger.windows(now)[0];
  ledger.set("connection", {
    member: "owner",
    device: "mac",
    url: "https://example.org",
    lastSync: now,
    reportsEnabled: true,
    names: { "private-friend": "Alex" },
    error: null,
  });
  const seat = { cap: 50, tokens: 100000, used: null, lastSeen: now, models: [] };
  ledger.set("hubwin:" + windowKey("team", w.label, w.end!), {
    pool: "team",
    window: w.label,
    end: w.end,
    cap: 50,
    deviceShare: 100,
    allowance: 50,
    version: 1,
    split: "waiting",
    members: [
      { ...seat, member: "owner" },
      { ...seat, member: "private-friend" },
    ],
    savedSplit: { at: now - 40000, total: 75, shares: [55, 5] },
  });
  if (cached) vi.spyOn(insights, "panelReading").mockImplementation((_ledger, row) =>
    row.id === w.id ? { ...row, total: 75, latestTotal: 78 } : row);
  await plugin(bb);
  const dash = (await harness.callRpc("dashboard")) as Dashboard;
  expect(dash.windows[0]).toMatchObject({
    total: cached ? 75 : 78,
    personalUsed: null,
    blocked: false,
    savedSplit: { total: 75 },
  });
  const rail = (await read()).windows[0];
  expect(rail).toMatchObject({
    total: 75,
    latestTotal: 78,
    me: 55,
    peers: [{ used: 5 }],
    others: 15,
    savedAt: now - 40000,
    blocked: false,
  });
  expect(JSON.stringify(rail)).not.toMatch(/private-|savedSplit/);
  vi.setSystemTime(now + STALE_MS + 1);
  const stale = (await read()).windows[0];
  expect(stale).toMatchObject({ total: 75, me: 55, others: 15, stale: true });
  expect(stale.latestTotal).toBeUndefined();
  const data = await harness.callRpc("dashboard") as Dashboard;
  const { reading } = pricing.panelUsage({ w: data.windows[0], now: data.now, hub: data.hub });
  expect(reading.total).toBe(75);
  expect(reading.latestTotal).toBeUndefined();
  vi.setSystemTime(w.end!);
  expect((await read()).windows[0].savedAt).toBeUndefined();
});

it.each(["fresh", "delayed"] as const)(
  "carries a peer's current price or a confirmed increase across compact RPC (%s)",
  async (state) => {
    const { bb, ledger, read, now } = fixture();
    ledger.configure(subKey(meta), { ...DEFAULT_POLICY, pool: "team" });
    const w = ledger.windows(now)[0];
    ledger.set("connection", {
      member: "owner",
      device: "mac",
      url: "https://example.org",
      lastSync: now,
      reportsEnabled: true,
      names: { "private-friend": "Alex" },
      error: null,
    });
    const seat = { cap: 50, tokens: 100000, used: null, lastSeen: now, models: [] };
    ledger.set("hubwin:" + windowKey("team", w.label, w.end!), {
      pool: "team",
      window: w.label,
      end: w.end,
      cap: 50,
      deviceShare: 100,
      allowance: 50,
      version: 1,
      split: "waiting",
      members: [
        { ...seat, member: "owner", lastSeen: state === "fresh" ? now : now - 121000 },
        { ...seat, member: "private-friend", ...(state === "fresh" && { independent: 1.46 }) },
      ],
      savedSplit: { at: now - 200000, total: 75, shares: [55, 0], counts: [100000, 0] },
    });
    await plugin(bb);
    const rail = (await read()).windows[0];
    expect(rail.peers).toMatchObject([
      state === "fresh" ? { name: "Alex", used: 1.46 } : { name: "Alex", used: 0, newActivity: true },
    ]);
    if (state === "fresh") {
      expect(rail.others).toBeNull();
      expect(rail.savedAt).toBeUndefined();
    } else {
      expect(rail.savedAt).toBe(now - 200000);
      expect(rail.latestTotal).toBe(78);
    }
    expect(JSON.stringify(rail)).not.toMatch(/private-|savedSplit|independent/);
  },
);

it.each([false, true])("normalizes the same bar on both panels across provider polls (owner %s)", async (owner) => {
  const { bb, harness, ledger, read, now } = fixture();
  ledger.configure(subKey(meta), { ...DEFAULT_POLICY, pool: "team" });
  const [w] = ledger.windows(now);
  const member = owner ? "publisher" : "guest";
  ledger.set("connection", {
    member, device: "mac", url: "https://example.org", lastSync: now, reportsEnabled: true, error: null,
  });
  const seat = { tokens: 100000, used: null, lastSeen: now, models: [] };
  ledger.set("hubwin:" + windowKey("team", w.label, w.end!), {
    pool: "team", window: w.label, end: w.end, cap: owner ? 80 : 20, deviceShare: 100,
    allowance: owner ? 80 : 20, version: 1, split: "waiting",
    members: [
      { ...seat, member: "publisher", cap: 80, independent: 78, partialEstimate: true },
      { ...seat, member: "guest", cap: 20, independent: 1.5 },
    ].map((m) => ({ ...m, tokens: m.member === member ? 100000 : owner ? 25000 : 400000 })),
  });
  await plugin(bb);
  const compact = await read();
  const rail = compact.windows.find((row) => row.id === w.id)!;
  const ratio = 78 / (78 + 1.5);
  expect(rail).toMatchObject({ total: 78, normalized: true, others: null, blocked: false, cap: owner ? 80 : 20 });
  expect(rail.me).toBeCloseTo((owner ? 78 : 1.5) * ratio);
  expect(rail.peers?.[0].used).toBeCloseTo((owner ? 1.5 : 78) * ratio);
  expect(rail).not.toHaveProperty("estimateConflict");
  const dashboard = await harness.callRpc("dashboard") as Dashboard;
  expect(dashboard.windows.find((row) => row.id === w.id)).toMatchObject({
    total: 78, personalUsed: null, split: "waiting",
    members: [{ independent: 78, used: null }, { independent: 1.5, used: null }],
  });
  const renderDetail = (data: Dashboard) => renderToStaticMarkup(createElement(DashboardView, {
    data, detailId: w.id, openSettings: () => {}, openThread: () => {}, act: async () => {},
  }));
  const renderCompact = (row: typeof rail) => renderToStaticMarkup(createElement(UsageGrid, {
    windows: [row], now: compact.now, onSelect: () => {},
  }));
  const beforeReports = {
    ...dashboard, windows: dashboard.windows.map((row) => row.id === w.id ? { ...row, asOf: now - 1000 } : row),
  };
  for (const html of [
    renderDetail(dashboard), renderCompact(rail),
    renderDetail(beforeReports), renderCompact({ ...rail, tokenReportState: "invalid" }),
  ]) {
    const segments = [...html.matchAll(/<i class="aq-(me|p\d+)" title="[^"]+" style="width:([\d.]+)%/g)];
    expect(segments).toHaveLength(2);
    expect(segments[0][1]).toBe("me");
    expect(segments[1][1]).toMatch(/^p\d+$/);
    expect(Number(segments[0][2])).toBeCloseTo(rail.me!);
    expect(Number(segments[1][2])).toBeCloseTo(rail.peers![0].used!);
    expect(html).not.toMatch(/Separate estimates|Last reading|of recorded activity|of plan by activity|class="aq-unavailable"/);
  }
});

it.each([[12, 0], [76, 0], [78, 0], [78, 60000]])("keeps Hermes separate from the Mac subtotal of %s during a %s ms lag", async (local, lag) => {
  const { bb, ledger, read, now, harness } = fixture();
  const subscription = subKey(meta);
  const policy = { ...DEFAULT_POLICY, pool: "team", includeDesktop: true, shareDesktop: true };
  ledger.configure(subscription, policy);
  ledger.configure(subscription, { ...policy, shareCalibrated: true });
  const [w] = ledger.windows(now);
  const counts = { requests: 1, input: 100, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0 };
  const agent = {
    id: "22222222-2222-4222-8222-222222222222", name: "Lab", pendingUntil: null, revoked: false,
    lastSeen: now, week: counts, month: counts, models: [], moreModels: false,
  };
  ledger.set("connection", {
    member: "owner", device: "mac", url: "https://example.org", lastSync: now, reportsEnabled: true,
    admin: true, error: null, hermesQuota: { id: agent.id, subscription, pool: "team" }, hermes: [agent],
  });
  const seat = { cap: 50, tokens: 100000, used: null, lastSeen: now, models: [] };
  ledger.set("hubwin:" + windowKey("team", w.label, w.end!), {
    pool: "team", window: w.label, end: w.end, cap: 50, deviceShare: 100, allowance: 50, version: 1, split: "waiting",
    members: [{ ...seat, member: "owner", independent: local, partialEstimate: true },
      { ...seat, member: "guest", independent: 1.5, partialEstimate: true }],
    remoteUsage: {
      tokens: 100, unpriced: false, awaitingCalibration: true,
      preview: { start: w.start, at: now - lag, total: w.total, local, hermes: 1.25, byPlan: local === 76 },
    },
    savedSplit: { at: now - 50000, total: 40, shares: [7, 6], apps: { bb: 5, desktop: 0, hermes: 2 } },
  });
  vi.spyOn(insights, "panelReading").mockImplementation((_ledger, current) => ({
    ...current, mac: { ...current.mac!, checkedAt: now, status: "partial" }, partialLocal: true, localEstimate: local - 1e-12,
  }));
  await plugin(bb);
  const row = (await read()).windows.find((r) => r.id === w.id)!;
  const ratio = Math.min(1, 78 / (local + 1.5));
  expect(row).toMatchObject({ partialHermes: 1.25, others: null, partial: true });
  expect(row).not.toHaveProperty("separateEstimates");
  expect(row.me).toBeCloseTo(local * ratio);
  expect(row.peers![0].used).toBeCloseTo(1.5 * ratio);
  expect(!!row.normalized).toBe(local === 78);
  expect(row.partialHermesAt).toBe(lag ? now - lag : undefined);
  expect(row.previous?.hermes).toBeUndefined();
  const data = await harness.callRpc("dashboard") as Dashboard;
  for (const html of [
    renderToStaticMarkup(createElement(DashboardView, {
      data, detailId: w.id, openSettings: () => {}, openThread: () => {}, act: async () => {},
    })),
    renderToStaticMarkup(createElement(UsageGrid, { windows: [row], now, onSelect: () => {} })),
  ]) {
    const legend = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    if (html.includes('class="aq-grid"')) {
      expect(legend).toContain("Hermes 1.25%");
      expect(legend).not.toMatch(/separate estimate|as of|assumed plan rate|Estimates exceed/);
      expect(html).toContain("separate estimate outside the bar");
      expect(html.includes("Saved · " + dateTime(now - lag))).toBe(!!lag);
      expect(legend.includes("!")).toBe(local + 1.5 + 1.25 > 78);
    } else {
      expect(legend).toContain("Hermes ≈1.25% · separate estimate");
      expect(legend.includes("separate estimate · as of")).toBe(!!lag);
    }
    expect(html.includes("assumed plan rate")).toBe(local === 76);
    expect(html.includes("Estimates exceed plan usage")).toBe(local + 1.5 + 1.25 > 78);
    expect(legend).not.toContain("(partial)");
    expect(legend).toMatch(/Me ≈?\d/);
    expect(legend).toMatch(/guest ≈?\d/);
    const segments = [...html.matchAll(/<i class="aq-(me|p\d+|source-2)" title="[^"]+" style="width:([\d.]+)%/g)];
    expect(segments).toHaveLength(2);
    expect(Number(segments[0][2])).toBeCloseTo(row.me!);
    expect(Number(segments[1][2])).toBeCloseTo(row.peers![0].used!);
    expect(legend).not.toMatch(/Hermes ≈?2%|of plan by activity/);
  }
});

it.each([10, 12])("resolves Hermes history after refreshing the member price to %s", async (independent) => {
  const { bb, ledger, read, now, harness } = fixture();
  ledger.configure(subKey(meta), { ...DEFAULT_POLICY, pool: "team" });
  const [w] = ledger.windows(now);
  const at = now - 50000;
  ledger.set("connection", {
    member: "owner", device: "mac", url: "https://example.org", lastSync: now, reportsEnabled: true, error: null,
  });
  const seat = { cap: 50, tokens: 100000, used: null, lastSeen: now, models: [] };
  ledger.set("hubwin:" + windowKey("team", w.label, w.end!), {
    pool: "team", window: w.label, end: w.end, cap: 50, deviceShare: 100, allowance: 50, version: 1, split: "waiting",
    members: [{ ...seat, member: "owner", independent }, { ...seat, member: "guest" }],
    savedSplit: { at, total: 40, shares: [7, 6], apps: { bb: 5, desktop: 0, hermes: 2 } },
  });
  vi.spyOn(insights, "modelPanel").mockImplementation((_ledger, current) => ({
    ...current, warning: !!current.warning, modelEstimate: true, apps: { bb: 9, desktop: 0, hermes: 1 },
    remoteUsage: { tokens: 100, awaitingCalibration: true, unpriced: false },
  }));
  await plugin(bb);
  const row = (await read()).windows.find((r) => r.id === w.id)!;
  expect(row.me).toBe(independent);
  expect(row.previous?.hermes).toBe(independent === 10 ? undefined : 2);
  const data = await harness.callRpc("dashboard") as Dashboard;
  for (const html of [
    renderToStaticMarkup(createElement(DashboardView, {
      data, detailId: w.id, openSettings: () => {}, openThread: () => {}, act: async () => {},
    })),
    renderToStaticMarkup(createElement(UsageGrid, { windows: [row], now, onSelect: () => {} })),
  ]) {
    const legend = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    expect(legend).toMatch(independent === 10 ? /Hermes ≈?1%/ : /Hermes ≈?2%/);
    // The guest always has a dated share. Check the marker on Hermes itself.
    expect(/≈?[12]%(?:<\/strong>)?<span class="aq-saved"/.test(html)).toBe(independent !== 10);
    expect(html).toContain(`title="Saved · ${dateTime(at)}"`);
    expect(html).not.toContain("Last reading");
    expect(legend).not.toMatch(independent === 10 ? /Hermes ≈?2%/ : /Hermes ≈?1%/);
  }
});

it.each([false, true])("shows the last dated member estimate only in the legend with reversed roles %s", async (owner) => {
  const { bb, ledger, read, now } = fixture();
  ledger.configure(subKey(meta), { ...DEFAULT_POLICY, pool: "team" });
  const [w] = ledger.windows(now);
  const missing = owner ? "publisher" : "guest";
  ledger.set("connection", {
    member: "publisher", device: "mac", url: "https://example.org",
    lastSync: now, reportsEnabled: true, error: null,
  });
  const seat = { tokens: 100000, used: null, lastSeen: now, models: [] };
  const at = now - 50000;
  ledger.set("hubwin:" + windowKey("team", w.label, w.end!), {
    pool: "team", window: w.label, end: w.end, cap: 80, deviceShare: 100, allowance: 80, version: 1, split: "waiting",
    members: [{ ...seat, member: "publisher", cap: 80 }, { ...seat, member: "guest", cap: 20 }]
      .map((m) => ({ ...m, ...(m.member !== missing && { independent: 9 }) })),
    savedSplit: { at, total: 70, shares: [31, 17] },
  });
  await plugin(bb);
  const result = await read();
  const rail = result.windows.find((row) => row.id === w.id)!;
  expect(rail).toMatchObject({
    total: 78,
    me: owner ? null : 9,
    peers: [owner ? { used: 9 } : { used: null, previousUsed: 17 }],
    previous: owner ? { at, me: 31 } : { at },
    others: null,
  });
  expect(rail.savedAt).toBeUndefined();
  const html = renderToStaticMarkup(createElement(UsageGrid, {
    windows: [rail], now: result.now, onSelect: () => {},
  }));
  expect(html).toContain(owner ? "≈31%" : "≈17%");
  expect(html).toContain(`title="Saved · ${dateTime(at)}"`);
  expect(html).not.toMatch(/Last reading|Pending|title="[^"]+≈(?:17|31)%/);
  vi.setSystemTime(w.end!);
  expect((await read()).windows.find((row) => row.id === w.id)?.previous).toBeUndefined();
});

it.each(["local", "reported", "delayed"] as const)(
  "never resurrects a saved personal zero after activity (%s)",
  async (state) => {
    const { bb, ledger, read, now } = fixture();
    ledger.configure(subKey(meta), { ...DEFAULT_POLICY, pool: "team", autoPause: "always" });
    const [w] = ledger.windows(now);
    ledger.set("connection", {
      member: "guest", device: "bb", url: "https://example.org",
      lastSync: now, reportsEnabled: true, error: null,
    });
    const seat = { tokens: 100000, used: null, lastSeen: now, models: [] };
    const at = now - 300000;
    ledger.set("hubwin:" + windowKey("team", w.label, w.end!), {
      pool: "team", window: w.label, end: w.end, cap: 20, deviceShare: 100, allowance: 20, version: 1,
      split: "waiting",
      members: [
        { ...seat, member: "publisher", cap: 80, lastSeen: state === "delayed" ? now - 121000 : now },
        { ...seat, member: "guest", cap: 20, tokens: state === "local" ? 0 : seat.tokens },
      ],
      savedSplit: { at, total: 45, shares: [38, 0], counts: [100000, 0] },
    });
    await plugin(bb);
    const result = await read();
    const rail = result.windows.find((row) => row.id === w.id)!;
    // An expired peer enables the existing local-only estimate.
    const delayed = state === "delayed";
    expect(rail).toMatchObject({ total: 78, me: delayed ? 0.25 : null, others: null,
      cap: 20, blocked: false,
      previous: { at }, peers: [{ used: null, previousUsed: 38 }] });
    expect(rail.savedAt).toBeUndefined();
    expect(rail.previous?.me).toBeUndefined();
    const html = renderToStaticMarkup(createElement(UsageGrid, {
      windows: [rail], now: result.now, onSelect: () => {},
    }));
    expect(html).not.toMatch(/(?:Me|Mine) ≈?0%|Pending/);
    expect(html).toContain("≈38%");
    expect(html).toContain(`title="Saved · ${dateTime(at)}"`);
    expect(html).not.toContain("Last reading");
  },
);

it.each(["publisher", "guest"])("keeps unpriced seats from RPC to both panels for %s", async (member) => {
  const { bb, harness, ledger, read, now } = fixture();
  ledger.configure(subKey(meta), { ...DEFAULT_POLICY, pool: "team" });
  const [w] = ledger.windows(now);
  const cap = member === "publisher" ? 70 : 30;
  const other = member === "publisher" ? "guest" : "publisher";
  ledger.set("connection", {
    member, device: "bb", url: "https://example.org", lastSync: now, reportsEnabled: true, error: null,
  });
  const seat = { tokens: 100000, used: null, lastSeen: now, models: [] };
  ledger.set("hubwin:" + windowKey("team", w.label, w.end!), {
    pool: "team", window: w.label, end: w.end, cap, deviceShare: 100, allowance: cap, version: 1,
    split: "waiting", members: [
      { ...seat, member: "publisher", cap: 70 },
      { ...seat, member: "guest", cap: 30, overMeter: true },
    ],
  });
  await plugin(bb);
  const rail = (await read()).windows.find((row) => row.id === w.id)!;
  expect(rail).toMatchObject({ me: null, cap, peers: [{ reported: true, used: null, cap: 100 - cap }] });
  expect(rail.previous).toBeUndefined();
  expect(rail.overMeter).toBe(true);
  const data = await harness.callRpc("dashboard") as Dashboard;
  const card = renderToStaticMarkup(createElement(DashboardView, {
    data, detailId: w.id, openSettings: () => {}, openThread: () => {}, act: async () => {},
  }));
  for (const html of [card, renderToStaticMarkup(createElement(UsageGrid, {
    windows: [rail], now, onSelect: () => {},
  }))]) {
    const text = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    expect(html).toContain("A model estimate exceeded plan usage and was excluded.");
    expect(text).toContain("Me — · cap " + cap + "%");
    expect(text).toContain(other + " — · cap " + (100 - cap) + "%");
    expect(text).not.toMatch(/pending|Me 0%|guest 0%|publisher 0%/i);
  }
});

it("labels a priceable BB subset on both panels without a full estimate or a pause", async () => {
  const { bb, harness, ledger, read, now } = fixture();
  ledger.configure(subKey(meta), { ...DEFAULT_POLICY, pool: "team", autoPause: "always" });
  ledger.ingest({
    ...meta, at: now - 100, id: "extra", threadId: "thread", session: "child-example",
    model: "unknown", tokens: 100, input: 100, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0,
  });
  const [w] = ledger.windows(now);
  ledger.set("connection", {
    member: "guest", device: "bb", url: "https://example.org", lastSync: now, reportsEnabled: true, error: null,
  });
  const seat = { used: null, lastSeen: now, models: [] };
  ledger.set("hubwin:" + windowKey("team", w.label, w.end!), {
    pool: "team", window: w.label, end: w.end, cap: 30, deviceShare: 100, allowance: 30, version: 1,
    split: "waiting", members: [
      { ...seat, member: "publisher", cap: 70, tokens: 100, independent: 2 },
      { ...seat, member: "guest", cap: 30, tokens: w.tokens },
    ],
  });
  await plugin(bb);
  const rail = (await read()).windows.find((row) => row.id === w.id)!;
  expect(rail).toMatchObject({ me: 0.25, partialLocal: true, blocked: false, personalUsed: null });
  const data = await harness.callRpc("dashboard") as Dashboard;
  for (const html of [
    renderToStaticMarkup(createElement(DashboardView, {
      data, detailId: w.id, openSettings: () => {}, openThread: () => {}, act: async () => {},
    })),
    renderToStaticMarkup(createElement(UsageGrid, { windows: [rail], now, onSelect: () => {} })),
  ]) {
    const text = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    expect(text).toMatch(/Me ≈?0\.3%/);
    expect(text).toMatch(/publisher ≈?2%/);
    expect(text).not.toMatch(/Astra assumed|Pending|No recent peer report/i);
  }
});

it("dates a saved partial peer independently, keeps the gap unassigned and explains it in both panels", async () => {
  const { bb, harness, ledger, read, now } = fixture();
  ledger.configure(subKey(meta), { ...DEFAULT_POLICY, pool: "team" });
  const w = ledger.windows(now)[0];
  ledger.set("connection", {
    member: "owner", device: "bb", url: "https://example.org", lastSync: now, reportsEnabled: true, error: null,
    names: { "private-guest": "Sam" },
  });
  const at = now - 420000;
  const seat = { tokens: 100000, used: null, lastSeen: now, models: [] };
  ledger.set("hubwin:" + windowKey("team", w.label, w.end!), {
    pool: "team", window: w.label, end: w.end, cap: 85, deviceShare: 100, allowance: 85, version: 1,
    split: "waiting", members: [
      { ...seat, member: "owner", cap: 85, independent: 10 },
      { ...seat, member: "private-guest", cap: 15, overMeter: true,
        models: [{ model: "gpt-6.3-astra", tokens: 90000 }, { model: "unknown", tokens: 10000 }],
        lastEstimate: { at, total: 70, used: 2.4567, partial: true } },
    ],
  });
  await plugin(bb);
  const rail = (await read()).windows.find((row) => row.id === w.id)!;
  expect(rail).toMatchObject({ me: 10, peers: [{ used: null, previousAt: at, previousUsed: 2.4567,
    previousPartial: true, hint: expect.stringContaining("Astra estimate exceeds total plan usage") }] });
  expect(JSON.stringify(rail)).not.toMatch(/private-guest|90000|gpt-6.3-astra|lastEstimate/);
  const data = await harness.callRpc("dashboard") as Dashboard;
  const card = renderToStaticMarkup(createElement(DashboardView, {
    data, detailId: w.id, openSettings: () => {}, openThread: () => {}, act: async () => {},
  }));
  expect(card.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ")).toContain(dateTime(at));
  for (const html of [card, renderToStaticMarkup(createElement(UsageGrid, {
    windows: [rail], now, onSelect: () => {},
  }))]) {
    expect(html).toContain("The Astra estimate exceeds total plan usage. Activity with an unknown model was excluded.");
    expect(html).toContain("Saved · " + dateTime(at));
    const text = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    expect(text).toMatch(/Sam ≈?2\.5%/);
    expect(text).toMatch(/Unassigned ≈?68%/);
  }
});

it.each([true, false])("preserves the estimate flag without adding it to the member name when the local scan disagrees (%s)", async (partial) => {
  const { bb, harness, ledger, read, now } = fixture();
  ledger.configure(subKey(meta), { ...DEFAULT_POLICY, pool: "team" });
  const [w] = ledger.windows(now);
  ledger.set("connection", {
    member: "owner", device: "bb", url: "https://example.org", lastSync: now, reportsEnabled: true, error: null,
  });
  const seat = { cap: 50, tokens: w.tokens, used: null, lastSeen: now, models: [] };
  ledger.set("hubwin:" + windowKey("team", w.label, w.end!), {
    pool: "team", window: w.label, end: w.end, cap: 50, deviceShare: 100, allowance: 50, version: 1,
    split: "waiting", members: [
      { ...seat, member: "owner", independent: 20, partialEstimate: partial },
      { ...seat, member: "guest", independent: 5 },
    ],
  });
  vi.spyOn(insights, "panelReading").mockImplementation((_ledger, row) => ({
    ...row, localEstimate: partial ? 15 : 20, partialLocal: !partial,
  }));
  await plugin(bb);
  const rail = (await read()).windows.find((row) => row.id === w.id)!;
  const data = await harness.callRpc("dashboard") as Dashboard;
  expect(rail.me).toBe(20);
  expect(!!rail.ownPartialEstimate).toBe(partial);
  const compute = vi.spyOn(pricing, "panelUsage");
  for (const html of [
    renderToStaticMarkup(createElement(DashboardView, {
      data, detailId: w.id, openSettings: () => {}, openThread: () => {}, act: async () => {},
    })),
    renderToStaticMarkup(createElement(UsageGrid, {
      windows: [rail], now, onSelect: () => {},
    })),
  ]) {
    const text = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    expect(text).not.toContain("(partial)");
    expect(text).toMatch(/Me (?:\(local\) )?≈?20%/);
    expect(text).toMatch(/guest ≈?5%/);
  }
  expect(compute).toHaveBeenCalledTimes(1);
});

it.each([false, true])("dates the last self estimate independently of an older split (%s)", async (older) => {
  const { bb, harness, ledger, read, now } = fixture("unknown");
  ledger.configure(subKey(meta), { ...DEFAULT_POLICY, pool: "team" });
  const w = ledger.windows(now)[0];
  ledger.set("connection", {
    member: "guest", device: "work", url: "https://example.org", lastSync: now, reportsEnabled: true, error: null,
  });
  const at = now - 300000;
  const before = now - 900000;
  const seat = { tokens: 100000, used: null, models: [] };
  ledger.set("hubwin:" + windowKey("team", w.label, w.end!), {
    pool: "team", window: w.label, end: w.end, cap: 30, deviceShare: 100, allowance: 30, version: 1,
    split: "waiting", members: [
      { ...seat, member: "guest", cap: 30, lastSeen: now, lastEstimate: { at, total: 60, used: 7, partial: true } },
      { ...seat, member: "publisher", cap: 70, lastSeen: before },
    ],
    ...(older && { savedSplit: { at: before, total: 50, shares: [3, 19] } }),
  });
  await plugin(bb);
  const rail = (await read()).windows.find((row) => row.id === w.id)!;
  expect(rail).toMatchObject({ total: 78, me: null, previous: { at, me: 7 }, blocked: false });
  expect(rail.savedAt).toBeUndefined();
  expect(rail.peers?.[0].used).toBeNull();
  if (older) expect(rail.peers?.[0]).toMatchObject({ previousAt: before, previousUsed: 19 });
  else expect(rail.peers?.[0].previousUsed).toBeUndefined();
  const compact = renderToStaticMarkup(createElement(UsageGrid, { windows: [rail], now, onSelect: () => {} }));
  expect(compact).toContain("5m ago");
  if (older) expect(compact).toContain("15m ago");
  const data = await harness.callRpc("dashboard") as Dashboard;
  const card = renderToStaticMarkup(createElement(DashboardView, {
    data, detailId: w.id, openSettings: () => {}, openThread: () => {}, act: async () => {},
  }));
  for (const html of [compact, card]) {
    expect(html).toContain("Saved · " + dateTime(at));
    expect(html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ")).toMatch(/Me ≈?7%/);
    expect(html).not.toContain("Pending");
  }
  const window = data.windows.find(row => row.id === w.id)!;
  const view = (overrides: Partial<typeof window>) => pricing.panelUsage({ w: { ...window, ...overrides }, hub: data.hub, now }).reading;
  const fresh = view({ members: window.members.map(m => m.member === "guest" ? { ...m, independent: 9 } : m) });
  expect(fresh.me).toBe(9);
  expect(fresh.previous?.me).toBeUndefined();
  if (!older) {
    expect(view({ start: at + 1 }).previous).toBeUndefined();
    expect(view({ total: 55 }).previous).toBeUndefined();
    expect(view({ split: "incompatible" }).previous).toBeUndefined();
  }
});
