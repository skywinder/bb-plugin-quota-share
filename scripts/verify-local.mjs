import { createFakePluginHost, makeMessageDispatchHookContext } from "@get-bb/plugin-sdk/testing";
import assert from "node:assert/strict";
import { test } from "node:test";
import plugin from "../dist/server.js";

// No provider requests, credentials, Hub connection or live message dispatch.
test("compiled local plugin separates family limits, provider sessions and stops", async (t) => {
  const providerId = "antigravity-plus";
  const model = "gemini-4-neon";
  const end = new Date(Date.now() + 3600_000).toISOString();
  const events = [],
    threads = [];
  const { bb, harness } = createFakePluginHost({
    pluginId: "quota-share-peers",
    sdk: {
      hosts: { list: async () => [] },
      system: {
        usageLimits: async () => ({
          [providerId]: {
            status: "ok",
            accountEmail: null,
            planLabel: null,
            windows: ["Gemini 5h", "Claude/GPT 5h", "Gemini 7d"].map((label) => ({
              label,
              kind: "custom",
              model: null,
              usedPercent: 35,
              resetsAt: end,
            })),
          },
        }),
      },
      threads: {
        list: async ({ archived }) => (archived ? [] : threads),
        events: {
          list: async ({ afterSeq = 0, types }) =>
            events.filter((e) => e.seq > afterSeq && types.includes(e.type)),
        },
      },
    },
  });
  t.after(() => harness.lifecycle.dispose());
  await plugin(bb);
  const run = (type, options = {}) => harness.callRpc("action", { type, ...options });
  const thread = {
    id: "test-thread",
    providerId,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    environmentId: null,
    status: "idle",
  };
  threads.push(thread);
  function turn(turnId, providerThreadId, n, last, fallbackModel) {
    const push = (type, data) =>
      events.push({
        type,
        data,
        seq: events.length + 1,
        createdAt: Date.now(),
        scope: { kind: "turn", turnId },
      });
    const raw = (totalTokens) => ({ totalTokens, inputTokens: totalTokens, outputTokens: 0 });
    push("client/turn/requested", { execution: { model }, request: { params: { model } } });
    push("turn/started", { providerThreadId });
    if (fallbackModel) push("provider/modelFallback", { fallbackModel });
    push("thread/tokenUsage/updated", {
      providerThreadId,
      tokenUsage: { total: raw(n), last: raw(last) },
    });
    push("turn/completed", {});
    thread.updatedAt = Date.now();
  }
  turn("1", "first", 500, 500);
  turn("2", "second", 300, 300);
  turn("3", "second", 400, 100, "claude-sonnet-4-6");
  const d = await run("refresh");
  assert.equal(d.hub, null);
  assert.deepEqual(d, JSON.parse(JSON.stringify(d)), "RPC payload must round-trip as JSON");
  assert.deepEqual(
    d.windows.map((w) => w.tokens),
    [800, 100, 800],
  );
  assert.equal(new Set(d.windows[0].sessions.map((s) => s.session)).size, 2);
  assert.equal(d.windows[1].models[0].model, "claude-sonnet-4-6");
  assert.equal(d.windows[0].source, "automatic");
  assert.equal(d.windows[0].estimate.method, "plan");
  assert.equal(d.windows[0].estimate.reliable, false);
  assert.ok(d.windows[0].personalUsed > 0 && d.windows[0].personalUsed < 1);
  const analytics = await harness.callRpc("history", {
    subscription: d.windows[0].subscription,
    period: "7d",
  });
  assert.deepEqual(analytics, JSON.parse(JSON.stringify(analytics)));
  assert.equal(analytics.tokens, 900);
  assert.equal(analytics.days.length, 7);
  assert.equal(analytics.sessions.length, 3);
  const details = await harness.callRpc("thread", { threadId: thread.id });
  assert.equal(details.periods.length, 3);
  assert.equal(details.turnCount, 3);
  assert.equal(
    details.turns.reduce((n, x) => n + x.tokens, 0),
    900,
  );
  assert.equal(details.unlinkedTokens, 0);
  assert.ok(Math.abs(details.periods[0].portion - d.windows[0].used) < 1e-10);
  const [w] = d.windows;
  const saved = await run("save", {
    subscription: w.subscription,
    policy: {
      ...w.policy,
      budget: 10000,
      budgets: { [w.budgetKey]: 1600 },
      weights: { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 1 },
    },
  });
  assert.deepEqual(
    saved.windows.map((w) => w.blocked),
    [true, false, false],
  );
  assert.deepEqual(saved, JSON.parse(JSON.stringify(saved)));
  const dispatch = async (model) =>
    harness.registrations.hooks["message.dispatch"](
      makeMessageDispatchHookContext({
        host: { id: "local" },
        thread: { id: "demo-" + model, providerId },
        requestedExecution: { providerId, model },
        initiator: "user",
      }),
    );
  assert.equal((await dispatch(model)).action, "wait");
  assert.equal((await dispatch("claude-sonnet-4-6")).action, "proceed");
  assert.equal((await dispatch("gpt-6.3-astra")).action, "proceed");
  assert.deepEqual(
    (await run("refresh")).windows.map((w) => w.tokens),
    [800, 100, 800],
  );
  assert.equal((await harness.callRpc("thread", { threadId: thread.id })).tokens, 900);
  const weighted = {
    ...w.policy,
    unit: "weighted",
    budget: 1,
    modelWeights: { [model]: { input: 1000, output: 100, cacheRead: 0.25, cacheWrite: 0 } },
  };
  const warn = await run("save", {
    subscription: w.subscription,
    policy: { ...weighted, action: "notify" },
  });
  assert.equal(warn.windows[0].weighted, 0.8);
  assert.equal(warn.windows[0].used, 80);
  assert.equal(warn.windows[0].warning, true);
  assert.equal(warn.windows[0].blocked, false);
  assert.equal((await dispatch(model)).action, "proceed");
  await run("save", { subscription: w.subscription, policy: { ...weighted, action: "reject" } });
  assert.equal((await dispatch(model)).action, "reject");
  const earlier = await harness.callRpc("preview", { subscription: w.subscription, windowId: w.id });
  assert.equal(earlier.tokens, 0);
  assert.equal((await run("refresh")).windows[0].tokens, 800);
});
