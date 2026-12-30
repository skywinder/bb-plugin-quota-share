import { afterEach, expect, it, vi } from "vitest";
import { createFakePluginHost, makeMessageDispatchHookContext as dispatch } from "@get-bb/plugin-sdk/testing";
import { withInsights } from "../insights.js";
import { Guard } from "../guard.js";
import { Ledger, DEFAULT_POLICY, subKey } from "../ledger.js";
import plugin from "../server.js";
import type { Dashboard } from "../types.js";
const unmount: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const fn of unmount.splice(0)) await fn();
});
const meta = { host: "h1", provider: "codex", account: "acct" };
const now = Date.now(),
  threadId = "first";
const event = {
  ...meta,
  id: "one",
  at: now,
  threadId,
  model: "gpt",
  input: 500,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  reasoning: 0,
  tokens: 500,
};
const request = (id = threadId, providerId = "codex", message?: string) =>
  dispatch({
    host: { id: "h1" },
    thread: { id, providerId, status: "active" },
    requestedExecution: { providerId, model: "gpt" },
    initiator: "user",
    queuedMessages: message ? [{ id: message, threadId: id, groupWithNext: false }] : [],
  });
const started = (turnId = "one") => ({
  id: "start",
  seq: 1,
  threadId,
  createdAt: now,
  type: "turn/started" as const,
  data: { providerThreadId: "session" },
  scope: { kind: "turn" as const, turnId },
});
function setup() {
  const events = vi.fn(async () => [started()]);
  const stop = vi.fn(async () => ({ ok: true, status: "idle" }));
  const { bb, harness } = createFakePluginHost({
    pluginId: "quota-share-peers",
    sdk: {
      threads: {
        get: async () => request().thread,
        events: { list: events },
        stop,
        queuedMessages: { list: async () => request(threadId, "codex", "q1").queuedMessages },
        list: async () => [],
      },
      hosts: { list: async () => [] },
      system: { usageLimits: async () => ({}) },
    },
  });
  unmount.push(() => harness.lifecycle.dispose());
  const l = new Ledger(bb.storage.database());
  l.limits({ ...meta, at: now, windows: [{ label: "Week", end: now + 100000, used: 82 }] });
  l.configure(subKey(meta), { ...DEFAULT_POLICY, budget: 1000 });
  l.ingest(event);
  const g = new Guard(bb, l, () => {});
  g.refresh(l.windows());
  return { g, l, stop, events, bb, harness };
}
it("holds only the configured subscription and releases one specific queue group", async () => {
  const { g } = setup();
  expect(g.dispatch(request()).action).toBe("wait");
  expect(g.dispatch(request("other", "claude-code")).action).toBe("proceed");
  await g.resume(threadId);
  expect(g.dispatch(request(threadId, "codex", "different")).action).toBe("wait");
  expect(g.dispatch(request("elsewhere")).action).toBe("wait");
  expect(g.dispatch(request(threadId, "codex", "q1")).action).toBe("proceed");
  expect(g.dispatch(request(threadId, "codex", "q1")).action).toBe("wait");
});
it("stops a running thread and scopes a user override to a single turn", async () => {
  const { g, stop } = setup();
  await g.onUsage({ ...event, at: Date.now(), turnId: "one" });
  expect(stop).toHaveBeenCalledOnce();
  expect(g.paused[0].state).toBe("stopped");
  await g.resume(threadId);
  expect(g.dispatch(request()).action).toBe("proceed");
  await g.onUsage({ ...event, at: Date.now(), turnId: "one" });
  expect(stop).toHaveBeenCalledOnce();
  g.finished(threadId, "one");
  expect(g.dispatch(request()).action).toBe("wait");
  await g.onUsage({ ...event, at: 0, turnId: "one" });
  expect(stop).toHaveBeenCalledOnce();
});
it("runs the plugin in BB's fake host with typed dashboard and action RPCs", async () => {
  const { bb, harness } = setup();
  await plugin(bb);
  const d = (await harness.callRpc("dashboard")) as Dashboard;
  expect(d.windows[0]).toMatchObject({ blocked: true, used: 50, cap: 50 });
  expect(d.windows[0].sessions).toMatchObject([{ threadId, tokens: 500 }]);
  const run = harness.registrations.hooks["message.dispatch"]!;
  expect((await run(request())).action).toBe("wait");
  const change = {
    type: "save",
    subscription: subKey(meta),
    policy: { ...DEFAULT_POLICY, personal: 80, budget: 1000 },
  };
  await harness.callRpc("action", change);
  expect((await run(request())).action).toBe("proceed");
  await expect(
    harness.callRpc("action", { ...change, policy: { ...change.policy, personal: 101 } }),
  ).rejects.toThrow();
});

it("accepts cancellation of a saved measurement and rejects new manual calibrations", async () => {
  const { bb, harness, l } = setup();
  l.configure(subKey(meta), DEFAULT_POLICY);
  const [{ id, end }] = l.windows();
  l.set("sample:" + id, { at: now, used: 82, end, since: 1 });
  await plugin(bb);
  const measure = (mode: string) => harness.callRpc("action", { type: "calibrate", id, mode });
  await expect(measure("start")).rejects.toThrow();
  await expect(measure("finish")).rejects.toThrow();
  expect(l.windows()[0].calibrating).toBe(true);
  await measure("cancel");
  const dashboard = (await harness.callRpc("dashboard")) as Dashboard;
  expect(dashboard.windows[0].calibrating).toBe(false);
});

it("restores a pause on restart without carrying over approval to a later dispatch", async () => {
  const { g, l, bb } = setup();
  g.dispatch(request(threadId, "codex", "q1"));
  await g.resume(threadId);
  expect(g.paused[0].state).toBe("pending");
  g.dispose();
  const restored = new Guard(bb, new Ledger(l.db), () => {});
  restored.refresh(l.windows());
  expect(restored.paused[0].state).toBe("queued");
  expect(restored.dispatch(request(threadId, "codex", "q1")).action).toBe("wait");
});
it("does not give a different plugin access to the ledger or pause controls", async () => {
  const { bb, harness } = setup();
  await plugin(bb);
  const caller = { experimental_caller: { kind: "plugin" as const, pluginId: "other" } };
  await expect(harness.callRpc("dashboard", null, caller)).rejects.toThrow(/another plugin/);
  await expect(harness.callRpc("action", { type: "disconnect" }, caller)).rejects.toThrow(/another plugin/);
});

it("keeps the dispatch hold without stopping a thread when turn identity is uncertain", async () => {
  const { g, events, stop } = setup();
  await g.onUsage(event);
  await g.onUsage({ ...event, turnId: "one", incomplete: true });
  expect(events).not.toHaveBeenCalled();
  const usage = { ...event, turnId: "one" };
  events
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([started("different")])
    .mockRejectedValueOnce(new Error("no history available"));
  await g.onUsage(usage);
  await g.onUsage(usage);
  await g.onUsage(usage);
  expect(events).toHaveBeenCalledTimes(3);
  expect(stop).not.toHaveBeenCalled();
  expect(g.paused).toEqual([]);
  expect(g.dispatch(request()).action).toBe("wait");
});

it("discards a pending active-turn check after completion or a policy change", async () => {
  const { g, events, stop } = setup();
  const usage = { ...event, turnId: "one" };
  events
    .mockImplementationOnce(async () => {
      g.finished(threadId, "one");
      return [started()];
    })
    .mockImplementationOnce(async () => {
      g.refresh([]);
      return [started()];
    });
  await g.onUsage(usage);
  await g.onUsage(usage);
  expect(events).toHaveBeenCalledTimes(2);
  expect(stop).not.toHaveBeenCalled();
  expect(g.paused).toEqual([]);
});

it("uses queue models for unresolved dispatch, explicitly holds unknown models with one-shot continuation", async () => {
  const { g, l } = setup();
  g.refresh(l.windows().map((w) => ({ ...w, group: "gpt" })));
  const ctx = request(threadId, "codex", "q1");
  ctx.requestedExecution.model = null;
  ctx.queuedMessages[0].model = "claude-sonnet";
  expect(g.dispatch(ctx).action).toBe("proceed");
  ctx.queuedMessages[0].model = "gpt-5";
  expect(g.dispatch(ctx).action).toBe("wait");
  expect(g.paused[0].reason).not.toContain("unknown model");
  ctx.requestedExecution.model = "claude-sonnet";
  expect(g.dispatch(ctx).action).toBe("proceed");
  expect(g.paused).toEqual([]);
  ctx.requestedExecution.model = " ";
  ctx.queuedMessages[0].model = "";
  expect(g.dispatch(ctx)).toMatchObject({
    action: "wait",
    reason: expect.stringContaining("unknown model"),
  });
  expect(g.paused[0].reason).toContain("unknown model");
  await g.resume(threadId);
  expect(g.dispatch(ctx).action).toBe("proceed");
  expect(g.dispatch(ctx).action).toBe("wait");
});

it("lets a single /compact through without using or clearing an existing override", async () => {
  const { g, l } = setup();
  const q = request(threadId, "codex", "q1");
  expect(g.dispatch(q).action).toBe("wait");
  await g.resume(threadId);
  const compact = request();
  compact.input.text = " /compact ";
  expect(g.dispatch(compact).action).toBe("proceed");
  expect(g.paused[0].state).toBe("pending");
  expect(g.dispatch(q).action).toBe("proceed");
  expect(g.dispatch(q).action).toBe("wait");
  g.refresh(l.windows().map((w) => ({ ...w, policy: { ...w.policy, allowCompact: false } })));
  expect(g.dispatch(compact).action).toBe("wait");
});
it("defers active interruption below its grace amount and never interrupts on automatic estimates", async () => {
  const { g, l, stop } = setup();
  const [w] = l.windows();
  const usage = { ...event, turnId: "one", at: Date.now() };
  for (const data of [
    { ...w, source: "automatic" as const },
    { ...w, policy: { ...w.policy, stopActive: false } },
    { ...w, policy: { ...w.policy, stopGrace: 2 } },
  ]) {
    g.refresh([data]);
    expect(g.dispatch(request()).action).toBe("wait");
    await g.onUsage(usage);
  }
  expect(stop).not.toHaveBeenCalled();
  g.refresh([{ ...w, used: 52, policy: { ...w.policy, stopGrace: 2 } }]);
  await g.onUsage(usage);
  expect(stop).toHaveBeenCalledOnce();
});

it.each([
  [["notify"], "proceed"],
  [["notify", "wait"], "wait"],
  [["wait", "notify"], "wait"],
  [["wait", "notify", "reject"], "reject"],
  [["reject", "notify", "wait"], "reject"],
] as const)("chooses the strictest conflicting quota policy %j", (modes, expected) => {
  const { g, l } = setup();
  const [w] = l.windows();
  g.refresh(
    modes.map((action) => ({
      ...w,
      id: action,
      label: action,
      policy: { ...w.policy, action },
    })),
  );
  const decision = g.dispatch(request());
  expect(decision.action).toBe(expected);
  if (decision.action === "reject") expect(decision.message).toContain(" · reject · ");
  if (decision.action === "wait") expect(decision.recheckAt).toBe(w.end);
  expect(g.paused).toHaveLength(expected === "wait" ? 1 : 0);
});

it("does not let a stricter rule for another host or model win", () => {
  const { g, l } = setup();
  const [w] = l.windows();
  const strict = { ...w, policy: { ...w.policy, action: "reject" as const } };
  g.refresh([{ ...strict, host: "other" }, { ...strict, group: "claude" }, { ...strict, end: now - 1 }, w]);
  expect(g.dispatch(request()).action).toBe("wait");
});

it("removes a queued approval when the policy changes and never stops on notify", async () => {
  const { g, l, stop, events } = setup();
  const [w] = l.windows();
  const queued = request(threadId, "codex", "q1");
  expect(g.dispatch(queued).action).toBe("wait");
  await g.resume(threadId);
  g.refresh([{ ...w, policy: { ...w.policy, action: "reject", unit: "weighted" } }]);
  expect(g.paused).toEqual([]);
  expect(g.dispatch(queued)).toMatchObject({
    action: "reject",
    message: expect.stringContaining("weighted budget"),
  });
  g.refresh([w]);
  expect(g.dispatch(queued).action).toBe("wait");
  g.refresh([{ ...w, policy: { ...w.policy, action: "notify" } }]);
  expect(g.paused).toEqual([]);
  expect(g.dispatch(queued).action).toBe("proceed");
  await g.onUsage({ ...event, turnId: "one", at: Date.now() });
  expect(events).not.toHaveBeenCalled();
  expect(stop).not.toHaveBeenCalled();
});

it("only bypasses the guard for the standalone compact command", () => {
  const { g, l } = setup();
  const [w] = l.windows();
  const q = request(threadId, "codex", "q1");
  q.input.text = " /COMPACT ";
  expect(g.dispatch(q).action).toBe("proceed");
  for (const text of ["/compactly", "/compact prompt", "/compact\nnew message", "/compact+"]) {
    q.input.text = text;
    expect(g.dispatch(q).action).toBe("wait");
  }
  q.input.text = "/compact";
  q.input.blocks = [{ type: "image", url: "data:image/png;base64,AA==" }];
  expect(g.dispatch(q).action).toBe("wait");
  q.input.blocks = [];
  q.queuedMessages.push({ ...q.queuedMessages[0], id: "q2" });
  expect(g.dispatch(q).action).toBe("wait");
  q.queuedMessages.pop();
  g.refresh([w, { ...w, id: "strict", policy: { ...w.policy, allowCompact: false } }]);
  expect(g.dispatch(q).action).toBe("wait");
});

it("applies active grace to confirmed minimums even with partial model coverage", async () => {
  const { g, l, stop } = setup();
  const [w] = l.windows();
  const partial = {
    ...w,
    policy: { ...w.policy, stopGrace: 2 },
    source: "unknown" as const,
    used: null,
    personalUsed: null,
    minimum: 50,
    personalMinimum: 51.9,
  };
  const usage = { ...event, turnId: "one", at: Date.now() };
  g.refresh([partial]);
  await g.onUsage(usage);
  expect(stop).not.toHaveBeenCalled();
  g.refresh([{ ...partial, personalMinimum: 52 }]);
  await g.onUsage(usage);
  expect(stop).toHaveBeenCalledOnce();
});

it("ignores an unrelated completion and a late stop reply after the matching completion", async () => {
  const { g, stop } = setup();
  const states: string[] = [];
  stop.mockImplementationOnce(async () => {
    g.finished(threadId, "older");
    states.push(g.paused[0].state);
    g.finished(threadId, "one");
    states.push(g.paused[0].state);
    return { ok: true, status: "active" };
  });
  await g.onUsage({ ...event, turnId: "one", at: Date.now() });
  expect(states).toEqual(["stopping", "stopped"]);
  expect(g.paused[0].state).toBe("stopped");
});

it("allows one explicit continuation after a running turn is interrupted in reject mode", async () => {
  const { g, l, stop } = setup();
  const [w] = l.windows();
  g.refresh([{ ...w, policy: { ...w.policy, action: "reject" } }]);
  await g.onUsage({ ...event, turnId: "one", at: Date.now() });
  expect(stop).toHaveBeenCalledOnce();
  expect(g.dispatch(request()).action).toBe("reject");
  await g.resume(threadId);
  expect(g.dispatch(request()).action).toBe("proceed");
  expect(g.dispatch(request()).action).toBe("reject");
  expect(g.paused).toEqual([]);
});

it("uses the persisted dispatch policy in BB and refuses invalid policy names", async () => {
  const { bb, harness } = setup();
  await plugin(bb);
  const run = harness.registrations.hooks["message.dispatch"]!;
  const save = async (action: string) => {
    await harness.callRpc("action", {
      type: "save",
      subscription: subKey(meta),
      policy: { ...DEFAULT_POLICY, budget: 1000, action },
    });
    return harness.callRpc("dashboard") as Promise<Dashboard>;
  };
  expect((await run(request())).action).toBe("wait");
  const reject = await save("reject");
  expect(reject.paused).toEqual([]);
  expect((await run(request())).action).toBe("reject");
  const advisory = await save("notify");
  expect(advisory.windows[0]).toMatchObject({ blocked: false, warning: true });
  expect((await run(request())).action).toBe("proceed");
  await expect(save("other")).rejects.toThrow();
  await save("wait");
  expect((await run(request())).action).toBe("wait");
});

it("resolves a missing host from cached subscriptions only when unambiguous", () => {
  const { g, l } = setup();
  const q = request();
  q.host = null;
  const lookup = vi.spyOn(l, "subscriptions");
  expect(g.dispatch(q).action).toBe("wait");
  expect(lookup).not.toHaveBeenCalled();
  l.limits({ ...meta, host: "h2", at: now, windows: [{ label: "Week", end: now + 100000, used: 82 }] });
  g.refresh(l.windows());
  lookup.mockClear();
  expect(g.dispatch(q).action).toBe("proceed");
  expect(lookup).not.toHaveBeenCalled();
});

it("keeps a confirmed shared automatic hold during a reporting gap until fresh shares arrive", () => {
  const { l, g } = setup();
  l.configure(subKey(meta), {
    ...DEFAULT_POLICY,
    personal: 10,
    pool: "codex",
    autoPause: "always",
    enabled: true,
  });
  const w = l.windows()[0];
  const held = { ...w, source: "automatic" as const, blocked: true, personalUsed: 12, used: 12 };
  g.refresh([held]);
  expect(g.dispatch(request()).action).toBe("wait");
  const gap = withInsights(l, w, false, held);
  g.refresh([gap]);
  expect(gap.personalUsed).toBeNull();
  expect(g.paused).toHaveLength(1);
  expect(g.dispatch(request()).action).toBe("wait");
  const changed = withInsights(l, { ...w, policy: { ...w.policy, autoPause: "never" } }, false, gap);
  g.refresh([changed]);
  expect(g.paused).toHaveLength(0);
  expect(g.dispatch(request()).action).toBe("proceed");
});
