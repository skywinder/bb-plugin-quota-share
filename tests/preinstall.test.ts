import Database from "better-sqlite3";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { afterEach, expect, it, vi } from "vitest";
import { Ledger, subKey } from "../ledger.js";
import { previewBeforeInstall } from "../preinstall.js";

const now = Date.UTC(2026, 11, 25),
  day = 86400000,
  installed = now - day,
  start = now - 6 * day;
const meta = { provider: "codex", host: "desktop", account: "private-account" };
const sub = subKey(meta);
let db: Database.Database;
afterEach(() => db.close());
const thread = (id: string) => ({
  id,
  providerId: "codex",
  createdAt: start - 50,
  updatedAt: now,
  environmentId: "private-env",
  environmentHostId: null as string | null,
  title: "private-title",
});
function usage(totalTokens: number, last: number) {
  return {
    providerThreadId: "private-provider-session",
    tokenUsage: {
      total: { totalTokens },
      last: { totalTokens: last, inputTokens: last, cachedInputTokens: 1 },
    },
  };
}
const usageType = "thread/tokenUsage/updated";
function setup() {
  db = new Database(":memory:");
  db.exec("CREATE TABLE qs_scan_meta(id INTEGER PRIMARY KEY,installed INTEGER,scanned INTEGER)");
  db.prepare("INSERT INTO qs_scan_meta VALUES(1,?,?)").run(installed, now);
  const ledger = new Ledger(db);
  ledger.limits({
    ...meta,
    at: now,
    windows: [
      { label: "7d", used: 52, end: now + day },
      { label: "5h", used: 10, end: now + 3600_000 },
    ],
  });
  const rows: { type: string; data: object; createdAt: number; seq: number; scope: object }[] = [];
  function push(type: string, data: object, createdAt = start, turnId = "one") {
    rows.push({ type, data, createdAt, seq: rows.length + 1, scope: { kind: "turn", turnId } });
  }
  const events = vi.fn(async ({ beforeSeq = Infinity, limit }) =>
    rows
      .filter((row) => row.seq < beforeSeq)
      .reverse()
      .slice(0, limit),
  );
  const list = vi.fn(async ({ archived }) => (archived ? [] : [thread("private-id")]));
  const get = vi.fn(async () => ({ hostId: "desktop" }));
  const bb = {
    sdk: { threads: { list, events: { list: events } }, environments: { get } },
  } as unknown as BbPluginApi;
  return {
    ledger,
    events,
    list,
    get,
    push,
    read: (windowId?: string) => previewBeforeInstall(bb, ledger, sub, now, windowId),
  };
}
it("previews retained steps only, ignores repeats, handles fallback and excludes installed data", async () => {
  const f = setup();
  f.push(usageType, usage(900, 50), start - 1);
  f.push("client/turn/requested", {
    execution: { model: "gpt-6.3" },
    input: [{ text: "secret prompt" }],
  });
  f.push("turn/started", {});
  f.push(usageType, usage(1_000, 10));
  f.push(usageType, usage(1_000, 10));
  f.push("provider/modelFallback", { fallbackModel: "claude-sonnet" });
  f.push(usageType, usage(2_000, 30));
  f.push("turn/started", {}, start + 1, "two");
  f.push(usageType, usage(2_005, 5), installed - 1, "two");
  f.push(usageType, usage(2_100, 95), installed, "two");
  const before = db.serialize(),
    r = await f.read();
  expect(r).toMatchObject({
    start,
    end: installed,
    events: 3,
    threads: 1,
    tokens: 45,
    truncated: false,
  });
  expect(r.models.map((m) => [m.model, m.tokens, m.cacheRead])).toEqual([
    ["claude-sonnet", 30, 1],
    ["gpt-6.3", 10, 1],
    ["unknown", 5, 1],
  ]);
  expect(JSON.stringify(r)).not.toMatch(/private|secret/);
  expect(await f.read()).toEqual(r);
  expect(db.serialize()).toEqual(before);
});
it("pages through local BB rows, deduplicates archived results and isolates provider and host", async () => {
  const f = setup();
  f.list
    .mockResolvedValueOnce(
      Array.from({ length: 100 }, (_, i) => ({ ...thread(String(i)), providerId: "other" })),
    )
    .mockResolvedValueOnce([{ ...thread("remote"), environmentHostId: "remote" }, thread("active")])
    .mockResolvedValueOnce([thread("active"), thread("archived")]);
  f.push("client/turn/requested", { execution: { model: "gpt" } });
  for (let i = 1; i <= 120; i++) f.push(usageType, usage(10000 + i, 1));
  const r = await f.read();
  expect(r).toMatchObject({
    threads: 2,
    events: 240,
    tokens: 240,
    truncated: false,
    models: [{ model: "gpt" }],
  });
  expect(f.get).toHaveBeenCalledTimes(1);
  expect(f.events).toHaveBeenCalledTimes(4);
});
it("bounds long histories, marks unavailable data partial and excludes periods after installation", async () => {
  const f = setup();
  for (let i = 1; i <= 500; i++) f.push(usageType, usage(i, 1));
  expect(await f.read()).toMatchObject({ tokens: 400, truncated: true });
  f.events.mockRejectedValueOnce(Error("secret"));
  expect(await f.read()).toMatchObject({ tokens: 0, truncated: true });
  f.ledger.limits({ ...meta, at: now, windows: [{ label: "5h", end: now + 3600000, used: 10 }] });
  f.list.mockClear();
  expect(await f.read()).toMatchObject({
    start: installed,
    end: installed,
    tokens: 0,
    truncated: false,
  });
  expect(f.list).not.toHaveBeenCalled();
});
it("looks at no more than eight days and applies a global SDK call cap", async () => {
  const f = setup();
  f.ledger.limits({ ...meta, at: now, windows: [{ label: "Monthly", end: now + day, used: 52 }] });
  f.push(usageType, usage(100, 100), now - 8 * day - 1);
  f.push(usageType, usage(101, 1), now - 8 * day);
  f.list.mockResolvedValueOnce(Array.from({ length: 100 }, (_, i) => thread(String(i))));
  const r = await f.read();
  expect(r.start).toBe(now - 8 * day);
  expect(r.truncated).toBe(true);
  expect(r.tokens).toBe(r.threads);
  expect(
    f.list.mock.calls.length + f.events.mock.calls.length + f.get.mock.calls.length,
  ).toBeLessThanOrEqual(96);
});
it("previews only the selected active window with the same model grouping as the ledger", async () => {
  const f = setup();
  f.ledger.limits({
    ...meta,
    at: now,
    windows: [
      { label: "Gemini 7d", used: 5, end: now + day },
      { label: "Claude / GPT 7d", used: 8, end: now + 2 * day },
      { label: "5h", used: 30, end: now + 3600_000 },
    ],
  });
  const [gemini, claude, later] = f.ledger.windows(now);
  f.push("client/turn/requested", { execution: { model: "gemini-4-neon" } }, start - 1);
  f.push(usageType, usage(10, 10), start);
  f.push("provider/modelFallback", { fallbackModel: "claude-opus-5-5" }, start + 1);
  f.push(usageType, usage(20, 10), start + day - 1);
  f.push(usageType, usage(35, 15), start + day);
  f.push(usageType, usage(35, 15), start + day);
  f.push(usageType, usage(46, 11), installed);
  const before = db.serialize();
  expect(await f.read(later.id)).toMatchObject({ events: 0, tokens: 0, truncated: false });
  expect(f.list).not.toHaveBeenCalled();
  expect(await f.read(gemini.id)).toMatchObject({
    start,
    end: installed,
    tokens: 10,
    models: [{ model: "gemini-4-neon" }],
    events: 1,
    truncated: false,
  });
  const r = await f.read(claude.id);
  expect(r).toMatchObject({
    start: start + day,
    end: installed,
    events: 1,
    tokens: 15,
    models: [{ model: "claude-opus-5-5" }],
    truncated: false,
  });
  expect(await f.read(claude.id)).toEqual(r);
  expect(db.serialize()).toEqual(before);
});
it("refuses a foreign, invalid or rolled-over period without scanning other subscriptions", async () => {
  const f = setup(),
    original = f.ledger.windows(now)[0];
  f.ledger.limits({
    ...meta,
    host: "other",
    at: now,
    windows: [{ label: "7d", end: now + day, used: 3 }],
  });
  const foreign = f.ledger.windows(now).find((w) => w.host === "other")!;
  await expect(f.read(foreign.id)).rejects.toThrow("период");
  await expect(f.read("")).rejects.toThrow("период");
  f.ledger.limits({ ...meta, at: now, windows: [{ label: "7d", end: now + 2 * day, used: 0 }] });
  await expect(f.read(original.id)).rejects.toThrow("период");
  expect(f.list).not.toHaveBeenCalled();
});
it("excludes uncertain model, turn and session from scoped periods and reports incomplete history", async () => {
  const f = setup();
  f.ledger.limits({
    ...meta,
    at: now,
    windows: [{ label: "7d", model: "gpt-6.3-astra", end: now + day, used: 3 }],
  });
  const w = f.ledger.windows(now)[0];
  f.push("client/turn/requested", { execution: { model: "gpt-6.3-astra" } });
  f.push("turn/started", { providerThreadId: "different" });
  f.push(usageType, usage(10, 10));
  f.push("client/turn/requested", { execution: { model: "gpt-6.3-astra" } });
  f.push("turn/started", {}, start, "different-turn");
  f.push(usageType, usage(20, 10), start, "different-turn");
  f.push("client/turn/requested", { execution: { model: "sk-secret" } });
  f.push(usageType, usage(30, 10));
  const r = await f.read(w.id);
  expect(r).toMatchObject({ truncated: true, threads: 0, tokens: 0, events: 0, models: [] });
  expect(JSON.stringify(r)).not.toMatch(/private|secret/);
});
it("flags retained tails, eight-day cutoff and later page failures without projecting whole totals", async () => {
  const f = setup();
  f.push(usageType, usage(10000, 20));
  expect(await f.read(f.ledger.windows(now)[0].id)).toMatchObject({ truncated: true, tokens: 20 });
  for (let i = 1; i <= 100; i++) f.push(usageType, usage(10000 + i, 1));
  f.events
    .mockImplementationOnce(async ({ limit }) =>
      Array.from({ length: limit }, (_, i) => ({
        type: usageType,
        scope: { kind: "thread" },
        createdAt: start,
        seq: 101 - i,
        data: usage(10000 + 100 - i, 1),
      })),
    )
    .mockRejectedValueOnce(Error("private"));
  const r = await f.read(f.ledger.windows(now)[0].id);
  expect(r).toMatchObject({ truncated: true, tokens: 100, events: 100 });
  expect(JSON.stringify(r)).not.toMatch(/private/);
  f.ledger.limits({ ...meta, at: now, windows: [{ label: "Monthly", end: now + day, used: 1 }] });
  db.prepare("UPDATE qs_scan_meta SET installed=?").run(now - 9 * day);
  f.events.mockClear();
  expect(await f.read(f.ledger.windows(now)[0].id)).toMatchObject({
    truncated: true,
    tokens: 0,
    events: 0,
  });
  expect(f.events).not.toHaveBeenCalled();
});
it("deduplicates non-adjacent snapshots within a provider session but keeps parallel sessions", async () => {
  const f = setup();
  for (const total of [5, 10, 5, 10]) f.push(usageType, usage(total, 5));
  f.push(usageType, { ...usage(5, 5), providerThreadId: "parallel" });
  expect(await f.read(f.ledger.windows(now)[0].id)).toMatchObject({
    truncated: true,
    events: 3,
    threads: 1,
    tokens: 15,
  });
});
