import { afterEach, expect, it } from "vitest";
import Database from "better-sqlite3";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { Ledger } from "../ledger.js";
import plugin from "../server.js";
import type { UsageEvent } from "../types.js";

const dispose: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const close of dispose.splice(0)) await close();
});
function makeLedger() {
  const db = new Database(":memory:");
  dispose.push(() => {
    db.close();
  });
  return new Ledger(db);
}
function event(id: string, extra: Partial<UsageEvent> = {}): UsageEvent {
  return {
    id,
    turnId: "secret-turn",
    threadId: "thread",
    session: "secret-session",
    title: "private-title",
    host: "host",
    provider: "codex",
    account: "account",
    model: "first",
    input: 100,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    reasoning: 0,
    tokens: 100,
    at: 100,
    ...extra,
  };
}

it("counts a turn once across updates, provider sessions and fallback models, and scopes to the BB thread", () => {
  const ledger = makeLedger();
  ledger.ingest(event("a"));
  ledger.ingest(event("b", { at: 130, session: "second-session" }));
  ledger.ingest(event("c", { at: 120, model: "second" }));
  ledger.ingest(event("d", { at: 125, turnId: "other" }));
  ledger.ingest(event("x", { threadId: "another" }));
  const restarted = new Ledger(ledger.db);
  expect(restarted.ingest(event("a", { turnId: "different" }))).toBe(false);
  const detail = restarted.thread("thread");
  expect(detail).toMatchObject({
    tokens: 400,
    turnCount: 2,
    unlinkedTokens: 0,
    turns: [
      {
        at: 130,
        tokens: 300,
        models: [
          { model: "first", tokens: 200 },
          { model: "second", tokens: 100 },
        ],
      },
      { at: 125, tokens: 100, models: [{ model: "first", tokens: 100 }] },
    ],
  });
  expect(JSON.stringify(detail)).not.toMatch(/secret|private-title|second-session/);
  expect(restarted.thread("another").tokens).toBe(100);
});

it("preserves legacy positional inserts and does not invent turns for gaps or ambiguous events", () => {
  const ledger = makeLedger();
  const legacyInsert = () =>
    ledger.db.prepare("INSERT INTO aq_events VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)");
  legacyInsert().run("legacy", 10, null, "thread", "", "first", 10, 0, 0, 0, 0, 10, "");
  ledger.db.exec("DROP TABLE aq_turns");
  const updated = new Ledger(ledger.db);
  updated.ingest(event("gap", { incomplete: true }));
  updated.ingest(event("ambiguous", { ambiguous: true }));
  updated.ingest(event("empty", { turnId: "" }));
  legacyInsert().run("rollback", 20, null, "thread", "", "first", 10, 0, 0, 0, 0, 10, "");
  expect(updated.thread("thread")).toMatchObject({
    tokens: 320,
    turnCount: 0,
    unlinkedTokens: 320,
    turns: [],
  });
  expect(updated.thread("missing")).toMatchObject({
    tokens: 0,
    turnCount: 0,
    unlinkedTokens: 0,
    turns: [],
  });
});

it("limits the breakdown to 200 complete turns while preserving total and unlinked tokens", () => {
  const ledger = makeLedger();
  for (let i = 0; i < 202; i++) {
    ledger.ingest(event(String(i), { turnId: String(i), at: 100 + i }));
  }
  ledger.ingest(event("update", { turnId: "0", at: 350, model: "last" }));
  ledger.ingest(event("unknown", { turnId: undefined }));
  const result = ledger.thread("thread");
  expect(result).toMatchObject({
    turnCount: 202,
    tokens: 20400,
    unlinkedTokens: 100,
  });
  expect(result.turns).toHaveLength(200);
  expect(result.turns?.[0]).toMatchObject({ at: 350, tokens: 200 });
  expect(result.turns?.at(-1)).toMatchObject({ at: 103, tokens: 100 });
  ledger.db.exec("DROP TABLE aq_turns");
  expect(ledger.thread("thread", true).tokens).toBe(20400);
});

it("keeps the RPC client-only, skips turn detail for the chip, and returns no private identifiers", async () => {
  const { bb, harness } = createFakePluginHost({
    pluginId: "quota-share-peers",
    sdk: {
      threads: { list: async () => [] },
      hosts: { list: async () => [] },
      system: { usageLimits: async () => ({}) },
    },
  });
  dispose.push(() => harness.lifecycle.dispose());
  const ledger = new Ledger(bb.storage.database());
  ledger.ingest(event("one"));
  await plugin(bb);
  const arg = { threadId: "thread" };
  const full = await harness.callRpc("thread", arg);
  expect(full).toMatchObject({
    tokens: 100,
    turnCount: 1,
    turns: [{ at: 100, tokens: 100 }],
  });
  expect(JSON.stringify(full)).not.toMatch(/secret|private-title/);
  const compact = await harness.callRpc("thread", {
    ...arg,
    summaryOnly: true,
  });
  expect(compact).toMatchObject({ tokens: 100 });
  expect(compact).not.toHaveProperty("turns");
  const caller = {
    experimental_caller: { kind: "plugin" as const, pluginId: "another" },
  };
  await expect(harness.callRpc("thread", arg, caller)).rejects.toThrow(/другого плагина/);
});
