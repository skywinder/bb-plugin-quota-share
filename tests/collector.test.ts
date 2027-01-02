import Database from "better-sqlite3";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { matchesModel, startCollector, tokenCounts, tokenDelta } from "../collector.js";
import type { CollectorSink, Limits, UsageEvent } from "../types.js";

const time = Date.UTC(2026, 5, 8, 8);
const raw = (totalTokens: number, outputTokens = 0, cachedInputTokens = 0) => ({
  totalTokens,
  inputTokens: totalTokens - outputTokens,
  outputTokens,
  cachedInputTokens,
  reasoningOutputTokens: 0,
});

const cleanup: Array<() => void> = [];
afterEach(() => {
  while (cleanup.length) cleanup.pop()!();
  vi.useRealTimers();
});

function fixture() {
  vi.useFakeTimers();
  vi.setSystemTime(time);
  const db = new Database(":memory:");
  cleanup.push(() => db.close());
  const listeners = new Map<string, (args: object) => Promise<void>>();
  const thread = {
    id: "t-1",
    title: "Local title",
    providerId: "codex",
    status: "active",
    environmentId: "env-1",
    createdAt: time - 1000,
    updatedAt: time,
  };
  const source: Array<{ seq: number; createdAt: number; type: string; data: object; scope: object }> = [];
  function push(type: string, data: object, turnId: string | null = "one", createdAt = Date.now()) {
    const scope = turnId === null ? { kind: "thread" } : { kind: "turn", turnId };
    source.push({ seq: source.length + 1, createdAt, type, data, scope });
    thread.updatedAt = createdAt;
  }
  function request(model: string, id = "one") {
    push(
      "client/turn/requested",
      { execution: { model }, request: { params: {} }, input: [{ text: "secret body" }] },
      id,
    );
    push("turn/started", { providerThreadId: "x" }, id);
  }
  function usage(total: number, last: number, id = "one", providerThreadId = "x") {
    push(
      "thread/tokenUsage/updated",
      { providerThreadId, tokenUsage: { total: raw(total), last: raw(last) } },
      id,
    );
  }
  const list = vi.fn(async ({ afterSeq = 0, beforeSeq = Infinity, order, limit, types }) => {
    const selected = source.filter(
      (row) => row.seq > afterSeq && row.seq < beforeSeq && types.includes(row.type),
    );
    return (order === "asc" ? selected : selected.reverse()).slice(0, limit);
  });
  const usageLimits = vi.fn(async () => ({
    codex: {
      status: "ok",
      accountKey: "account-a",
      accountEmail: "no-mail@example.test",
      windows: [{ label: "Weekly", usedPercent: 47, resetsAt: new Date(time + 50_000).toISOString() }],
    },
    "claude-code": { status: "expired" },
    "acp-antigravity": {
      status: "ok",
      accountKey: null,
      accountEmail: null,
      windows: [{ label: "5h", model: "Claude / GPT", usedPercent: 44, resetsAt: null }],
    },
  }));
  const bb = {
    storage: { database: () => db },
    sdk: {
      hosts: { list: async () => [{ id: "mac", status: "connected" }] },
      environments: { get: async () => ({ hostId: "mac" }) },
      threads: {
        list: async ({ archived }: { archived: boolean }) => (archived ? [] : [thread]),
        events: { list },
      },
      system: { usageLimits },
    },
    events: {
      on: (name: string, handler: (args: object) => Promise<void>) => listeners.set(name, handler),
    },
    log: { debug: vi.fn() },
  } as unknown as BbPluginApi;
  const events: UsageEvent[] = [],
    limits: Limits[] = [];
  const finished = vi.fn();
  const sink: CollectorSink = { usage: (e) => events.push(e), limits: (e) => limits.push(e), finished };
  const start = (includesDesktop?: Parameters<typeof startCollector>[2]) => {
    const collector = startCollector(bb, sink, includesDesktop);
    cleanup.push(collector.dispose);
    return collector;
  };
  const fire = () => listeners.get("experimental_thread.events")!({ thread, sequence: source.length });
  return {
    db,
    thread,
    list,
    usageLimits,
    start,
    events,
    limits,
    request,
    usage,
    push,
    fire,
    finished,
    sink,
  };
}

describe("provider usage accounting", () => {
  it("keeps cache and reasoning out of the double-counted total", () => {
    expect(tokenCounts({ ...raw(120, 20, 80), reasoningOutputTokens: 17 })).toEqual({
      tokens: 120,
      input: 20,
      cacheRead: 80,
      cacheWrite: 0,
      output: 20,
      reasoning: 17,
    });
    expect(
      tokenCounts({
        ...raw(120, 20, 80),
        inputTokens: 20,
        cacheReadInputTokens: 65,
        cacheWriteInputTokens: 15,
      }),
    ).toMatchObject({
      tokens: 120,
      input: 20,
      cacheRead: 65,
      cacheWrite: 15,
      output: 20,
    });
    expect(tokenCounts({ ...raw(120, 20, 80), inputTokens: 20, cacheWriteInputTokens: 80 })).toMatchObject({
      tokens: 120,
      input: 20,
      cacheRead: 0,
      cacheWrite: 80,
    });
  });

  it("handles repeated totals, context loss, partial retention and resets", () => {
    const base = tokenCounts(raw(5000)),
      last = tokenCounts(raw(11));
    expect(tokenDelta(undefined, base, last)).toEqual(last);
    expect(tokenDelta(base, base, last)).toBeNull();
    expect(tokenDelta(base, tokenCounts(raw(800)), last)).toEqual(last);
    expect(tokenDelta(base, tokenCounts(raw(5050)), last)?.tokens).toBe(50);
  });

  it("recognizes a same-session reset above the previous total and ignores its replay", async () => {
    const f = fixture(),
      c = f.start();
    f.request("gpt-a");
    f.usage(500, 500);
    f.usage(700, 700);
    f.usage(700, 700);
    f.usage(730, 30);
    await c.refresh();
    expect(f.events.map((e) => e.tokens)).toEqual([500, 700, 30]);
  });

  it("never fabricates a turn ID for thread-scoped usage", async () => {
    const f = fixture(),
      c = f.start();
    f.request("gpt-a");
    f.push(
      "thread/tokenUsage/updated",
      {
        providerThreadId: "x",
        tokenUsage: { total: raw(500), last: raw(500) },
      },
      null,
    );
    await c.refresh();
    expect(f.events[0].turnId).toBeUndefined();
    expect(f.events[0].tokens).toBe(500);
  });

  it("marks the unknown prefix of a retained first snapshot without charging historical totals", async () => {
    const f = fixture(),
      c = f.start();
    f.request("gpt-a");
    f.usage(500, 30);
    f.usage(700, 20);
    await c.refresh();
    expect(f.events).toHaveLength(2);
    expect(f.events[0]).toMatchObject({ tokens: 30, incomplete: true, ambiguous: false });
    expect(f.events[1]).toMatchObject({ tokens: 200, model: "gpt-a", ambiguous: false });
    expect(f.events[1].incomplete).toBeFalsy();
  });

  it("splits a retained delta across a model change and persists the boundary", async () => {
    const f = fixture(),
      c = f.start();
    f.request("gpt-a");
    f.usage(500, 500);
    f.push("provider/modelFallback", { fallbackModel: "claude-sonnet" });
    f.usage(500, 500);
    await c.refresh();
    c.dispose();
    const next = f.start();
    f.push("thread/tokenUsage/updated", {
      providerThreadId: "x",
      tokenUsage: { total: raw(700, 35, 60), last: raw(20, 5, 10) },
    });
    await next.refresh();
    await next.refresh();
    expect(f.events.map((e) => [e.model, e.tokens])).toEqual([
      ["gpt-a", 500],
      ["unknown", 180],
      ["claude-sonnet", 20],
    ]);
    expect(f.events[1]).toMatchObject({
      ambiguous: true,
      account: null,
      incomplete: true,
      input: 100,
      output: 30,
      cacheRead: 50,
    });
    expect(f.events[2]).toMatchObject({
      ambiguous: false,
      incomplete: true,
      input: 5,
      output: 5,
      cacheRead: 10,
    });
    expect(new Set(f.events.map((e) => e.id)).size).toBe(3);
  });

  it("scopes model-family windows", () => {
    expect(matchesModel("claude-opus-4-6", "Claude / GPT")).toBe(true);
    expect(matchesModel("gpt-5.3", "Claude / GPT")).toBe(true);
    expect(matchesModel("gemini-3-pro", "Claude / GPT")).toBe(false);
    expect(matchesModel("gemini-3-pro", "Gemini models")).toBe(true);
    expect(matchesModel("claude-opus-4-6", "sonnet")).toBe(false);
    expect(matchesModel("claude-sonnet-4-6", "sonnet")).toBe(true);
    expect(matchesModel("claude-opus-4-6", "Claude Opus 4.6")).toBe(true);
    expect(matchesModel("gpt-5", "gpt-5-mini")).toBe(false);
  });

  it("resolves a live event at startup against the initial account inventory", async () => {
    const f = fixture();
    const sample = await f.usageLimits();
    Object.assign(sample.codex.windows[0], { label: "Sonnet", model: "Sonnet", kind: "weekly" });
    f.usageLimits.mockResolvedValue(sample);
    f.start();
    f.request("gpt-a");
    f.usage(500, 10);
    vi.setSystemTime(time + 20); // A live event can precede the first response.
    await f.fire();
    expect(f.limits[0].windows[0]).toMatchObject({ label: "Sonnet · 7d", model: "Sonnet" });
    expect(f.events[0].account).toBeTruthy();
    expect(f.events[0].account).toBe(f.limits[0].account);
  });

  it("keeps the last successful sample on error and resumes polling without a restart", async () => {
    const f = fixture();
    f.start();
    await vi.advanceTimersByTimeAsync(10);
    expect(f.limits).toHaveLength(2);
    f.usageLimits.mockRejectedValueOnce(Error("offline"));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(f.limits).toHaveLength(2);
    f.request("gpt-a");
    f.usage(500, 10);
    await f.fire();
    expect(f.events[0].account).toBe(f.limits[0].account);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(f.limits).toHaveLength(4);
    expect(f.limits[2].at).toBeGreaterThan(f.limits[0].at);
  });

  it("uses native BB event fields, respects provider thread resets and recovers after reload", async () => {
    const f = fixture();
    const c = f.start();
    f.request("gpt-a");
    f.usage(4000, 100);
    f.push("provider/modelFallback", { fallbackModel: "gpt-b" });
    f.usage(4040, 40);
    f.push("turn/completed", {});
    await c.refresh();
    expect(f.finished).toHaveBeenCalledWith("t-1", "one");
    expect(f.events.map((e) => [e.model, e.tokens])).toEqual([
      ["gpt-a", 100],
      ["gpt-b", 40],
    ]);
    expect(f.events[0]).toMatchObject({
      threadId: "t-1",
      turnId: "one",
      title: "Local title",
      host: "mac",
      ambiguous: false,
    });
    expect(f.limits[0]).toMatchObject({
      provider: "codex",
      host: "mac",
      windows: [{ label: "Weekly", used: 47, end: time + 50000 }],
    });
    expect(f.limits[1]).toMatchObject({
      provider: "acp-antigravity",
      account: null,
      windows: [{ model: "Claude / GPT", end: null }],
    });
    expect(f.limits).toHaveLength(2);
    expect(f.events[0].account).toBe(f.limits[0].account);
    expect(f.events[0].account).toMatch(/^[0-9a-f]{20}$/);
    expect(f.db.serialize().toString()).not.toMatch(/secret body|no-mail|account-a/);
    c.dispose();
    f.request("gpt-c", "two");
    f.usage(4057, 17, "two");
    const c2 = f.start();
    await c2.refresh();
    f.usage(12_000, 18, "two", "new-session");
    await Promise.all([f.fire(), f.fire(), c2.refresh()]);
    expect(f.events.map((e) => [e.model, e.tokens])).toEqual([
      ["gpt-a", 100],
      ["gpt-b", 40],
      ["gpt-c", 17],
      ["gpt-c", 18],
    ]);
    expect(new Set(f.events.map((e) => e.id)).size).toBe(4);
    expect(f.events[0].session).toEqual(f.events[2].session);
    expect(f.events[3].session).not.toEqual(f.events[2].session);
    expect(f.finished).toHaveBeenCalledTimes(1);
  });

  it("does not assign usage across an observed account transition", async () => {
    const f = fixture(),
      c = f.start();
    f.request("gpt-a");
    f.usage(50, 50);
    await c.refresh();
    const prev = f.events[0].account;
    vi.setSystemTime(time + 1000);
    const sample = await f.usageLimits();
    sample.codex.accountKey = "account-b";
    f.usageLimits.mockResolvedValue(sample);
    await c.refresh();
    f.usage(75, 25);
    f.push("turn/completed", {});
    f.request("gpt-b", "two");
    f.usage(90, 15, "two");
    await f.fire();
    expect(f.events[1]).toMatchObject({ account: null, ambiguous: true, tokens: 25 });
    expect(f.events[2]).toMatchObject({ ambiguous: false, model: "gpt-b", tokens: 15 });
    expect(f.events[2].account).not.toBe(prev);
    expect(f.events[0].account).toBe(prev);
  });

  it("preserves anonymous local token accounting but never charges a signed-out account", async () => {
    const f = fixture(),
      c = f.start();
    f.thread.providerId = "claude-code";
    f.request("claude-opus");
    f.usage(10, 10);
    await c.refresh();
    expect(f.events[0]).toMatchObject({ account: null, ambiguous: false, tokens: 10 });
    f.thread.providerId = "codex";
    const sample = await f.usageLimits();
    sample.codex.status = "unauthenticated";
    f.usageLimits.mockResolvedValue(sample);
    f.request("gpt-b", "two");
    f.usage(15, 5, "two");
    await c.refresh();
    expect(f.events[1]).toMatchObject({ account: null, ambiguous: true, tokens: 5 });
  });

  it("persists anonymous sign-out through restart and rebinds new turns on login", async () => {
    const f = fixture(),
      c = f.start();
    f.thread.providerId = "acp-antigravity";
    f.request("gpt-a");
    f.usage(10, 10);
    await c.refresh();
    expect(f.events[0]).toMatchObject({ account: null, ambiguous: false });
    vi.setSystemTime(time + 100);
    const sample = await f.usageLimits();
    sample["acp-antigravity"].status = "unauthenticated";
    f.usageLimits.mockResolvedValueOnce(sample);
    f.usage(25, 15);
    await c.refresh();
    expect(f.limits.at(-1)).toMatchObject({
      provider: "acp-antigravity",
      account: null,
      host: "mac",
      inactive: true,
      windows: [],
    });
    expect(f.events[1].ambiguous).toBe(true);
    c.dispose();
    const next = f.start();
    f.usageLimits.mockRejectedValueOnce(Error("offline"));
    f.usage(40, 15);
    await next.refresh();
    expect(f.events[2].ambiguous).toBe(true);
    vi.setSystemTime(time + 200);
    await next.refresh();
    f.usage(45, 5);
    f.push("turn/completed", {});
    f.push("turn/started", { providerThreadId: "x" }, "two");
    f.usage(55, 10, "two");
    await f.fire();
    expect(f.events[3].ambiguous).toBe(true);
    expect(f.events[4]).toMatchObject({ ambiguous: false, model: "unknown", tokens: 10 });
  });

  it("upgrades an existing binding and cursor without restarting the baseline", async () => {
    const f = fixture();
    f.thread.providerId = "acp-antigravity";
    f.db.exec(`CREATE TABLE qs_bindings(provider TEXT NOT NULL, host TEXT NOT NULL,
      account TEXT, since INTEGER NOT NULL, PRIMARY KEY(provider, host));
      CREATE TABLE qs_scan(thread TEXT PRIMARY KEY, state TEXT NOT NULL);`);
    f.db.prepare("INSERT INTO qs_bindings VALUES (?,?,?,?)").run("acp-antigravity", "mac", null, time - 1000);
    f.request("gemini");
    f.usage(500, 500);
    f.db.prepare("INSERT INTO qs_scan VALUES(?,?)").run(
      f.thread.id,
      JSON.stringify({
        seq: 3,
        host: "mac",
        account: null,
        model: "gemini",
        providerThreadId: "x",
        cumulative: tokenCounts(raw(500)),
      }),
    );
    const c = f.start();
    f.request("gemini", "two");
    f.usage(700, 20, "two");
    await c.refresh();
    expect(f.events).toHaveLength(1);
    expect(f.events[0]).toMatchObject({ model: "gemini", tokens: 200, ambiguous: false });
    // A rollback to 0.1.0 must still support its four-value positional insert.
    f.db.prepare("INSERT INTO qs_bindings VALUES (?,?,?,?)").run("prior", "mac", null, time);
  });

  it("binds a spawned turn to the current account without reusing the previous request", async () => {
    const f = fixture(),
      c = f.start();
    f.request("gpt-a");
    f.usage(10, 10);
    f.push("turn/completed", {});
    await c.refresh();
    vi.setSystemTime(time + 200);
    const sample = await f.usageLimits();
    sample.codex.accountKey = "account-b";
    f.usageLimits.mockResolvedValue(sample);
    await c.refresh();
    f.push("client/turn/start", { request: { params: { model: "gpt-b" } } }, "two");
    f.push("turn/started", { providerThreadId: "x" }, "two");
    f.usage(15, 5, "two");
    await f.fire();
    expect(f.events[1]).toMatchObject({ model: "gpt-b", tokens: 5, ambiguous: false });
    expect(f.events[1].account).toBe(f.limits[2].account);
    expect(f.events[1].account).not.toBe(f.events[0].account);
  });

  it("ignores pre-install spend and paginates retained events", async () => {
    const f = fixture(),
      c = f.start();
    vi.setSystemTime(time - 500);
    f.request("gpt-a");
    f.usage(800, 800);
    vi.setSystemTime(time + 500);
    f.request("gpt-b", "two");
    for (let n = 1; n <= 235; n++) f.usage(800 + n, 1, "two");
    await c.refresh();
    expect(f.events).toHaveLength(235);
    expect(f.events.every((e) => e.tokens === 1 && e.model === "gpt-b" && !e.ambiguous)).toBe(true);
    await c.refresh();
    expect(f.events).toHaveLength(235);
    c.dispose();
    f.usage(2000, 1, "two");
    await f.fire();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(f.events).toHaveLength(235);
  });

  it("retries interrupted delivery from the last committed cursor", async () => {
    const f = fixture(),
      c = f.start();
    const record = f.sink.usage;
    f.sink.usage = () => {
      throw Error("temporary local failure");
    };
    f.request("gpt-a");
    f.usage(43, 42);
    await c.refresh();
    expect(f.events).toHaveLength(0);
    f.sink.usage = record;
    await c.refresh();
    expect(f.events.map((e) => e.tokens)).toEqual([42]);
  });
});

describe("queued BB requests", () => {
  function setup() {
    const f = fixture();
    const send = (requestId: string, model: string) =>
      f.push(
        "client/turn/requested",
        {
          requestId,
          execution: { model },
          target: { kind: "steer", expectedTurnId: "one" },
          input: [{ text: "secret body" }],
        },
        null,
      );
    const begin = (turn: string) => f.push("turn/started", { providerThreadId: "x" }, turn);
    const accept = (clientRequestId: string, turn: string, providerThreadId = "x") =>
      f.push("turn/input/accepted", { clientRequestId, providerThreadId }, turn);
    return { ...f, send, begin, accept };
  }

  it("binds a queued steer to its actual accepted turn across restarts, preserving previous final usage", async () => {
    const f = setup(),
      c = f.start();
    f.send("first", "a");
    f.begin("one");
    f.accept("first", "one");
    f.usage(100, 100);
    f.send("secret-request", "b");
    f.usage(125, 25);
    f.push("turn/completed", {});
    await c.refresh();
    expect(f.db.serialize().toString()).not.toMatch(/secret body|secret-request/);
    c.dispose();
    const next = f.start();
    f.begin("two");
    await next.refresh();
    f.accept("secret-request", "two");
    f.usage(145, 20, "two");
    await next.refresh();
    await next.refresh();
    expect(f.events.map((e) => [e.turnId, e.model, e.tokens, e.ambiguous])).toEqual([
      ["one", "a", 100, false],
      ["one", "a", 25, false],
      ["two", "b", 20, false],
    ]);
  });

  it("ignores a rejected request, stale fallback and later steer while keeping the real fallback", async () => {
    const f = setup(),
      c = f.start();
    f.send("first", "a");
    f.begin("one");
    f.accept("first", "one");
    f.send("next", "b");
    f.send("rejected", "bad");
    f.push("client/turn/rejected", { requestId: "rejected" }, null);
    f.usage(100, 100);
    f.push("turn/completed", {});
    f.begin("two");
    f.push("provider/modelFallback", { fallbackModel: "fallback" }, "two");
    f.accept("next", "two");
    f.push("provider/modelFallback", { fallbackModel: "stale" }, "one");
    f.send("steer", "different");
    f.accept("steer", "two");
    f.usage(150, 50, "two");
    await c.refresh();
    expect(f.events.map((e) => e.model)).toEqual(["a", "fallback"]);
    expect(f.finished).toHaveBeenCalledTimes(1);
  });

  it("will not transfer a pending request across a subscription change", async () => {
    const f = setup(),
      c = f.start();
    f.send("a", "model");
    await c.refresh();
    vi.setSystemTime(time + 1000);
    const current = await f.usageLimits();
    current.codex.accountKey = "account-b";
    f.usageLimits.mockResolvedValue(current);
    f.begin("one");
    f.accept("a", "one");
    f.usage(100, 100);
    await c.refresh();
    expect(f.events[0]).toMatchObject({ account: null, ambiguous: true });
  });

  it("rejects a mismatched session and preserves accumulated deltas across a confirmed same-model turn", async () => {
    const f = setup(),
      c = f.start();
    f.send("a", "model");
    f.begin("one");
    f.accept("a", "one");
    f.usage(100, 100);
    f.send("b", "model");
    f.push("turn/completed", {});
    f.begin("two");
    f.accept("b", "two");
    f.usage(150, 10, "two");
    f.send("c", "wrong");
    f.push("turn/completed", {}, "two");
    f.begin("three");
    f.accept("c", "three", "mismatch");
    f.usage(180, 30, "three");
    await c.refresh();
    expect(f.events.map((e) => [e.model, e.tokens, e.ambiguous])).toEqual([
      ["model", 100, false],
      ["model", 50, false],
      ["unknown", 30, true],
    ]);
  });

  it("isolates a possible Desktop prefix when BB resumes the same Codex session and model", async () => {
    const f = setup();
    const includesDesktop = vi.fn(() => true);
    const c = f.start(includesDesktop);
    f.send("a", "model");
    f.begin("one");
    f.accept("a", "one");
    f.usage(100, 100);
    f.push("turn/completed", {});
    f.send("b", "model");
    f.begin("two");
    f.accept("b", "two");
    f.usage(100, 100, "two"); // A replay must not consume the boundary.
    await c.refresh();
    c.dispose();
    const next = f.start(includesDesktop);
    f.usage(150, 20, "two"); // Desktop 30, then a confirmed BB step of 20.
    f.usage(150, 20, "two");
    f.usage(190, 10, "two"); // Ordinary dropped samples within the same BB turn.
    await next.refresh();
    await next.refresh();
    expect(includesDesktop).toHaveBeenCalledWith({
      provider: "codex",
      host: "mac",
      account: f.limits[0].account,
    });
    expect(f.events).toMatchObject([
      { model: "model", tokens: 100, ambiguous: false },
      { model: "unknown", tokens: 30, ambiguous: true, account: null, incomplete: true },
      { model: "model", tokens: 20, ambiguous: false, incomplete: true },
      { model: "model", tokens: 40, ambiguous: false },
    ]);
    expect(f.events[1].gapAccount).toBe(f.limits[0].account);
    expect(f.events[3].incomplete).toBeFalsy();
  });

  it("keeps the confirmed last BB step even when a resumed prefix has no safe category split", async () => {
    const f = fixture();
    const c = f.start(() => true);
    f.request("model");
    f.usage(100, 100);
    f.push("turn/completed", {});
    f.request("model", "two");
    f.push(
      "thread/tokenUsage/updated",
      { providerThreadId: "x", tokenUsage: { total: raw(150, 5), last: raw(20, 10) } },
      "two",
    );
    await c.refresh();
    expect(f.events.slice(1)).toMatchObject([
      { ambiguous: true, tokens: 30, model: "unknown", input: 0, output: 0 },
      { ambiguous: false, tokens: 20, model: "model", input: 10, output: 10, incomplete: true },
    ]);
  });

  it("initializes recovery once before the first scan and retries a failed preparation", async () => {
    const f = setup();
    const prepare = vi.fn().mockRejectedValueOnce(Error("failed")).mockResolvedValue(undefined);
    f.sink.prepare = prepare;
    const c = f.start();
    f.request("a");
    f.usage(100, 100);
    await expect(c.refresh()).rejects.toThrow("failed");
    expect(f.events).toHaveLength(0);
    await Promise.all([c.refresh(), f.fire()]);
    await c.refresh();
    expect(prepare).toHaveBeenCalledTimes(2);
    expect(f.events).toHaveLength(1);
  });
});

describe("Codex delegation and provisioning", () => {
  it("keeps simultaneous child counters independent of the parent across reloads", async () => {
    const f = fixture();
    const initial = f.start();
    f.request("gpt-6.3-astra");
    f.usage(27500000, 27500000);
    f.push("turn/started", { providerThreadId: "x", parentToolCallId: "delegation" }, "child");
    f.usage(40000, 40000, "child");
    f.push("turn/started", { providerThreadId: "x", parentToolCallId: "delegation-2" }, "child2");
    f.usage(27538000, 38000);
    await initial.refresh();
    initial.dispose();
    const next = f.start();
    f.usage(8000, 8000, "child2");
    f.usage(83000, 43000, "child");
    f.push("turn/completed", {}, "child");
    f.usage(27577000, 39000);
    f.push("turn/completed", {}, "child2");
    await next.refresh();
    expect(f.events.map((e) => e.tokens)).toEqual([27500000, 40000, 38000, 8000, 43000, 39000]);
    expect(f.events.every((e) => !e.incomplete && !e.ambiguous)).toBe(true);
    expect(f.events.map((e) => e.model)).toEqual([
      "gpt-6.3-astra",
      "unknown",
      "gpt-6.3-astra",
      "unknown",
      "unknown",
      "gpt-6.3-astra",
    ]);
    expect(f.events[1].session).toMatch(/^child-/);
    expect(f.events.at(-1)?.session).toBe(f.events[0].session);
    expect(
      JSON.parse(f.db.prepare("select state from qs_scan").pluck().get() as string).children,
    ).toHaveLength(0);
  });

  it.each([false, true])(
    "binds a request before worktree creation only to a stable host account (changed: %s)",
    async (changed) => {
      const f = fixture();
      const c = f.start();
      Object.assign(f.thread, { environmentId: null });
      f.push("client/turn/requested", { requestId: "r", execution: { model: "gpt-6.3-astra" } }, null);
      await c.refresh();
      vi.setSystemTime(time + 1000);
      if (changed) {
        const result = await f.usageLimits();
        result.codex.accountKey = "account-b";
        f.usageLimits.mockResolvedValue(result);
      }
      Object.assign(f.thread, { environmentId: "env-1" });
      f.push("turn/started", { providerThreadId: "x" });
      f.push("turn/input/accepted", { providerThreadId: "x", clientRequestId: "r" });
      f.usage(100, 100);
      await c.refresh();
      expect(f.events[0]).toMatchObject({
        ambiguous: changed,
        account: changed ? null : f.limits[0].account,
        model: "gpt-6.3-astra",
      });
    },
  );

  it("isolates late and replayed delegated steps after completion and restart", async () => {
    const f = fixture();
    const c = f.start();
    f.request("gpt-6.3-astra");
    f.usage(1000, 1000);
    f.push("turn/started", { providerThreadId: "x", parentToolCallId: "d" }, "child");
    f.usage(100, 100, "child");
    f.push("turn/completed", {}, "child");
    await c.refresh();
    c.dispose();
    const next = f.start();
    f.usage(120, 20, "child");
    f.usage(100, 100, "child");
    f.usage(120, 20, "child");
    f.usage(1020, 20);
    await next.refresh();
    expect(f.events.map((e) => e.tokens)).toEqual([1000, 100, 20, 20]);
    expect(f.events[2].session).toBe(f.events[1].session);
    expect(f.events.at(-1)?.session).toBe(f.events[0].session);
  });

  it("bounds retired counters and never resets an idle parent from an evicted child", async () => {
    const f = fixture(),
      c = f.start();
    f.request("gpt-a");
    f.usage(1000, 1000);
    for (let i = 0; i < 33; i++) {
      f.push("turn/started", { providerThreadId: "x", parentToolCallId: "d" }, "child" + i);
      f.usage(1, 1, "child" + i);
      f.push("turn/completed", {}, "child" + i);
    }
    f.push("turn/completed", {});
    f.usage(10, 9, "child0");
    f.request("gpt-a", "two");
    f.usage(1020, 20, "two");
    await c.refresh();
    expect(f.events).toHaveLength(35);
    expect(f.events.at(-1)?.tokens).toBe(20);
    const state = JSON.parse(f.db.prepare("SELECT state FROM qs_scan").pluck().get() as string);
    expect(state.recentChildren).toHaveLength(32);
  });

  it("keeps the true first observation for unassigned requests across restart", async () => {
    const f = fixture();
    const c = f.start();
    Object.assign(f.thread, { environmentId: null });
    f.push("client/turn/requested", { requestId: "r", execution: { model: "gpt-a" } }, null);
    vi.setSystemTime(time + 20);
    await c.refresh();
    c.dispose();
    Object.assign(f.thread, { environmentId: "env-1" });
    const next = f.start();
    f.push("turn/started", { providerThreadId: "x" });
    f.push("turn/input/accepted", { providerThreadId: "x", clientRequestId: "r" });
    f.usage(100, 100);
    await next.refresh();
    expect(f.events[0]).toMatchObject({ model: "gpt-a", account: null, ambiguous: true });
  });

  it("does not infer the account at provisioning from the first successful poll after an outage", async () => {
    const f = fixture();
    const c = f.start();
    Object.assign(f.thread, { environmentId: null });
    f.usageLimits.mockRejectedValueOnce(Error("offline"));
    f.push("client/turn/requested", { requestId: "r", execution: { model: "gpt-a" } }, null);
    await c.refresh();
    vi.setSystemTime(time + 1000);
    Object.assign(f.thread, { environmentId: "env-1" });
    f.push("turn/started", { providerThreadId: "x" });
    f.push("turn/input/accepted", { providerThreadId: "x", clientRequestId: "r" });
    f.usage(100, 100);
    await c.refresh();
    expect(f.events[0]).toMatchObject({ model: "gpt-a", account: null, ambiguous: true });
  });
});

it("binds only an explicit Codex spawn to its child across restarts and late replays", async () => {
  const f = fixture();
  const first = f.start();
  f.request("parent-model");
  const launch = (id: string, model?: string, providerThreadId = "x") =>
    f.push("item/started", { providerThreadId, item: {
      type: "toolCall", id, tool: "spawn_agent", arguments: { model, prompt: "never save this" },
    } });
  launch("a", "gpt-6.2-sol");
  launch("b");
  launch("c", "gpt-6.2-sol", "other");
  launch("d", "default");
  launch("e", "first");
  launch("e", "second");
  for (const id of ["a", "b", "c", "d", "e"])
    f.push("turn/started", { providerThreadId: "x", parentToolCallId: id }, id);
  await first.refresh();
  first.dispose();
  const second = f.start();
  for (const id of ["b", "a", "c", "d", "e"]) f.usage(10, 10, id);
  f.push("provider/modelFallback", { providerThreadId: "x", fallbackModel: "gpt-6.3-astra" }, "a");
  f.usage(20, 10, "a");
  f.push("turn/completed", {}, "a");
  f.usage(20, 10, "a");
  f.usage(30, 10, "a");
  f.usage(30, 30);
  await second.refresh();
  expect(f.events.map((r) => r.model)).toEqual([
    "unknown", "gpt-6.2-sol", "unknown", "unknown", "unknown", "gpt-6.3-astra", "gpt-6.3-astra", "parent-model",
  ]);
  expect(f.db.prepare("SELECT state FROM qs_scan").pluck().get()).not.toContain("never save this");
});

it("requires the child's actual session and turn on a context response, never the delegation label", async () => {
  const f = fixture();
  const run = f.start();
  f.request("parent");
  f.push("item/started", { providerThreadId: "x", item: {
    type: "delegation", childRef: "session", id: "a", label: "gpt-6.3-astra",
  } });
  f.push("turn/started", { providerThreadId: "x", parentToolCallId: "a" }, "child");
  f.usage(10, 10, "child");
  const snapshot = (providerSessionId: string, providerTurnId: string, estimated: boolean) =>
    f.push("thread/contextWindowUsage/updated", {
      providerThreadId: "x", contextWindowUsage: { snapshot: {
        providerSessionId, providerTurnId, estimated, model: "gpt-6.2-sol",
      } },
    }, "child");
  snapshot("x", "child", false);
  snapshot("session", "other", false);
  snapshot("session", "child", true);
  f.usage(20, 10, "child");
  snapshot("session", "child", false);
  f.usage(30, 10, "child");
  f.usage(10, 10, "child", "wrong");
  f.usage(100, 100);
  await run.refresh();
  expect(f.events.map((r) => r.model)).toEqual(["unknown", "unknown", "gpt-6.2-sol", "unknown", "parent"]);
});

it("does not reuse a previous parent's tool id after a new turn", async () => {
  const f = fixture();
  const run = f.start();
  f.request("parent");
  f.push("item/started", { providerThreadId: "x",
    item: { type: "toolCall", id: "old", tool: "spawn_agent", arguments: { model: "gpt-6.2-sol" } },
  });
  f.push("turn/completed", {});
  f.request("new-parent", "new");
  f.push("turn/started", { providerThreadId: "x", parentToolCallId: "old" }, "child");
  f.usage(10, 10, "child");
  await run.refresh();
  expect(f.events).toMatchObject([{ model: "unknown" }]);
});
