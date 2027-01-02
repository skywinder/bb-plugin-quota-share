import { it, expect, afterEach } from "vitest";
import Database from "better-sqlite3";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { createHash } from "node:crypto";
import { Ledger } from "../ledger.js";
import { recoverQueuedModels } from "../recovery.js";

const dbs: Database.Database[] = [];
afterEach(() => {
  for (const db of dbs.splice(0)) db.close();
});
function setup(fault = "") {
  const db = new Database(":memory:");
  dbs.push(db);
  const ledger = new Ledger(db),
    now = Date.now();
  db.exec("CREATE TABLE qs_scan(thread TEXT PRIMARY KEY,state TEXT)");
  const session = createHash("sha256")
    .update(JSON.stringify(["t", "p"]))
    .digest("hex")
    .slice(0, 16);
  const cursor = {
    seq: 11,
    model: "unknown",
    turnId: "new",
    host: "local",
    account: "a",
    providerThreadId: "p",
  };
  db.prepare("INSERT INTO qs_scan VALUES(?,?)").run("t", JSON.stringify(cursor));
  ledger.ingest({
    id: "t:10",
    at: now,
    provider: "codex",
    host: "local",
    account: "a",
    threadId: "t",
    model: "unknown",
    session,
    input: 100,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    reasoning: 0,
    tokens: 100,
    incomplete: fault === "gap",
  });
  if (fault.startsWith("compact")) {
    db.exec(
      "INSERT INTO aq_events SELECT 't:6',at,sub,threadId,title,model,input,output,cacheRead,cacheWrite,reasoning,tokens,session FROM aq_events",
    );
  }
  const row = (seq: number, type: string, data: object, turnId = "new") => ({
    type,
    seq,
    data,
    scope: { kind: "turn", turnId },
    createdAt: now,
  });
  const p = { providerThreadId: "p" };
  const rows = [
    row(
      fault === "late" ? 3.5 : 1,
      "client/turn/requested",
      { requestId: "r", execution: { model: "gpt-6.3-astra" } },
      "old",
    ),
    row(2, "turn/completed", p, "old"),
    row(3, "turn/started", p),
    row(4, "turn/input/accepted", { ...p, clientRequestId: fault === "id" ? "other" : "r" }),
    row(
      10,
      "thread/tokenUsage/updated",
      {
        providerThreadId: fault === "session" ? "b" : "p",
        tokenUsage: {
          total: { totalTokens: 200, cachedInputTokens: fault === "compact-wrong" ? 1 : 0 },
          last: { totalTokens: fault === "count" ? 95 : 100 },
        },
      },
      fault === "turn" ? "other" : "new",
    ),
  ];
  if (fault.startsWith("compact")) rows.push(row(11, "turn/completed", p));
  if (fault === "compact-overlap") rows.push(row(5, "turn/started", p, "overlapping"));
  if (fault === "fallback")
    rows.push(row(6, "provider/modelFallback", { ...p, fallbackModel: "gpt-6.1-terra" }));
  if (fault.startsWith("child")) {
    db.exec("UPDATE aq_events SET session='child-' || session");
    if (fault === "child-fixed") db.exec("INSERT INTO aq_fixed_children SELECT id FROM aq_events");
    if (fault === "child-sent") ledger.set("seq", 10);
    rows.splice(0, 4,
      row(1, "turn/started", p, "parent"),
      row(2, "item/started", { ...p, item: { type: "toolCall", id: "launch", tool: "spawn_agent",
        arguments: fault === "child-unknown" ? {} : { model: "gpt-6.2-sol" } } }, "parent"),
      row(3, "turn/started", { ...p, parentToolCallId: "launch" }),
    );
  }
  if (fault === "hub") ledger.set("connection", {});
  const bb = {
    sdk: { threads: { events: { list: async () => rows.slice().reverse() } } },
  } as unknown as BbPluginApi;
  return { ledger, run: () => recoverQueuedModels(bb, ledger, new AbortController().signal) };
}
it("repairs a retained accepted turn once without changing recorded consumption", async () => {
  const { ledger, run } = setup();
  const before = ledger.historyRevision;
  await run();
  await run();
  expect(ledger.historyRevision).toBe(before + 1);
  expect(ledger.windows()[0]).toMatchObject({
    tokens: 100,
    models: [{ model: "gpt-6.3-astra", tokens: 100 }],
  });
  expect(JSON.parse(ledger.db.prepare("SELECT state FROM qs_scan").pluck().get() as string).model).toBe(
    "gpt-6.3-astra",
  );
});
it.each(["late", "fallback", "turn", "id", "session", "count", "gap", "hub"])(
  "leaves unknown usage alone on %s",
  async (fault) => {
    const { ledger, run } = setup(fault);
    await run();
    expect(ledger.windows()[0]).toMatchObject({
      tokens: 100,
      models: [{ model: "unknown" }],
    });
  },
);
it.each([
  ["compact", 0],
  ["compact-wrong", 100],
  ["compact-overlap", 100],
] as const)("repairs compacted steps only on exact cumulative proof: %s", async (condition, missing) => {
  const { ledger, run } = setup(condition);
  const before = ledger.historyRevision;
  await run();
  await run();
  expect(ledger.historyRevision).toBe(before + 1);
  const [w] = ledger.windows();
  expect(w.tokens).toBe(200);
  expect(w.models.find((row) => row.model === "unknown")?.tokens ?? 0).toBe(missing);
  expect(w.models.find((row) => row.model === "gpt-6.3-astra")?.tokens).toBe(200 - missing);
});

it.each(["child", "child-unknown", "child-fixed", "child-sent"])(
  "repairs only proven, never queued child events in place, once (%s)", async (scenario) => {
    const { ledger, run } = setup(scenario);
    const before = ledger.historyRevision;
    await run();
    await run();
    expect(ledger.historyRevision).toBe(before + Number(scenario === "child"));
    expect(ledger.windows()[0]).toMatchObject({
      tokens: 100, models: [{ model: scenario === "child" ? "gpt-6.2-sol" : "unknown", tokens: 100 }],
    });
    expect(JSON.parse(ledger.db.prepare("SELECT state FROM qs_scan").pluck().get() as string).model).toBe("unknown");
  },
);
