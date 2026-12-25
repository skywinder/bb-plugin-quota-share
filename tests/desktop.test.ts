import Database from "better-sqlite3";
import { createHash } from "node:crypto";
import {
  mkdtempSync,
  realpathSync,
  mkdirSync,
  writeFileSync,
  appendFileSync,
  readFileSync,
  symlinkSync,
  unlinkSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { createFakePluginHost, makeMessageDispatchHookContext } from "@get-bb/plugin-sdk/testing";
import { DEFAULT_POLICY, Ledger, subKey } from "../ledger.js";
import { Guard } from "../guard.js";
import { withInsights } from "../insights.js";
import { history } from "../history.js";
import { Peer } from "../sync.js";

const cleanup: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0)) await fn();
});
const now = Math.floor(Date.now() / 1000) * 1000,
  end = now + 3600_000,
  week = 604800_000,
  installed = now - 20000;
const meta = { provider: "codex", host: "local", account: "bb-hash" };
const key = subKey(meta),
  model = "gpt-6.3-astra",
  account = "private-creator";
const base = { ...DEFAULT_POLICY, includeDesktop: true, autoPause: "always" as const };
const hash = (id: string) =>
  createHash("sha256")
    .update(JSON.stringify(["thread", id]))
    .digest("hex")
    .slice(0, 16);
function events(
  at: number,
  tokens: number,
  trigger: string | null,
  opts: { model?: string; plan?: string; end?: number; total?: number; turn?: string } = {},
) {
  const turn_id = opts.turn ?? "turn-" + at;
  const last = { input_tokens: tokens, output_tokens: 0, total_tokens: tokens };
  return [
    {
      type: "event_msg",
      payload: { type: "task_started", turn_id, turn_attribution: { turn_trigger: trigger } },
    },
    { type: "turn_context", payload: { turn_id, model: opts.model ?? model } },
    {
      type: "event_msg",
      timestamp: new Date(at).toISOString(),
      payload: {
        type: "token_count",
        info: {
          total_token_usage: { total_tokens: opts.total ?? tokens },
          last_token_usage: last,
        },
        rate_limits: {
          limit_id: "codex",
          plan_type: opts.plan ?? "pro",
          secondary: { window_minutes: 10080, resets_at: (opts.end ?? end) / 1000 },
        },
      },
    },
  ]
    .map((e) => JSON.stringify(e) + "\n")
    .join("");
}
function setup() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "quota-share-native-")));
  mkdirSync(join(root, "sessions"));
  const native = new Database(join(root, "state_5.sqlite"));
  native.exec(
    "CREATE TABLE threads(id TEXT,creator_account_id TEXT,originator TEXT,rollout_path TEXT,created_at INTEGER,created_at_ms INTEGER,updated_at INTEGER)",
  );
  const db = new Database(":memory:");
  const ledger = new Ledger(db, root);
  db.exec(
    "CREATE TABLE qs_scan(thread TEXT PRIMARY KEY,state TEXT); CREATE TABLE qs_scan_meta(id INTEGER, installed INTEGER)",
  );
  db.prepare("INSERT INTO qs_scan VALUES(?,?)").run(
    "thread",
    JSON.stringify({ providerThreadId: "bb-sess" }),
  );
  db.prepare("INSERT INTO qs_scan_meta VALUES(1,?)").run(installed);
  cleanup.push(() => {
    ledger.desktop.dispose();
    native.close();
    db.close();
    rmSync(root, { recursive: true, force: true });
  });
  function file(id: string, raw: string, originator = "Codex Desktop", creator = account) {
    const path = join(root, "sessions", "rollout-" + id + ".jsonl");
    const head = {
      type: "session_meta",
      payload: { id, originator, creator_account_id: creator, title: "sensitive text" },
    };
    writeFileSync(path, JSON.stringify(head) + "\n" + raw);
    native
      .prepare("INSERT INTO threads VALUES(?,?,?,?,?,?,?)")
      .run(id, creator, originator, path, 0, 0, now / 1000);
    return path;
  }
  function poll(at = now, reset = end, used = 90) {
    ledger.limits({
      ...meta,
      planLabel: "Pro",
      at,
      windows: [{ label: "Weekly limit", used, end: reset }],
    });
  }
  poll();
  ledger.configure(key, base);
  function record(at: number, tokens: number, id = "bb-sess") {
    ledger.ingest({
      ...meta,
      id: "e-" + at,
      threadId: "thread",
      at,
      session: hash(id),
      model,
      input: tokens,
      tokens,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      reasoning: 0,
    });
  }
  const bb = events(installed + 100, 10e6, null);
  const path = file("bb-sess", bb, "bb");
  record(installed + 100, 10e6);
  const view = (at = now) => withInsights(ledger, ledger.windows(at)[0], true);
  return { db, native, ledger, root, view, poll, record, file, path };
}

it("charges the union once, including BB history and Codex turns in a resumed BB session", async () => {
  const { ledger, view, file, path, db, root } = setup();
  const earlier = events(installed - 5000, 100, null);
  const raw =
    readFileSync(path, "utf8").split("\n")[0] +
    "\n" +
    earlier +
    events(installed + 100, 10e6, null, { total: 10_000_100 });
  const resumed = events(now - 15000, 1e6, "composer", { total: 11_000_100 });
  writeFileSync(path, raw + resumed + resumed);
  const desktop = events(now - 1000, 10e6, "composer");
  file("desktop", desktop);
  file("fork", desktop);
  file("alt-profile", events(now - 5000, 15e6, "composer"), "Codex Desktop", "other");
  file("different-plan", events(now - 7000, 1e6, "queue", { plan: "plus" }));
  file("wrong-period", events(now - 6000, 1e6, "composer", { end: end - 10000 }));
  await Promise.all([ledger.desktop.refresh(), ledger.desktop.refresh()]);
  const first = view();
  expect(first.tokens).toBe(21_000_100);
  expect(first.mac).toMatchObject({
    bbTokens: 10_000_100,
    desktopTokens: 11e6,
    beforeInstall: 100,
    matchedTokens: 10e6,
    duplicates: 2,
    skipped: 2,
    skippedTokens: 2e6,
  });
  expect(first.mac!.bbUsed! + first.mac!.desktopUsed!).toBeCloseTo(first.used!);
  expect(first.models[0].tokens).toBe(first.tokens);
  expect(first.sessions.reduce((s, r) => s + r.tokens, 0)).toBe(first.tokens);
  expect(ledger.thread("thread").tokens).toBe(10e6);
  expect(history(ledger, key, "7d", now).tokens).toBe(10e6);
  const stored = JSON.stringify(ledger.list("desktop:"));
  for (const value of ["sensitive text", account, "bb-sess", root, "turn-"])
    expect(stored).not.toContain(value);
  const writes = () => db.prepare("select total_changes() n").get();
  const before = writes();
  await ledger.desktop.refresh();
  expect(writes()).toEqual(before);
  const restarted = new Ledger(db, root);
  expect(restarted.windows(now)[0].tokens).toBe(first.tokens);
  await restarted.desktop.refresh();
  expect(restarted.windows(now)[0].tokens).toBe(first.tokens);
});

it("holds only BB dispatches after the combined estimate crosses 50%, with a one-time override", async () => {
  const { ledger, view, file } = setup();
  file("desktop", events(now - 1000, 11e6, "composer"));
  await ledger.desktop.refresh();
  const w = view();
  expect(w.mac).toMatchObject({ bbUsed: 25, desktopUsed: 27.5, status: "ready" });
  expect(w).toMatchObject({ blocked: true, source: "automatic", used: 52.5 });
  const { bb, harness } = createFakePluginHost({
    pluginId: "quota-share-peers",
    sdk: {
      threads: {
        queuedMessages: { list: async () => [{ id: "q", threadId: "request", groupWithNext: false }] },
      },
      hosts: { list: async () => [] },
    },
  });
  cleanup.unshift(() => harness.lifecycle.dispose());
  const guard = new Guard(bb, ledger, () => {});
  guard.refresh([w]);
  const dispatch = (providerId = "codex") =>
    guard.dispatch(
      makeMessageDispatchHookContext({
        host: { id: "local" },
        thread: { id: "request", providerId },
        initiator: "user",
        queuedMessages: [{ id: "q", threadId: "request", groupWithNext: false }],
        requestedExecution: { providerId, model },
      }),
    ).action;
  expect(dispatch("claude-code")).toBe("proceed");
  expect(dispatch()).toBe("wait");
  expect(guard.paused[0].reason).toContain("BB + Codex Desktop");
  await guard.resume("request");
  expect(dispatch()).toBe("proceed");
  expect(dispatch()).toBe("wait");
  ledger.configure(key, { ...base, action: "notify" });
  expect(view()).toMatchObject({ warning: true, blocked: false });
  ledger.configure(key, { ...base, autoPause: "observed" });
  expect(view().blocked).toBe(false);
  ledger.configure(key, { ...base, budget: 40e6 });
  expect(view()).toMatchObject({ blocked: true, source: "budget", used: 52.5 });
  ledger.configure(key, { ...base, includeDesktop: false });
  expect(view().blocked).toBe(false);
  expect(view().tokens).toBe(10e6);
  expect(ledger.list("desktop:")).toHaveLength(0);
  guard.dispose();
});

it("never uses unconfirmed reviewer weights, even with an app-wide fallback", async () => {
  const { ledger, view, file } = setup();
  file("guardian", events(now - 1000, 40e6, "guardian_review", { model: "codex-auto-review" }));
  await ledger.desktop.refresh();
  expect(view()).toMatchObject({ tokens: 50e6, used: 25, weighted: 100, mac: { reviewTokens: 40e6 } });
  ledger.configure(key, {
    ...base,
    modelWeights: { "codex-auto-review": { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 } },
  });
  expect(view().used).toBe(35);
  ledger.configure(key, { ...base, budget: 100e6 });
  expect(view()).toMatchObject({ used: 50, blocked: true });
});

it("reconciles a delayed live BB event without inflating an existing desktop counter", async () => {
  const { ledger, view, record, path } = setup();
  appendFileSync(path, events(now - 5000, 500, "composer", { total: 10_000_500 }));
  await ledger.desktop.refresh();
  expect(view().mac?.desktopTokens).toBe(500);
  record(now - 4800, 500);
  expect(view().mac).toMatchObject({
    desktopTokens: 0,
    bbTokens: 10_000_500,
    matchedTokens: 10_000_500,
  });
  expect(view().tokens).toBe(10_000_500);
});

it("keeps confirmed spending through file loss, rejects links, then drops old activity at reset", async () => {
  const { ledger, view, file, poll, root, native } = setup();
  const path = file("desktop", events(now - 1500, 11e6, "queue"));
  const copied = file("outside", events(now - 1400, 3e6, "queue"), "other");
  const trick = file("symlink", "");
  unlinkSync(trick);
  symlinkSync(copied, trick);
  await ledger.desktop.refresh();
  expect(view().tokens).toBe(21e6);
  unlinkSync(path);
  await ledger.desktop.refresh();
  expect(view()).toMatchObject({ tokens: 21e6, blocked: true, mac: { status: "partial" } });
  const next = end + 60_000;
  const after = file("new", events(end + 5000, 999, "composer", { end: end + week }));
  expect(after.startsWith(root)).toBe(true);
  native.prepare("UPDATE threads SET updated_at=? WHERE id=?").run(next / 1000, "new");
  poll(next, end + week, 1);
  await ledger.desktop.refresh();
  expect(view(next)).toMatchObject({
    tokens: 999,
    blocked: false,
    mac: { bbTokens: 0, desktopTokens: 999 },
  });
});

it("requires a real BB anchor and never forwards Mac usage to a pool", async () => {
  const { ledger, view, file, db } = setup();
  file("desktop", events(now - 1000, 11e6, "composer"));
  db.exec("UPDATE aq_events SET session='mismatch'");
  await ledger.desktop.refresh();
  expect(view()).toMatchObject({
    tokens: 10e6,
    mac: { status: "unavailable", checkedAt: null },
    used: 25,
  });
  expect(() => ledger.configure(key, { ...base, pool: "x" })).toThrow();
  const peer = new Peer(ledger, { read: async () => "", write: async () => {} });
  ledger.set("connection", { url: "https://example.org", device: "dev", member: "me" });
  peer.stage([{ ...view(), policy: { ...base, pool: "x" }, end }]);
  expect(db.prepare("SELECT count(*) n FROM aq_pending").get()).toEqual({ n: 0 });
});

it("uses one stable step identity if an original file is replaced by its fork", async () => {
  const { ledger, view, file } = setup();
  const entry = events(now - 5000, 1e6, "queue");
  const original = file("original", entry);
  await ledger.desktop.refresh();
  expect(view().tokens).toBe(11e6);
  unlinkSync(original);
  file("fork", entry);
  await ledger.desktop.refresh();
  expect(view().tokens).toBe(11e6);
});

it("preserves an observed pause during the split-second gap between provider and native polls", async () => {
  const { ledger, view, file, poll } = setup();
  file("desktop", events(now - 1500, 11e6, "composer"));
  ledger.configure(key, { ...base, autoPause: "observed" });
  await ledger.desktop.refresh();
  const previous = { ...view(), blocked: true };
  poll(now + 1000);
  const intermediate = ledger.windows(now + 1000)[0];
  expect(withInsights(ledger, intermediate, false, previous).blocked).toBe(true);
  ledger.configure(key, { ...base, autoPause: "never" });
  expect(withInsights(ledger, ledger.windows(now + 1000)[0], false, previous).blocked).toBe(false);
});

it("preserves confirmed totals after a failed read and never rebinds a second creator automatically", async () => {
  const { ledger, view, file, root, native } = setup();
  const desk = events(now - 1000, 11e6, "composer");
  file("desktop", desk);
  await ledger.desktop.refresh();
  expect(view().tokens).toBe(21e6);
  native.prepare("UPDATE threads SET creator_account_id=? WHERE id=?").run("alt", "bb-sess");
  file("different", desk, "Codex Desktop", "alt");
  await ledger.desktop.refresh();
  expect(view()).toMatchObject({ tokens: 21e6, blocked: true, mac: { status: "partial" } });
  unlinkSync(join(root, "state_5.sqlite"));
  await ledger.desktop.refresh();
  expect(view()).toMatchObject({ tokens: 21e6, blocked: true, mac: { status: "partial" } });
});
