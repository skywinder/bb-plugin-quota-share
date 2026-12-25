import Database from "better-sqlite3";
import { afterEach, expect, it } from "vitest";
import { history } from "../history.js";
import { Ledger, subKey } from "../ledger.js";
import type { UsageEvent } from "../types.js";

const meta = { provider: "antigravity-plus", host: "local", account: "one" };
const key = subKey(meta);
// Crosses the spring clock change in America/New_York.
const midnight = (offset: number) => +new Date(2026, 2, 10 + offset);
const now = midnight(0) + 1234;
let db: Database.Database;
afterEach(() => db.close());
function setup(installed: number | null = midnight(-45)) {
  db = new Database(":memory:");
  const ledger = new Ledger(db);
  if (installed !== null) {
    db.exec("CREATE TABLE qs_scan_meta(id INTEGER PRIMARY KEY, installed INTEGER, scanned INTEGER)");
    db.prepare("INSERT INTO qs_scan_meta VALUES (1, ?, ?)").run(installed, now);
  }
  return ledger;
}
function event(id: string, at: number, tokens: number, more: Partial<UsageEvent> = {}): UsageEvent {
  return {
    ...meta,
    id,
    at,
    threadId: "thread",
    session: "s1",
    model: "gemini-4-neon",
    tokens,
    input: tokens,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    reasoning: 0,
    ...more,
  };
}
it("counts each assigned event once across overlapping windows and keeps session/model detail", () => {
  const ledger = setup();
  ledger.limits({
    ...meta,
    at: now,
    windows: [
      { label: "Gemini 5h", end: now + 3600000, used: 60 },
      { label: "Gemini 7d", end: now + 3600000, used: 42 },
      { label: "Claude/GPT 7d", end: now + 3600000, used: 11 },
    ],
  });
  const e = event("1", now - 50, 100, {
    title: "old",
    input: 20,
    cacheRead: 60,
    cacheWrite: 10,
    output: 10,
    reasoning: 9,
  });
  ledger.ingest(e);
  ledger.ingest(e);
  ledger.ingest(event("4", now, 10, { title: "renamed", session: "s2", model: "claude-sonnet" }));
  ledger.ingest(event("3", now - 10, 90, { title: "before", session: "s2" }));
  ledger.ingest(event("2", now - 20, 50));
  ledger.ingest(event("5", now - 70, 300, { threadId: "second", model: "claude-sonnet" }));
  ledger.ingest(event("6", now, 5, { account: "other", incomplete: true }));
  ledger.ingest(event("7", now, 7, { ambiguous: true }));
  ledger.ingest(event("8", now, 8, { host: "other" }));
  const h = history(ledger, key, "7d", now);
  expect(h.tokens).toBe(550);
  expect(h.incomplete).toBe(false);
  expect(h.models.map((m) => [m.model, m.tokens])).toEqual([
    ["claude-sonnet", 310],
    ["gemini-4-neon", 240],
  ]);
  expect(h.models[1]).toMatchObject({
    input: 160,
    cacheRead: 60,
    cacheWrite: 10,
    output: 10,
    reasoning: 9,
  });
  expect(h.sessions.map((s) => s.tokens)).toEqual([300, 150, 90, 10]);
  expect(h.sessions[1]).toMatchObject({
    title: "renamed",
    last: now - 20,
    session: "s1",
    input: 70,
    output: 10,
    reasoning: 9,
    cacheRead: 60,
    cacheWrite: 10,
  });
  expect(h.sessions[2].session).toBe("s2");
  expect(h.sessions[3].session).toBe("s2");
  expect(h.days.at(-1)?.tokens).toBe(550);
  expect(history(ledger, key, "7d", now)).toEqual(h);
});
it("uses local midnights for both ranges, includes now, and zero fills empty days", () => {
  const ledger = setup();
  ledger.ingest(event("1", midnight(-29) - 1, 1));
  ledger.ingest(event("2", midnight(-29), 2));
  ledger.ingest(event("3", midnight(-6) - 1, 3));
  ledger.ingest(event("4", midnight(-6), 4));
  ledger.ingest(event("5", midnight(-2), 5));
  ledger.ingest(event("6", midnight(-1) - 1, 6));
  ledger.ingest(event("7", midnight(0), 7));
  ledger.ingest(event("8", now, 8));
  ledger.ingest(event("9", now + 1, 9));
  const short = history(ledger, key, "7d", now);
  expect(short).toMatchObject({
    start: midnight(-6),
    end: now,
    since: midnight(-45),
    tokens: 30,
    incomplete: false,
  });
  expect(short.days.map((d) => d.start)).toEqual(Array.from({ length: 7 }, (_, i) => midnight(i - 6)));
  expect(short.days.map((d) => d.tokens)).toEqual([4, 0, 0, 0, 11, 0, 15]);
  const long = history(ledger, key, "30d", now);
  expect(long).toMatchObject({ start: midnight(-29), end: now, tokens: 35, incomplete: false });
  expect(long.days).toHaveLength(30);
  expect(long.days[0].tokens).toBe(2);
  expect(long.days.reduce((total, day) => total + day.tokens, 0)).toBe(long.tokens);
});
it("flags partial coverage and excludes all activity before installation", () => {
  const installed = midnight(-1) + 456;
  const ledger = setup(installed);
  ledger.ingest(event("old", installed - 1, 1000));
  ledger.ingest(event("one", installed, 7));
  expect(history(ledger, key, "7d", now)).toMatchObject({
    since: installed,
    incomplete: true,
    tokens: 7,
  });
});
it("flags only gaps for this subscription and range, with no charge for an ambiguous delta", () => {
  const ledger = setup();
  ledger.ingest(
    event("gap", midnight(-10), 800, { ambiguous: true, incomplete: true, gapAccount: "one" }),
  );
  ledger.ingest(event("future", now + 1, 42, { incomplete: true }));
  expect(history(ledger, key, "7d", now)).toMatchObject({
    incomplete: false,
    tokens: 0,
    models: [],
    sessions: [],
  });
  expect(history(ledger, key, "30d", now)).toMatchObject({ incomplete: true, tokens: 0 });
  ledger.ingest(event("partial", now, 42, { incomplete: true }));
  expect(history(ledger, key, "7d", now)).toMatchObject({ incomplete: true, tokens: 42 });
});
it("falls back to earliest recorded data when installation metadata is missing", () => {
  const ledger = setup(null);
  expect(history(ledger, key, "7d", now)).toMatchObject({ since: now, tokens: 0, incomplete: true });
  ledger.ingest(event("one", now - 100, 3));
  expect(history(ledger, key, "7d", now)).toMatchObject({
    since: now - 100,
    tokens: 3,
    incomplete: true,
  });
});
