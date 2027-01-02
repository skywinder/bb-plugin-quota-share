import { Distribution, hermesPlanShare } from "../ui/Distribution.js";
import { distribution, hermesEstimate, panelUsage } from "../distribution.js";
import { planComponents } from "../ui/Compact.js";
import { simplePolicy } from "../ui/Settings.js";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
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
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createFakePluginHost, makeMessageDispatchHookContext } from "@get-bb/plugin-sdk/testing";
import { DEFAULT_POLICY, Ledger, subKey } from "../ledger.js";
import { Guard } from "../guard.js";
import { activityPanel, modelPanel, panelReading, partialHermesReading, withInsights } from "../insights.js";
import { history } from "../history.js";
import { Peer } from "../sync.js";
import type { SharedRecord, SharedWindow } from "../types.js";
// @ts-expect-error The standalone Hub runs as native ESM without TypeScript.
import { Hub } from "../hub/store.mjs";

const cleanup: Array<() => void | Promise<void>> = [];
// Keep the synthetic provider poll and Hub in the same time frame even
// when a slow runner takes longer than the report TTL to finish this file.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: now + 100 });
});
afterEach(async () => {
  vi.useRealTimers();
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
  opts: { model?: string; plan?: string; end?: number; total?: number; turn?: string; meter?: number } = {},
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
          secondary: { window_minutes: 10080, resets_at: (opts.end ?? end) / 1000, used_percent: opts.meter },
        },
      },
    },
  ]
    .map((e) => JSON.stringify(e) + "\n")
    .join("");
}
function setup(idle = false) {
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
      .prepare(
        "INSERT INTO threads(id,creator_account_id,originator,rollout_path,created_at,created_at_ms,updated_at) VALUES(?,?,?,?,?,?,?)",
      )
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
  const path = file("bb-sess", idle ? "" : bb, "bb");
  if (!idle) record(installed + 100, 10e6);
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
  expect(history(ledger, key, "7d", now)).toMatchObject({
    tokens: 10e6,
    sessions: [{ threadId: "thread", tokens: 10e6 }],
  });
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
  expect(guard.paused[0].reason).toContain("BB + Codex outside BB");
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

it.each(["codex-tui", "codex_cli_rs", "codex_exec", "codex_vscode", "codex_work_desktop", "codex_sdk_ts"])(
  "counts %s once per verified step, whether or not it names the trigger",
  async (client) => {
    const { ledger, view, file } = setup();
    file("plain", events(now - 9000, 1e6, null) + events(now - 8000, 1e6, "cli", { total: 2e6 }), client);
    file("other-account", events(now - 7000, 5e6, null), client, "other");
    file("other-plan", events(now - 6000, 5e6, null, { plan: "plus" }), client);
    file("other-period", events(now - 5000, 5e6, null, { end: end - 10000 }), client);
    file("unknown-client", events(now - 4000, 5e6, null), "something-else");
    await ledger.desktop.refresh();
    expect(view()).toMatchObject({
      tokens: 12e6,
      mac: { bbTokens: 10e6, desktopTokens: 2e6, skipped: 2 },
    });
    expect(view().sessions.filter((s) => s.origin === "desktop")[0].title).toBe("Codex outside BB");
  },
);

it("requires a real BB anchor and never forwards Mac usage without explicit consent", async () => {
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

it("only allows explicitly shared Codex Desktop data and prevents in-pool source changes", async () => {
  const { ledger, file, view, db } = setup();
  file("private-desktop", events(now - 1000, 1e6, "composer"));
  await ledger.desktop.refresh();
  const local = view();
  expect(local.tokens).toBe(11e6);
  const policy = { ...base, pool: "test", shareDesktop: true };
  const other = { ...meta, provider: "claude-code" };
  ledger.limits({ ...other, at: now, windows: [{ label: "7d", end, used: 10 }] });
  expect(() => ledger.configure(subKey(other), policy)).toThrow();
  ledger.set("connection", { url: "https://example.org", device: "dev", member: "me" });
  const peer = new Peer(ledger, { read: async () => "", write: async () => {} });
  for (const unapproved of [
    { ...base, pool: "test" },
    { ...policy, shareDesktop: false },
  ]) {
    expect(() => ledger.configure(key, unapproved)).toThrow();
    // Even a stray, precomputed window cannot bypass the queue's consent gate.
    peer.stage([{ ...local, policy: unapproved }]);
  }
  expect(db.prepare("SELECT count(*) n FROM aq_pending").get()).toEqual({ n: 0 });
  ledger.configure(key, policy);
  expect(() => ledger.configure(key, { ...DEFAULT_POLICY, pool: policy.pool })).toThrow();
  expect(ledger.find(key)?.policy).toMatchObject(policy);
  const approved = ledger.windows(now).find((w) => w.subscription === key)!;
  peer.stage([approved]);
  expect(db.prepare("SELECT count(*) n FROM aq_pending").get()).toEqual({ n: 1 });
  ledger.configure(key, { ...base, shareDesktop: false });
  // A queued event or in-flight refresh can still hold a stale approved window.
  peer.stage([approved]);
  expect(db.prepare("SELECT count(*) n FROM aq_pending").get()).toEqual({ n: 0 });
  ledger.configure(key, { ...DEFAULT_POLICY, pool: "other", shareDesktop: false });
  expect(() => ledger.configure(key, { ...policy, pool: "other" })).toThrow();
});

it.each([
  { unit: "tokens", budget: 40e6, primary: 30, secondary: 20 },
  { unit: "weighted", budget: 200, primary: 60, secondary: 10 },
  { unit: "tokens", budget: null, primary: 30, secondary: 5 },
] as const)(
  "shares the Mac union once per model ($unit, budget $budget) and keeps it on disconnect",
  async ({ unit, budget, primary, secondary }) => {
    const { ledger, file, path, root, db } = setup();
    const second = "gpt-6.2-sol";
    appendFileSync(path, events(now - 4000, 2e6, "composer", { total: 12e6 }));
    await ledger.desktop.refresh();
    const snapshot = ledger.list("desktop:");
    expect(snapshot).toHaveLength(1);
    const pool = "test";
    const hub = new Hub(join(root, "hub"));
    cleanup.unshift(() => hub.close());
    hub.plan(pool, {
      me: { cap: 50, devices: { mac: 100 } },
      friend: { cap: 50, devices: { pc: 100 } },
    });
    const friend = hub.join(hub.invite("friend", "pc"));
    let secret: string | null = null;
    const packets: { records: SharedRecord[] }[] = [];
    const peer = new Peer(
      ledger,
      {
        read: async () => secret ?? "",
        write: async (s) => {
          secret = s;
        },
      },
      async (_, route, payload, token) => {
        if (route === "/v1/join") return hub.join((payload as { invite: string }).invite);
        packets.push(structuredClone(payload as { records: SharedRecord[] }));
        return hub.sync(token, payload);
      },
    );
    await peer.join("https://example.org", hub.invite("me", "mac"));
    peer.setReports(true);
    ledger.configure(key, { ...base, pool, shareDesktop: true, unit, budget });
    expect(ledger.list("desktop:")).toEqual(snapshot);
    expect(ledger.windows(now)[0]).toMatchObject({
      tokens: 12e6,
      mac: { bbTokens: 10e6, desktopTokens: 2e6 },
    });
    // A post-join scan must keep running. The fork and the matched BB step must not inflate totals.
    const step = events(now - 2000, 8e6, "composer", { model: second, turn: "private-turn" });
    file("private-desktop", step);
    file("fork", step);
    await ledger.desktop.refresh();
    const live = ledger.windows(now)[0];
    expect(live).toMatchObject({
      tokens: 20e6,
      mac: { matchedTokens: 10e6, desktopTokens: 10e6, duplicates: 1 },
    });
    await peer.sync();
    await peer.sync();
    expect(peer.connection()?.error).toBeNull();
    expect(packets).toHaveLength(2);
    for (const { records } of packets) {
      expect(records).toHaveLength(2);
      expect(records).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ model, tokens: 12e6, used: primary }),
          expect.objectContaining({ model: second, tokens: 8e6, used: secondary }),
        ]),
      );
    }
    const sent = JSON.stringify(packets);
    for (const value of [
      account,
      meta.account,
      key,
      root,
      "sensitive text",
      "private-",
      "bb-sess",
      "thread",
      "Codex Desktop",
      secret!,
      ...live.sessions.map((s) => s.session!),
    ])
      expect(sent).not.toContain(value);
    const shared = hub.sync(friend.token, { records: [] }).windows;
    expect(shared).toHaveLength(1);
    expect(shared[0].members).toContainEqual(
      expect.objectContaining({
        member: "me",
        tokens: 20e6,
        used: budget === null ? null : primary + secondary,
      }),
    );
    if (budget === null) {
      // Unpriced automated reviews count as tokens only, with no effect on the estimate.
      file("guardian", events(now - 1000, 4e6, "guardian_review", { model: "codex-auto-review" }));
      await ledger.desktop.refresh();
      await peer.sync();
      expect(hub.sync(friend.token, { records: [] }).windows[0].members).toContainEqual(
        expect.objectContaining({ member: "me", tokens: 24e6, used: null }),
      );
    }
    expect(ledger.list("mac-auto:")).toEqual([]);
    const last = ledger.windows(now, "me")[0];
    const deliveries = packets.length;
    peer.stage([last]);
    const pending = () => db.prepare("SELECT count(*) n FROM aq_pending").get();
    expect(pending()).toEqual({ n: last.models.length });
    await peer.disconnect();
    expect(pending()).toEqual({ n: 0 });
    expect(secret).toBeNull();
    const offline = ledger.windows(now)[0];
    expect(offline).toMatchObject({
      tokens: last.tokens,
      shared: false,
      policy: { includeDesktop: true, pool: "" },
      mac: last.mac,
    });
    expect(offline.policy.shareDesktop).toBeFalsy();
    await peer.sync();
    expect(packets).toHaveLength(deliveries);
  },
);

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

it("starts a separate shared week on an early provider reset, preserving the profile and BB history", async () => {
  const { ledger, poll, file, record, native, db } = setup();
  file("old-desktop", events(now - 5000, 26e6, "composer"));
  await ledger.desktop.refresh();
  ledger.configure(key, { ...base, shareDesktop: true, pool: "codex", personal: 85 });
  const read = (at: number) => withInsights(ledger, ledger.windows(at)[0]);
  const old = read(now);
  expect(old).toMatchObject({ tokens: 36e6, blocked: false, split: "waiting" });
  const first = now + 5000;
  const reset = first + week;
  file("next-desktop", events(first + 100, 150, "composer", { end: reset }));
  file("outsider", events(first + 120, 900, "composer", { end: reset }), "Codex Desktop", "other");
  native.prepare("UPDATE threads SET updated_at=?").run(first / 1000 + 1);
  poll(first + 500, reset, 0);
  await ledger.desktop.refresh();
  const next = read(first + 500);
  expect(next.id).not.toBe(old.id);
  expect(next).toMatchObject({
    start: first,
    end: reset,
    tokens: 150,
    blocked: false,
    used: null,
    mac: { desktopTokens: 150, bbTokens: 0 },
  });
  record(first + 700, 25);
  poll(first + 1000, reset, 1);
  await ledger.desktop.refresh();
  expect(read(first + 1000)).toMatchObject({
    tokens: 175,
    blocked: false,
    mac: { desktopTokens: 150, bbTokens: 25 },
  });
  expect(db.prepare("SELECT SUM(tokens) tokens FROM aq_events").get()).toEqual({ tokens: 10e6 + 25 });
});

it("separates owner BB+Desktop, guest BB and outside activity, applying a personal BB pause only", async () => {
  const { ledger, root, poll, file } = setup();
  const hub = new Hub(join(root, "test-only"));
  cleanup.unshift(() => hub.close());
  const pool = "codex";
  hub.plan(pool, {
    owner: { cap: 85, devices: { mac: 100 } },
    friend: { cap: 15, devices: { bb: 100 } },
  });
  const peerFor = async (l: Ledger, member: string, device: string) => {
    let secret: string | null = null;
    const p = new Peer(
      l,
      {
        read: async () => secret ?? "",
        write: async (s) => {
          secret = s;
        },
      },
      async (_, route, body, token) => {
        if (route === "/v1/join") return hub.join((body as { invite: string }).invite);
        return hub.sync(token, body);
      },
    );
    await p.join("https://example.org", hub.invite(member, device));
    p.setReports(true);
    return p;
  };
  const p = await peerFor(ledger, "owner", "mac");
  const policy = { ...DEFAULT_POLICY, pool, autoPause: "always" as const, device: 100 };
  const conf = { ...policy, personal: 85, includeDesktop: true, shareDesktop: true };
  ledger.configure(key, conf);
  file("desktop", events(now - 100, 2e6, "composer"));
  poll(now, end, 50);
  await ledger.desktop.refresh();
  await p.sync();
  const render = () => {
    const t = Date.now();
    const w = withInsights(ledger, ledger.windows(t, "owner")[0]);
    const props = { w, now: t, hub: p.connection() };
    const text = renderToStaticMarkup(createElement(Distribution, { panel: panelUsage(props), ...props }))
      .replace(/<[^>]*>/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    return { d: distribution(props), w, text };
  };
  expect(render().d).toMatchObject({ me: 30, others: 20, peers: [] }); // never paired
  const db = new Database(":memory:");
  cleanup.push(() => {
    db.close();
  });
  const guest = new Ledger(db, root);
  const q = await peerFor(guest, "friend", "bb");
  await p.sync();
  expect(render().text).toBe("Me (local) ≈30% of 85% friend Waiting · cap 15% Others ≈20%");
  expect(render().d).toMatchObject({ me: 30, localTokens: 12_000_000, others: 20, peers: [] });
  expect(render().w).toMatchObject({ used: null, personalUsed: null, split: "waiting", blocked: false });
  const usage = (total: number) =>
    guest.limits({
      ...meta,
      planLabel: "Pro",
      at: Date.now(),
      windows: [{ label: "Weekly limit", end: end + 1000, used: total }],
    });
  usage(50);
  guest.configure(key, { ...policy, personal: 15 });
  const add = (id: string, tokens: number) =>
    guest.ingest({
      ...meta,
      id,
      threadId: "guest",
      at: now - 200,
      model,
      input: tokens,
      tokens,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      reasoning: 0,
    });
  add("first", 2e6);
  await q.sync();
  await p.sync();
  expect(render().d).toMatchObject({ me: 30, peers: [{ member: "friend", used: 5 }], others: 15 });
  expect(render().w.localEstimate).toBeUndefined();
  poll(Date.now(), end, 70);
  usage(70);
  await ledger.desktop.refresh();
  await p.sync();
  expect(render().d).toMatchObject({ me: null, others: null, note: "Waiting for matching usage reports" });
  add("second", 4e6);
  await q.sync();
  await p.sync();
  await q.sync();
  const f = withInsights(guest, guest.windows(Date.now(), "friend")[0]);
  expect(f).toMatchObject({ blocked: true, cap: 15, used: 15, tokens: 6e6 });
  const { d, w } = render();
  expect(d).toMatchObject({ me: 30, peers: [{ member: "friend", used: 15 }], others: 25 });
  expect(w).toMatchObject({ blocked: false, tokens: 12e6, mac: { bbTokens: 10e6, desktopTokens: 2e6 } });
  expect(render().text).toBe("Me ≈30% of 85% friend ≈15% of 15% Others ≈25%");
});

async function sharedBands(agent = false, solo = false, idle = false, reset = end) {
  const { ledger, file, poll, path, record, root, native } = setup(idle);
  if (!idle) {
    // The same 10M BB tokens appear in the native log and the ledger.
    const head = readFileSync(path, "utf8").split("\n")[0];
    writeFileSync(path, head + "\n" + events(installed + 100, 10e6, null, { meter: 1, end: reset + 8000 }));
    file("desktop", events(now - 2000, 200000, "composer", { meter: 5, end: reset + 8000 }));
    file("review", events(now - 4000, 2e6, "composer", { meter: 4, model: "codex-auto-review", end: reset }));
    file("open", events(now - 1000, 2e6, "composer", { meter: 6, end: reset }));
  }
  poll(now, reset, 6);
  const hub = new Hub(join(root, "bands"), Date.now, agent ? { HUB_ADMIN: "owner/mac" } : {});
  cleanup.unshift(() => hub.close());
  hub.plan(
    "codex",
    solo
      ? { owner: { cap: 100, devices: { mac: 100 } } }
      : { owner: { cap: 1, devices: { mac: 100 } }, friend: { cap: 99, devices: { bb: 100 } } },
  );
  const friend = solo ? null : hub.join(hub.invite("friend", "bb")).token;
  let secret: string | null = null;
  const packets: unknown[] = [];
  const openPeer = () =>
    new Peer(
      ledger,
      {
        read: async () => secret ?? "",
        write: async (s) => {
          secret = s;
        },
      },
      async (_, route, body, token) => {
        if (route === "/v1/join") return hub.join((body as { invite: string }).invite);
        if (route === "/v1/hermes/invite") return hub.hermes.invite(token, body);
        if (route === "/v1/hermes/revoke") return hub.hermes.revoke(token, body);
        if (route === "/v1/hermes/period") return hub.hermes.period(token, body);
        if (route === "/v1/member") return hub.addMember(token, body);
        packets.push(body);
        return hub.sync(token, body);
      },
    );
  const peer = openPeer();
  await peer.join("https://example.org", hub.invite("owner", "mac"));
  peer.setReports(true);
  ledger.configure(key, { ...base, personal: 1, shareDesktop: true, pool: "codex" });
  await ledger.desktop.refresh();
  await peer.sync();
  const read = (at: number) => withInsights(ledger, ledger.windows(at, "owner")[0]);
  return { ledger, file, poll, path, record, packets, peer, openPeer, hub, friend, read, owner: secret, native };
}

it.each([true, false])(
  "checks excluded BB step identity before using verified bands (same session %s)",
  async (same) => {
    const { ledger, packets, peer, record, path, read } = await sharedBands();
    const at = now - 1300;
    appendFileSync(path, events(at, 1000, null, { meter: 4, plan: "different", total: 10e6 + 1000 }));
    record(at, 1000, same ? "bb-sess" : "other");
    await ledger.desktop.refresh();
    expect(read(now).localEstimate).toBeUndefined();
    ledger.configure(key, { ...read(now).policy, shareCalibrated: true });
    await peer.sync();
    expect(packets.at(-1)).toMatchObject({ reports: [{ points: same ? 1.5 : null, partial: true }] });
  },
);

it.each(["desktop", "review"])(
  "only ignores an unpriced skipped review, not billable gaps (%s)",
  async (kind) => {
    const { ledger, packets, peer, file, read } = await sharedBands();
    file(
      "gap",
      events(now - 700, 1200, "composer", {
        meter: 3,
        plan: "different",
        model: kind === "review" ? "codex-auto-review" : model,
      }),
    );
    ledger.configure(key, { ...read(now).policy, shareCalibrated: true });
    await ledger.desktop.refresh();
    await peer.sync();
    expect(packets.at(-1)).toMatchObject({
      reports: [{ points: kind === "review" ? 1.5 : null, partial: true }],
    });
  },
);

it("keeps a partial local reading during a lagging scan without replacing a live report", async () => {
  const { ledger, packets, peer, poll, path, read, record } = await sharedBands();
  const at = now - 1300;
  appendFileSync(path, events(at, 1000, null, { meter: 4, plan: "other", total: 10e6 + 1000 }));
  record(at, 1000);
  ledger.configure(key, { ...read(now).policy, shareCalibrated: true });
  await ledger.desktop.refresh();
  await peer.sync();
  const old = read(now);
  expect(old.localEstimate).toBe(1.5);
  const count = packets.length;
  poll(now + 1, end, 7);
  const updated = ledger.windows(now + 1, "owner")[0];
  expect(withInsights(ledger, updated, false, old).localEstimate).toBe(1.5);
  const scan = vi.spyOn(ledger.desktop, "refresh").mockResolvedValueOnce(undefined);
  await peer.sync();
  expect(scan).toHaveBeenCalledOnce();
  scan.mockRestore();
  expect(packets).toHaveLength(count);
  await peer.sync();
  expect(packets.at(-1)).toMatchObject({ reports: [{ points: 2.5, meter: 7, partial: true }] });
});

async function withHermes(solo = false, idle = false, reset = end) {
  const fixture = await sharedBands(true, solo, idle, reset);
  const { ledger, peer, hub, owner, read } = fixture;
  const token = "H".repeat(43);
  const { id } = hub.hermes.join({ invite: hub.hermes.invite(owner, { name: "Sky" }).code, token });
  hub.hermes.upload(token, {
    events: [
      {
        id: "1".repeat(64),
        at: now - 1500,
        provider: "openai-codex",
        model,
        kind: "main",
        input: 1e6,
        output: 100,
        reasoning: 50,
        cacheRead: 4,
        cacheWrite: 0,
      },
    ],
  });
  await peer.sync();
  expect(() => peer.bindHermes(id, key)).toThrow();
  ledger.configure(key, { ...read(now).policy, shareCalibrated: true });
  await peer.sync();
  return { ...fixture, id, token };
}

it("uses the acknowledged calibrated percentage even for a one-seat pool", async () => {
  const { peer, id, read } = await withHermes(true);
  peer.bindHermes(id, key);
  await peer.sync();
  const w = read(Date.now());
  expect(w.members).toHaveLength(1);
  expect(w.apps?.hermesTokens).toBe(1000104);
  expect(w.personalUsed).toBeCloseTo(1.62301232);
  expect(w.personalUsed).toBeCloseTo(w.members[0].used!);
  expect(w.blocked).toBe(false);
});

it("keeps the last local app mix during a BB turn without feeding it into dispatch", async () => {
  const { peer, id, record, read, ledger } = await withHermes();
  peer.bindHermes(id, key);
  await peer.sync();
  const prior = read(now);
  record(now + 100, 1000);
  const current = withInsights(ledger, ledger.windows(now + 100, "owner")[0], false, prior);
  expect(current.waitingAlone).toBe(true);
  const panel = panelReading(ledger, current, prior, "owner");
  expect(panel.apps?.hermesTokens).toBe(1000104);
  expect(panel.localEstimate).toBeCloseTo(1.62301232);
  expect(panel.models.reduce((n, m) => n + (m.portion ?? 0), 0)).toBeCloseTo(1.5);
  expect(panel.sessions.reduce((n, s) => n + (s.portion ?? 0), 0)).toBeCloseTo(
    panel.localEstimate! - panel.apps!.hermes!,
  );
  expect(current.personalUsed).toBeNull();
  expect(current.blocked).toBe(false);
  expect(panelReading(ledger, { ...current, stale: true }, prior, "owner").apps).toBeUndefined();
});

it("counts Hermes once before and after a rising meter is scanned, ahead of sync", async () => {
  const { peer, id, ledger, poll, read } = await withHermes();
  peer.bindHermes(id, key);
  await peer.sync();
  const prior = read(now);
  const at = now + 61000;
  const linked = prior.apps!.hermes!;
  expect(linked).toBeCloseTo(0.123);
  poll(at, end, 7);
  const scan = () => withInsights(ledger, ledger.windows(at, "owner")[0], false, prior);
  const check = (w: ReturnType<typeof scan>, local: number) => {
    const props = { w, now: at, hub: peer.connection() };
    const d = distribution(props);
    const parts = planComponents(d.me, w.apps, hermesEstimate(props));
    expect(parts.local).toBeCloseTo(local);
    expect(parts.hermes).toBeCloseTo(linked);
    expect(d.others).toBeCloseTo(7 - local - linked);
    expect(w.personalUsed).toBeNull();
    expect(w.blocked).toBe(false);
  };
  check(scan(), 1.5);
  await ledger.desktop.refresh();
  const current = scan();
  expect(current.localEstimate).toBeCloseTo(2.5);
  expect(current.reportApps).toBeUndefined();
  check(current, 2.5);
});

it("retains interval counters without claiming a zero when only Hermes worked", async () => {
  const { peer, id, read, packets } = await withHermes(false, true);
  peer.bindHermes(id, key);
  await peer.sync();
  expect(read(now).remoteUsage).toMatchObject({ tokens: 1000104, awaitingCalibration: true });
  expect(read(now).remoteUsage?.preview).toBeUndefined();
  expect(packets.at(-1)).toMatchObject({ reports: [{ points: null, partial: true }] });
});

it("keeps verified intervals, a model reference and Hermes when a counter prefix is missing", async () => {
  const { ledger, peer, id, read, file, packets, poll } = await withHermes();
  peer.bindHermes(id, key);
  // The last step is valid, but its cumulative predecessor is unobserved.
  const path = file("prefix", events(now - 3200, 100000, "composer", { total: 700000, meter: 3 }));
  ledger.ingest({
    ...meta, at: now - 1100, id: "gap", threadId: "gap", model: "unknown", incomplete: true,
    tokens: 1000, input: 1000, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0,
  });
  for (let i = 0; i < 2; i++) {
    await ledger.desktop.refresh();
    await peer.sync();
    const w = read(now);
    expect(w.mac).toMatchObject({ status: "partial", counterGaps: 1 });
    expect(w.meterCosts?.size).toBe(0);
    expect(w).toMatchObject({ split: "waiting", incomplete: true, personalUsed: null, blocked: false });
    const panel = panelReading(ledger, w, undefined, "owner");
    expect(panel).toMatchObject({ partialLocal: true, localEstimate: 1.75 });
    expect(w.verifiedCosts?.incomplete.has(3)).toBe(true);
    expect(w.verifiedCosts?.unlocated).toBe(true);
    expect(w.remoteUsage?.preview?.hermes).toBeCloseTo(1.5 * (10 + 0.005 + 0.000002) / 102, 8);
    expect(packets.at(-1)).toMatchObject({ reports: [{
      points: null, partial: true, reference: [{ model, points: 1.75, tokens: 10300000 }],
    }] });
    expect(panelUsage({ w: panel, now: Date.now(), hub: peer.connection() }).d)
      .toMatchObject({ me: 1.75, partialHermes: w.remoteUsage!.preview!.hermes, others: null });
  }
  unlinkSync(path);
  poll(now + 100, end, 6);
  await ledger.desktop.refresh();
  const after = read(now + 100);
  // Rotation preserves historical counters without including the vanished
  // file in a newly verified display subtotal.
  expect(after.meterCosts?.size).toBe(0);
  expect(panelReading(ledger, after, undefined, "owner").localEstimate).toBeCloseTo(1.5);
});

it("prices Hermes independently from completed Mac intervals without modifying the submitted amounts", async () => {
  const { ledger, peer, id, read, file, packets, hub, token, native } = await withHermes();
  peer.bindHermes(id, key);
  // BB wrote a row in the parent session. The native step belongs to a
  // delegated run. Neither the session nor its price may be guessed.
  ledger.ingest({
    ...meta, id: "missing-model", threadId: "thread", session: hash("bb-sess"),
    at: now - 1100, model: "unknown", tokens: 80000, input: 80000, output: 0,
    cacheRead: 0, cacheWrite: 0, reasoning: 0,
  });
  file("unmatched", events(now - 1100, 80000, null, { meter: 3 }), "bb");
  native.exec("ALTER TABLE threads ADD COLUMN source TEXT");
  native.prepare("UPDATE threads SET source=? WHERE id='unmatched'")
    .run(JSON.stringify({ subagent: { thread_spawn: { parent_thread_id: "bb-sess" } } }));
  await ledger.desktop.refresh();
  await peer.sync();
  const panel = () => panelReading(ledger, read(now), undefined, "owner");
  const w = panel();
  expect(w).toMatchObject({
    split: "waiting", partialLocal: true, localEstimate: 1.5, used: null, personalUsed: null, blocked: false,
    remoteUsage: { awaitingCalibration: true, preview: { at: now, total: 6, local: 1.5 } },
  });
  // Same weighted cost as the full calculation. Exclude the open interval,
  // the unknown model and the unmatched step from the denominator.
  const preview = w.remoteUsage!.preview!;
  expect(w.sessions.find((s) => s.model === "unknown")?.portion).toBeUndefined();
  expect(w.mac?.skipped).toBeGreaterThan(0);
  expect(preview.hermes).toBeCloseTo(1.5 * (10 + 0.005 + 0.000002) / 102, 8);
  expect(w.remoteUsage?.estimate).toBeUndefined();
  expect(packets.at(-1)).toMatchObject({ reports: [{ points: null, partial: true }] });
  expect(JSON.stringify(packets)).not.toMatch(/"preview"|"partialHermes"|"remoteUsage"/);
  const current = { w, now: Date.now(), hub: peer.connection() };
  const panelView = panelUsage(current);
  expect(panelView.d).toMatchObject({ me: 1.5, partialHermes: preview.hermes, others: null });
  expect(hermesPlanShare(panelView)).toBe(preview.hermes);
  const delayed = (ms: number) => ({ ...w.remoteUsage!, preview: { ...preview, at: now - ms } });
  expect(panelUsage({ ...current, w: { ...w, remoteUsage: delayed(121000) } }).d.partialHermes).toBeUndefined();
  expect(hermesEstimate(current)).toBeUndefined();
  for (const update of [
    { start: w.start + 1 }, { total: 7 }, { asOf: now - 1 }, { stale: true }, { localEstimate: 1.6 }, { partialLocal: false },
    { deviceShare: 50 }, { apps: { bb: 1, desktop: 0.5 } }, { remoteUsage: { ...w.remoteUsage!, unpriced: true } },
  ]) expect(panelUsage({ ...current, w: { ...w, ...update } }).d).not.toHaveProperty("partialHermes");
  for (const update of [
    { admin: false }, { hermesQuota: undefined }, { error: "offline" }, { hermesUnavailable: true },
    { reportsEnabled: false }, { reachable: false }, { hermes: [] }, { lastSync: now - 121000 },
  ])
    expect(panelUsage({ ...current, hub: { ...current.hub!, ...update } }).d).not.toHaveProperty("partialHermes");
  expect(panelUsage({ ...current, now: now + 121000 }).d).not.toHaveProperty("partialHermes");
  hub.hermes.upload(token, { events: [{
    id: "4".repeat(64), provider: "openai-codex", model, kind: "main", at: now - 50,
    input: 1000000, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0,
  }] });
  await peer.sync();
  expect(panel().remoteUsage!.preview!.hermes).toBeGreaterThan(preview.hermes);
  expect(packets.at(-1)).toMatchObject({ reports: [{ points: null }] });
  hub.hermes.upload(token, { events: [{
    id: "5".repeat(64), provider: "openai-codex", model: "unpriced", kind: "main", at: now - 10,
    input: 20000, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0,
  }] });
  await peer.sync();
  expect(panel().remoteUsage).toMatchObject({ unpriced: true, awaitingCalibration: true });
  expect(panel().remoteUsage?.preview).toBeUndefined();
  peer.bindHermes(id, null);
  expect(panel().remoteUsage).toBeUndefined();
});

it("still reads the Hermes period when a delegated BB step is withheld from the upload", async () => {
  const { ledger, peer, id, read, packets } = await withHermes();
  peer.bindHermes(id, key);
  ledger.ingest({
    ...meta, id: "held", threadId: "thread", session: "child-" + hash("bb-sess"),
    at: now - 1100, model: "unknown", tokens: 80000, input: 80000, output: 0,
    cacheRead: 0, cacheWrite: 0, reasoning: 0,
  });
  await ledger.desktop.refresh();
  await peer.sync();
  const w = panelReading(ledger, read(now), undefined, "owner");
  const packet = packets.at(-1) as { records: SharedRecord[] };
  expect(packet.records.reduce((n, r) => n + r.tokens, 0)).toBe(w.tokens - 80000);
  expect(packet).toMatchObject({ reports: [{ points: null, partial: true }] });
  expect(JSON.stringify(packet)).not.toMatch(/"preview"|"partialHermes"|"remoteUsage"/);
  expect(w).toMatchObject({ partialLocal: true, personalUsed: null, used: null, blocked: false });
  expect(w.remoteUsage).toMatchObject({ awaitingCalibration: true, preview: { at: now, total: 6 } });
  const { d } = panelUsage({ w, now: Date.now(), hub: peer.connection() });
  expect(d.partialHermes).toBeGreaterThan(0);
  expect(d.hermesEstimate).toBeUndefined();
});

it("refreshes the Hermes preview after a new session starts with a missing prefix and no plan", async () => {
  const { ledger, file, native, peer, id, packets, read, hub, token } = await withHermes();
  peer.bindHermes(id, key);
  // The cumulative counter starts ahead of the first visible step.
  // Its reset matches, but there is no plan, so the step cannot be priced.
  file("no-plan", events(now - 500, 100, null, { total: 400, plan: "", meter: 6 }), "bb");
  native.prepare("UPDATE threads SET created_at_ms=? WHERE id='no-plan'").run(now - 1600);
  ledger.ingest({
    ...meta, at: now - 1100, id: "unknown-step", threadId: "gap", model: "unknown", incomplete: true,
    tokens: 1000, input: 1000, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0,
  });
  const sample = async () => {
    await ledger.desktop.refresh();
    await peer.sync();
    const w = panelReading(ledger, read(now), undefined, "owner");
    expect(w.mac).toMatchObject({ status: "partial", counterGaps: 1 });
    expect(w.remoteUsage).toMatchObject({ awaitingCalibration: true, unpriced: false });
    expect(w.localEstimate).toBeCloseTo(1.5);
    expect(w.personalUsed).toBeNull();
    expect(w.blocked).toBe(false);
    expect(packets.at(-1)).toMatchObject({ reports: [{ points: null, partial: true }] });
    expect(JSON.stringify(packets.at(-1))).not.toMatch(/"preview"|"partialHermes"|"remoteUsage"/);
    const { d } = panelUsage({ w, now: Date.now(), hub: peer.connection() });
    expect(d.partialHermes).toBe(w.remoteUsage!.preview?.hermes);
    expect(d.hermesEstimate).toBeUndefined();
    return d.partialHermes;
  };
  const first = await sample();
  expect(first).toBeCloseTo(1.5 * (10 + 0.005 + 0.000002) / 102, 8);
  hub.hermes.upload(token, { events: [{
    id: "7".repeat(64), provider: "openai-codex", model, kind: "main", at: now - 100,
    input: 1000000, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0,
  }] });
  expect(await sample()).toBeCloseTo(first! + 1.5 * 10 / 102, 8);
});

it("excludes incomplete and open bands from the Hermes sample and never guesses a zero", async () => {
  const { peer, read, id } = await withHermes();
  peer.bindHermes(id, key);
  await peer.sync();
  const w = read(now);
  expect(w.remoteUsage?.estimate).toBeGreaterThan(0);
  expect(w.remoteUsage?.preview).toBeUndefined();
  const sample = (...bands: number[]) => ({
    ...w, verifiedCosts: { ...w.verifiedCosts!, incomplete: new Set(bands) },
  });
  expect(partialHermesReading(sample(1), "Pro", 1)?.hermes).toBeCloseTo(0.25);
  expect(partialHermesReading(sample(1), "Pro", 1)?.byPlan).toBe(true);
  expect(partialHermesReading(sample(), "Pro", 1)?.byPlan).toBeUndefined();
  expect(partialHermesReading(sample(1, 5), "Pro", 1)).toBeUndefined();
  expect(partialHermesReading(sample(), "Pro", 0)).toBeUndefined();
  expect(partialHermesReading(sample(), "Pro", 1e6)).toBeUndefined();
  expect(partialHermesReading({ ...w, verifiedCosts: undefined }, "Pro", 1)).toBeUndefined();
});

it("keeps priced amounts and identifies an unpriced Hermes model", async () => {
  const { peer, id, token, hub, read, packets, owner } = await withHermes(true);
  hub.hermes.upload(token, {
    events: [
      {
        id: "2".repeat(64),
        at: now - 1000,
        provider: "openai-codex",
        model: "unpriced",
        kind: "main",
        input: 66,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        reasoning: 0,
      },
    ],
  });
  peer.bindHermes(id, key);
  await peer.sync();
  expect(read(now).remoteUsage).toMatchObject({ tokens: 1000170, unpriced: true });
  // A partial estimate cannot safely transfer the owner's allowance to a
  // new member. It must not freeze the owner's own explicit cap edits.
  const members = () => hub.usage(["codex", "Weekly limit", end], Date.now()).members;
  hub.setQuota(owner, { pool: "codex", caps: { owner: 90 } });
  expect(members()).toMatchObject([{ member: "owner", cap: 90 }]);
  hub.addMember(owner, { name: "New", cap: 15, pools: ["codex"] });
  expect(members()).toMatchObject([{ member: "owner", cap: 90 }]);
  expect(read(Date.now()).personalUsed).toBeCloseTo(1.62301232);
  expect(packets.at(-1)).toMatchObject({ reports: [{ points: expect.closeTo(1.623), partial: true }] });
});

it("does not move accrued spend to Others on revocation or drop it for a sync", async () => {
  const { peer, id, read, packets, hub, friend } = await withHermes();
  const { records, reports } = packets.at(-1) as { records: SharedRecord[]; reports: object[] };
  hub.sync(friend, {
    records: [{ ...records[0], tokens: 100, used: 1 }],
    reports: [{ ...reports[0], tokens: 100, points: 1 }],
  });
  peer.bindHermes(id, key);
  await peer.sync();
  await peer.revokeHermes(id);
  for (let i = 0; i < 2; i++) {
    expect(peer.connection()?.hermesUnavailable).toBe(false);
    expect(read(Date.now()).personalUsed).toBeCloseTo(1.62301232);
    expect(read(Date.now()).split).toBe("weighted");
    await peer.sync();
  }
  peer.bindHermes(id, null);
  await peer.sync();
  expect(read(Date.now()).personalUsed).toBeCloseTo(1.5);
});

it("invalidates the previous agent's saved share during a missing peer report", async () => {
  const { peer, id, owner, packets, hub, friend, ledger } = await withHermes();
  const { records, reports } = packets.at(-1) as { records: SharedRecord[]; reports: object[] };
  const other = hub.hermes.join({
    invite: hub.hermes.invite(owner, { name: "Other" }).code,
    token: "J".repeat(43),
  });
  hub.sync(friend, {
    records: [{ ...records[0], tokens: 100, used: 1 }],
    reports: [{ ...reports[0], tokens: 100, points: 1 }],
  });
  peer.bindHermes(id, key);
  await peer.sync();
  const stored = () => ledger.list<import("../types.js").SharedWindow>("hubwin:")[0];
  expect(stored().savedSplit?.apps?.hermesTokens).toBe(1000104);
  hub.sync(friend, { records: [{ ...records[0], seq: 999999, tokens: 200, used: null }] });
  peer.bindHermes(id, null);
  expect(stored().savedSplit).toBeUndefined();
  await peer.sync();
  peer.bindHermes(other.id, key);
  await peer.sync();
  expect(stored().apps?.hermesTokens).toBe(0);
  expect(stored().savedSplit).toBeUndefined();
});

it("returns an issued invite while the Mac scan defers the roster", async () => {
  const { poll, peer, ledger } = await withHermes();
  poll(now + 1, end, 7);
  const scan = vi.spyOn(ledger.desktop, "refresh").mockResolvedValueOnce(undefined);
  const before = peer.connection()?.lastSync;
  const pending = await peer.inviteHermes("Other");
  expect(pending.lastSync).toBe(before);
  expect(pending.code).toHaveLength(43);
  expect(peer.connection()?.hermes?.some((h) => h.name === "Other")).toBe(false);
  scan.mockRestore();
  await peer.sync();
  expect(peer.connection()?.hermes?.some((h) => h.name === "Other")).toBe(true);
});

it("counts bound Codex Hermes usage once and leaves the BB and app estimates intact", async () => {
  const { packets, peer, hub, friend, id, read } = await withHermes();
  const { records, reports } = packets.at(-1) as { records: SharedRecord[]; reports: object[] };
  hub.sync(friend, {
    records: [{ ...records[0], tokens: 100, used: 1 }],
    reports: [{ ...reports[0], tokens: 100, points: 1 }],
  });
  await peer.sync();
  const before = read(Date.now());
  expect(before.personalUsed).toBeCloseTo(1.5);
  peer.bindHermes(id, key);
  await peer.sync();
  await peer.sync();
  const after = read(Date.now());
  expect(after.apps?.hermesTokens).toBe(1000104);
  expect(after.apps?.hermes).toBeGreaterThan(0);
  expect(after.personalUsed).toBeCloseTo(1.5 + after.apps!.hermes!);
  expect(after.mac!.bbUsed).toBeCloseTo(before.mac!.bbUsed!);
  expect(after.mac!.desktopUsed).toBeCloseTo(before.mac!.desktopUsed!);
  expect(after.blocked).toBe(false);
  expect(distribution({ w: after, now: Date.now(), hub: peer.connection() }).others).toBeCloseTo(
    3.5 - after.apps!.hermes!,
  );
  expect(JSON.stringify(packets)).not.toContain(id);
  expect(JSON.stringify(packets)).not.toMatch(/hermes|Sky/i);
  peer.bindHermes(id, null);
  await peer.sync();
  expect(read(Date.now()).personalUsed).toBeCloseTo(1.5);
});

it("shares only the opted-in percentage, preserves the remainder and prevents a calibrated pause", async () => {
  const { ledger, packets, peer, hub, friend, read } = await sharedBands();
  const w = read(now);
  ledger.configure(key, { ...w.policy, shareCalibrated: true });
  await peer.sync();
  expect(packets.at(-1)).toMatchObject({ reports: [{ points: 1.5, meter: 6, partial: false }] });
  expect(JSON.stringify(packets)).not.toMatch(/meterCosts|localEstimate|entries|shareCalibrated/);
  const { records, reports } = packets.at(-1) as { records: SharedRecord[]; reports: object[] };
  expect(records.reduce((sum, r) => sum + r.used!, 0)).toBeCloseTo(1.5);
  const other = hub.sync(friend, {
    records: [{ ...records[0], tokens: 100, used: 1 }],
    reports: [{ ...reports[0], tokens: 100, points: 1, partial: false }],
  });
  await peer.sync();
  const at = Date.now();
  const current = read(at);
  expect(current).toMatchObject({ split: "weighted", personalUsed: 1.5, blocked: false });
  const aligned = ledger.windows(at, "owner")[0];
  expect(withInsights(ledger, aligned, false, { ...current, blocked: true }).blocked).toBe(true);
  // A user who opts into rough pauses on raw estimates keeps that choice.
  expect(withInsights(ledger, { ...aligned, split: "partial", policy: w.policy }).blocked).toBe(true);
  expect(current.members.map((m) => m.used)).toEqual(
    other.windows[0].members.map((m: { used: number }) => m.used),
  );
  expect(distribution({ w: current, now: at, hub: peer.connection() })).toMatchObject({
    me: 1.5,
    peers: [{ used: 1 }],
    others: 3.5,
  });
  ledger.configure(key, w.policy);
  await peer.sync();
  expect(packets.at(-1)).toMatchObject({ reports: [{ points: 30.5 }] });
  expect(read(now).personalUsed).toBeNull();
  ledger.configure(key, { ...w.policy, shareCalibrated: true });
  await peer.disconnect();
  expect(ledger.find(key)?.policy.shareCalibrated).toBeUndefined();
});

it("bounds local usage by the recorded Codex bands and never uploads or enforces the fallback", async () => {
  const { ledger, file, poll, path, record, packets, peer, read } = await sharedBands();
  const w = read(now);
  // 1 point in the busy band, 0.5 in the light band, no carry into the gaps.
  expect(w).toMatchObject({
    split: "waiting",
    localEstimate: 1.5,
    personalUsed: null,
    used: null,
    blocked: false,
    warning: false,
  });
  expect(distribution({ w, now, hub: peer.connection() })).toMatchObject({ me: 1.5, others: 4.5 });
  expect(distribution({ w, now: now + 181000, hub: peer.connection() }).me).toBeNull();
  record(now + 100, 1000);
  expect(read(now + 100).localEstimate).toBe(1.5);
  await peer.sync();
  expect(JSON.stringify(packets)).not.toMatch(/meterCosts|localEstimate/);
  expect(packets[0]).toMatchObject({ reports: [{ points: 30.5, meter: 6 }] });
  poll(now + 60000, end, 6);
  const next = ledger.windows(now + 60000, "owner")[0];
  expect(withInsights(ledger, next, false, w)).toMatchObject({
    localEstimate: 1.5,
    blocked: false,
    used: null,
  });
  const rising = withInsights(ledger, { ...next, total: 7 }, false, w);
  expect(rising).toMatchObject({ localEstimate: 1.5, blocked: false, used: null });
  expect(distribution({ w: rising, now: now + 60000, hub: peer.connection() })).toMatchObject({
    me: 1.5,
    others: 5.5,
  });
  expect(withInsights(ledger, { ...next, total: 5 }, false, w).localEstimate).toBeUndefined();
  expect(withInsights(ledger, { ...next, asOf: now + 180000 }, false, w).localEstimate).toBeUndefined();
  appendFileSync(path, events(now + 100, 1000, null, { meter: 7, total: 10e6 + 1000 }));
  poll(now + 61000, end, 7);
  await ledger.desktop.refresh();
  expect(read(now + 61000).localEstimate).toBe(2.5);
  file("no-meter", events(now - 600, 1000, "composer"));
  await ledger.desktop.refresh();
  expect(read(now + 61000).localEstimate).toBeUndefined();
  expect(read(end + 1).localEstimate).toBeUndefined();
});

it("matches native reset drift in either direction but not another window", async () => {
  const { ledger, file, view } = setup();
  file("early", events(now - 1200, 100, "composer", { end: end - 8000 }));
  file("late", events(now - 1000, 200, "composer", { end: end + 8000 }));
  file("outside", events(now - 800, 400, "composer", { end: end + 10000 }));
  file("before-start", events(end - week + 1000, 800, "composer", { end: end + 8000 }));
  await ledger.desktop.refresh();
  expect(view()).toMatchObject({ mac: { desktopTokens: 300, skipped: 2, matchedTokens: 10e6 } });
});

it("does not flag a deferred Codex scan as a failure for a second shared plan", async () => {
  const { ledger, peer, hub, poll, read, packets } = await sharedBands();
  ledger.configure(key, { ...read(now).policy, shareCalibrated: true });
  hub.plan("other", { owner: { cap: 100, devices: { mac: 100 } } });
  const second = { provider: "claude-code", account: "second", host: "local" };
  ledger.limits({ ...second, at: now, windows: [{ label: "7d", end, used: 0 }] });
  ledger.configure(subKey(second), { ...DEFAULT_POLICY, pool: "other" });
  poll(now + 1, end, 7);
  const scan = vi.spyOn(ledger.desktop, "refresh").mockResolvedValueOnce(undefined);
  await peer.sync();
  scan.mockRestore();
  expect(packets.at(-1)).toMatchObject({ records: [{ pool: "other" }] });
  expect(peer.connection()?.error).toBeNull();
});

it("keeps the dated solo split through a failed period request, then recovers", async () => {
  const { ledger, peer, id, read, hub } = await withHermes(true);
  peer.bindHermes(id, key);
  await peer.sync();
  const before = read(Date.now());
  const request = vi.spyOn(hub.hermes, "period").mockImplementationOnce(() => {
    throw Error("offline");
  });
  await peer.sync();
  expect(peer.connection()?.hermesUnavailable).toBe(true);
  const next = read(Date.now());
  expect(next.personalUsed).toBeNull();
  expect(next.split).toBe("waiting");
  const saved = ledger.list<import("../types.js").SharedWindow>("hubwin:")[0].savedSplit;
  expect(saved?.shares[0]).toBeCloseTo(before.personalUsed!);
  expect(saved?.apps).toEqual(before.apps);
  request.mockRestore();
  await peer.sync();
  expect(read(Date.now()).personalUsed).toBeCloseTo(before.personalUsed!);
});

it.each([
  { link: false, meter: 6, eligible: true },
  { link: true, meter: 0, eligible: true },
  { link: true, meter: 6, eligible: false },
])(
  "checks a zero local counter before admission (linked agent: $link, plan: $meter%)",
  async ({ link, meter, eligible }) => {
    const { ledger, peer, owner, hub, packets, poll } = await withHermes(true, true);
    if (meter === 0) {
      poll(now + 1, end, meter);
      await ledger.desktop.refresh();
    }
    const empty = hub.hermes.join({
      invite: hub.hermes.invite(owner, { name: "Idle" }).code,
      token: "K".repeat(43),
    });
    hub.hermes.upload("K".repeat(43), { events: [] });
    await peer.sync();
    if (link) peer.bindHermes(empty.id, key);
    const append = ledger.desktop.append.bind(ledger.desktop);
    vi.spyOn(ledger.desktop, "append").mockImplementation((...args) => ({
      ...append(...args)!,
      status: "ready",
      checkedAt: meter === 0 ? now + 1 : now,
    }));
    await peer.sync();
    expect(packets.at(-1)).toMatchObject({
      records: [{ tokens: 0, used: eligible ? 0 : null }],
      reports: [{ meter, partial: !eligible }],
    });
    if (!eligible) expect(packets.at(-1)).toMatchObject({ reports: [{ points: null }] });
    const before = hub.usage(["codex", "Weekly limit", end], Date.now()).members;
    expect(before).toMatchObject([{ member: "owner", used: eligible ? 0 : null }]);
    const { member } = hub.addMember(owner, { name: "New", cap: 98, pools: ["codex"] });
    const members = hub.usage(["codex", "Weekly limit", end], Date.now()).members;
    expect(members.some((m: { member: string }) => m.member === member)).toBe(eligible);
    expect(members.find((m: { member: string }) => m.member === "owner").cap).toBe(eligible ? 2 : 100);
  },
);

it.each(["zero", "new poll", "offline", "deferred", "outdated", "no receipt", "changed in flight"])(
  "requires an acknowledged linked period before transferring a solo quota (%s)",
  async (state) => {
    const { ledger, peer, owner, hub, poll, packets } = await withHermes(true, true);
    const token = "J".repeat(43);
    const { id } = hub.hermes.join({ invite: hub.hermes.invite(owner, { name: "Idle" }).code, token });
    hub.hermes.upload(token, { events: [] });
    await peer.sync();
    peer.bindHermes(id, key);
    let checkedAt = now + 1;
    poll(checkedAt, end, 0);
    const append = ledger.desktop.append.bind(ledger.desktop);
    vi.spyOn(ledger.desktop, "append").mockImplementation((...args) => {
      const local = append(...args);
      return local && { ...local, status: "ready", checkedAt };
    });
    await peer.sync();
    const members = () => hub.usage(["codex", "Weekly limit", end], Date.now()).members;
    expect(members()).toMatchObject([{ member: "owner", cap: 100, used: 0 }]);
    expect(ledger.list<SharedWindow>("hubwin:")[0].remoteUsage?.memberZeroConfirmed).toBe(true);
    const add = vi.spyOn(hub, "addMember");
    const advance = () => {
      poll(now + 2, end, 6);
      if (state !== "deferred") checkedAt = now + 2;
    };
    if (state !== "zero" && state !== "changed in flight") advance();
    if (state === "deferred") {
      // Success in another pool is not a receipt for this one.
      const other = { provider: "claude-code", account: "second", host: "local" };
      hub.plan("other", { owner: { cap: 100, devices: { mac: 100 } } });
      ledger.limits({ ...other, at: now, windows: [{ label: "7d", end, used: 0 }] });
      ledger.configure(subKey(other), { ...DEFAULT_POLICY, pool: "other" });
      vi.spyOn(ledger.desktop, "refresh").mockResolvedValueOnce(undefined);
    }
    if (state === "outdated") ledger.set("seq", 0);
    const sync = hub.sync.bind(hub);
    vi.spyOn(hub, "sync").mockImplementationOnce((...args: unknown[]) => {
      if (state === "offline") throw Error("offline");
      const result = sync(...args);
      if (state === "no receipt") delete result.receipt;
      if (state === "changed in flight") advance();
      return result;
    });
    const action = peer.addPerson("New", 98, ["codex"]);
    if (state === "zero" || state === "new poll") {
      await action;
      expect(add).toHaveBeenCalledOnce();
      expect(packets.at(-1)).toMatchObject({
        records: [{ used: state === "zero" ? 0 : null }],
        reports: [{ meter: state === "zero" ? 0 : 6 }],
      });
    } else {
      await expect(action).rejects.toThrow(/Refresh/);
      expect(add).not.toHaveBeenCalled();
      if (state === "deferred") {
        expect(packets.at(-1)).toMatchObject({ records: [{ pool: "other" }] });
        expect(peer.connection()?.receipt?.accepted).toBe(1);
      }
      if (state === "outdated") expect(peer.connection()?.receipt?.outdated).toBe(1);
    }
    const current = members();
    expect(current).toHaveLength(state === "zero" ? 2 : 1);
    expect(current.find((m: { member: string }) => m.member === "owner").cap).toBe(
      state === "zero" ? 2 : 100,
    );
  },
);

it.each([
  "legacy",
  "cleared",
  "legacy cleared",
  "missing",
  "lost reply",
  "rollback",
  "rollback lost reply",
  "rollback replay",
])(
  "protects a hidden rolling period after a reset shift (%s)",
  async (cache) => {
    const { ledger, peer: firstPeer, openPeer, owner, hub, poll, read } = await withHermes(true, true);
    let peer = firstPeer;
    const token = "J".repeat(43);
    const { id } = hub.hermes.join({ invite: hub.hermes.invite(owner, { name: "Idle" }).code, token });
    hub.hermes.upload(token, { events: [] });
    await peer.sync();
    peer.bindHermes(id, key);
    let checkedAt = now + 1;
    const append = ledger.desktop.append.bind(ledger.desktop);
    vi.spyOn(ledger.desktop, "append").mockImplementation((...args) => {
      const local = append(...args);
      return local && { ...local, status: "ready", checkedAt };
    });
    // The provider poll predates the Hub upload. The old reading ages out
    // of /sync before its counters age out of /member.
    poll(checkedAt, end, 0);
    hub.now = () => now + 120001;
    const prior = peer.connection()!;
    const checkpoint = ledger.get<{ at: number; seq: number }>("admissionCheckpoint");
    if (cache === "lost reply") {
      const upload = hub.sync.bind(hub);
      vi.spyOn(hub, "sync").mockImplementationOnce((...args: unknown[]) => {
        upload(...args);
        throw Error("response lost");
      });
    }
    await peer.sync();
    if (cache.startsWith("rollback")) {
      // 0.11.13 advances the queue sequence but copies unknown connection
      // fields verbatim. Losing the reply also leaves lastSync unchanged.
      const lost = cache === "rollback lost reply";
      ledger.set("connection", {
        ...prior,
        lastSync: lost ? prior.lastSync : prior.lastSync! + 1,
      });
      // Also check a repeated packet where only the sync time changed.
      ledger.set(
        "admissionCheckpoint",
        cache === "rollback replay" ? { ...checkpoint, seq: ledger.get("seq") } : checkpoint,
      );
      ledger.forgetPool("codex");
      peer = openPeer();
    } else if (cache === "lost reply") {
      expect(peer.connection()?.error).toBeTruthy();
      ledger.forgetPool("codex");
      expect(ledger.get("admissionBarrier")).toBe("pending");
      peer = openPeer();
    } else if (cache !== "cleared") {
      // 0.11.13 kept the allocation, without the short list of recent keys.
      const { recentAllocations, ...legacy } = peer.connection()!;
      ledger.set("connection", legacy);
    }
    if (cache === "legacy cleared") {
      ledger.configure(key, { ...simplePolicy(read(now).policy), shareCalibrated: true }, true);
      expect(ledger.list("hubwin:")).toHaveLength(0);
    } else if (cache === "cleared" || cache === "missing") {
      // A policy edit can invalidate local allocations while the Hub still
      // has a fresh counter. It must not also erase the transfer check.
      ledger.forgetPool("codex");
      peer = openPeer();
    }
    const old = ["codex", "Weekly limit", end];
    const moved = end + 60000;
    checkedAt = now + 60002;
    const clock = vi.spyOn(Date, "now").mockReturnValue(checkedAt);
    cleanup.push(() => {
      clock.mockRestore();
    });
    poll(checkedAt, moved, 6);
    hub.now = () => now + 180002;
    await peer.sync();
    const visible = () => hub.snapshot("owner", "mac", hub.now()).windows;
    expect(visible()).toMatchObject([{ end: moved, meter: 6, members: [{ used: null }] }]);
    expect(hub.spent(old, "owner")).toBe(0);
    const add = vi.spyOn(hub, "addMember");
    await expect(peer.addPerson("New", 98, ["codex"])).rejects.toThrow(/Refresh/);
    expect(add).not.toHaveBeenCalled();
    hub.now = () => now + 240002;
    expect(hub.spent(old, "owner")).toBeNull();
    if (cache !== "cleared") {
      // Without a continuous receipt history, allow a full two minutes
      // after the first known later Hub time, including the boundary.
      checkedAt = now + 120003;
      clock.mockReturnValue(checkedAt);
      poll(checkedAt, moved, 6);
      peer = openPeer();
      hub.now = () => now + 300002;
      await expect(peer.addPerson("New", 98, ["codex"])).rejects.toThrow(/Refresh/);
      expect(add).not.toHaveBeenCalled();
      hub.now = () => now + 300003;
    }
    await peer.addPerson("New", 98, ["codex"]);
    expect(add).toHaveBeenCalledOnce();
    for (const reset of [end, moved]) {
      expect(hub.usage(["codex", "Weekly limit", reset], hub.now()).members).toMatchObject([
        { member: "owner", cap: 100 },
      ]);
    }
  },
);

it("accepts current budget counters alongside a linked automatic report", async () => {
  const { ledger, peer, hub, id, read } = await withHermes(true);
  ledger.limits({
    ...meta,
    planLabel: "Pro",
    at: now,
    windows: [
      { label: "Weekly limit", used: 6, end },
      { label: "5h", used: 6, end },
    ],
  });
  const short = ledger.windows(now).find((w) => w.label === "5h")!;
  ledger.configure(key, { ...read(now).policy, budgets: { [short.budgetKey!]: 1e9 } });
  peer.bindHermes(id, key);
  await peer.addPerson("New", 10, ["codex"]);
  for (const label of ["Weekly limit", "5h · T1000000000"]) {
    const current = hub.usage(["codex", label, end], Date.now()).members;
    expect(current).toHaveLength(2);
    expect(current.find((m: { member: string }) => m.member === "owner").cap).toBe(90);
  }
});

it.each([120000, 120001])(
  "lets a superseded budget expire on the Hub before a quota transfer (%i ms)",
  async (age) => {
    const { ledger, peer, hub, id, read } = await withHermes(true);
    // The Hub keeps the old budget allocation until the weekly reset.
    // Its own clock determines when it stops treating the counters as fresh.
    hub.now = () => now;
    ledger.configure(key, { ...read(now).policy, budget: 1e9, unit: "tokens" });
    await peer.sync();
    const old = ["codex", "Weekly limit · T1000000000", end];
    expect(hub.spent(old, "owner")).toBeCloseTo(1.42);
    const simple = simplePolicy(read(now).policy);
    ledger.configure(key, simple, true);
    ledger.configure(key, { ...simple, shareCalibrated: true });
    peer.bindHermes(id, key);
    hub.now = () => now + age;
    const add = vi.spyOn(hub, "addMember");
    const action = peer.addPerson("New", 10, ["codex"]);
    if (age === 120000) {
      await expect(action).rejects.toThrow(/Refresh/);
      expect(hub.spent(old, "owner")).not.toBeNull();
      expect(add).not.toHaveBeenCalled();
    } else {
      await action;
      expect(add).toHaveBeenCalledOnce();
      expect(hub.spent(old, "owner")).toBeNull();
      expect(hub.usage(["codex", "Weekly limit", end], hub.now()).members).toHaveLength(2);
    }
    expect(hub.usage(old, hub.now()).members).toMatchObject([{ member: "owner", cap: 100 }]);
  },
);

it("does not arm a BB hold from a large calibrated Hermes share, even across unlink", async () => {
  const { ledger, peer, hub, friend, packets, token, id, poll, read } = await withHermes();
  poll(now + 1, end, 60);
  await ledger.desktop.refresh();
  await peer.sync();
  const { records, reports } = packets.at(-1) as {
    records: SharedRecord[];
    reports: object[];
  };
  hub.sync(friend, {
    records: [{ ...records[0], tokens: 100, used: 1 }],
    reports: [{ ...reports[0], tokens: 100, points: 1 }],
  });
  hub.hermes.upload(token, {
    events: [
      {
        id: "3".repeat(64),
        at: now - 900,
        provider: "openai-codex",
        model,
        kind: "main",
        input: 180e6,
        output: 0,
        reasoning: 0,
        cacheRead: 0,
        cacheWrite: 0,
      },
    ],
  });
  peer.bindHermes(id, key);
  await peer.sync();
  const combined = read(now + 1);
  expect(combined.apps!.hermes).toBeGreaterThan(31);
  expect(combined.cap).toBe(1);
  expect(combined.blocked).toBe(false);
  expect(combined.personalMinimum).toBe(0);
  peer.bindHermes(id, null);
  expect(withInsights(ledger, ledger.windows(now + 1, "owner")[0], false, combined).blocked).toBe(false);
  await peer.sync();
  expect(read(now + 1).blocked).toBe(false);
});

it.each(["never", "expired", "online", "revoked", "no charge"])(
  "distinguishes a measured zero from an empty Hermes period (%s)",
  async (state) => {
    const { peer, hub, owner, read, packets, ledger, poll } = await withHermes(true);
    const token = "Z".repeat(43);
    const { id } = hub.hermes.join({ invite: hub.hermes.invite(owner, { name: "Empty" }).code, token });
    const confirmed = state === "no charge";
    if (state === "online") hub.hermes.upload(token, { events: [] });
    // Codex cache writes have zero weight. This is actual measured
    // activity, unlike an empty result from an agent still draining its queue.
    if (confirmed) hub.hermes.upload(token, { events: [hermesEvent(0, 100)] });
    if (state === "expired")
      hub.db.prepare("UPDATE hermes_instances SET lastSeen=? WHERE id=?").run(now - 130000, id);
    await peer.sync();
    peer.bindHermes(id, key);
    if (state === "revoked") await peer.revokeHermes(id);
    await peer.sync();
    const w = read(Date.now());
    const props = { w, now: Date.now(), hub: peer.connection() };
    const view = { ...props, panel: panelUsage(props) };
    expect(packets.at(-1)).toMatchObject({
      reports: [{ points: 1.5, partial: !confirmed }],
    });
    expect(w.blocked).toBe(false);
    expect(w.remoteUsage?.tokens).toBe(confirmed ? 100 : 0);
    expect(w.remoteUsage?.estimate).toBe(confirmed ? 0 : undefined);
    expect(hermesPlanShare(view.panel)).toBe(confirmed ? 0 : undefined);
    const saved = ledger.list<SharedWindow>("hubwin:")[0].savedSplit;
    expect(saved?.hermesZeroConfirmed).toBe(confirmed ? true : undefined);
    const text = renderToStaticMarkup(createElement(Distribution, view))
      .replace(/<[^>]*>/g, " ")
      .replace(/\s+/g, " ");
    expect(text).toContain(confirmed ? "Hermes 0%" : "Hermes —");
    if (confirmed) {
      // The request starts with the old online roster. Its response is the
      // first time BB sees revocation and must not confirm another zero.
      await peer.revokeHermes(id);
      expect(read(Date.now()).remoteUsage?.estimate).toBeUndefined();
      expect(ledger.list<SharedWindow>("hubwin:")[0].savedSplit).toEqual(saved);
      poll(now + 1, end, 6);
      await peer.sync();
      const later = ledger.list<SharedWindow>("hubwin:")[0].savedSplit;
      expect(later?.at).toBe(now + 1);
      expect(later?.apps?.hermes).toBeUndefined();
      expect(later?.hermesZeroConfirmed).toBeUndefined();
    }
  },
);

function hermesEvent(input: number, cacheWrite = 0) {
  return {
    id: "e".repeat(64),
    at: now - 1000,
    provider: "openai-codex",
    model,
    kind: "main",
    input,
    cacheWrite,
    cacheRead: 0,
    output: 0,
    reasoning: 0,
  };
}

it.each([false, true])(
  "protects the current quota while Hermes uploads are queued (delivered: %s)",
  async (delivered) => {
    const { ledger, peer, hub, owner, read, packets } = await withHermes(true);
    const token = "Q".repeat(43);
    const { id } = hub.hermes.join({ invite: hub.hermes.invite(owner, { name: "Queued" }).code, token });
    hub.db.prepare("UPDATE hermes_instances SET lastSeen=? WHERE id=?").run(now - 30000, id);
    await peer.sync();
    peer.bindHermes(id, key);
    const event = hermesEvent(1000000);
    await peer.sync();
    expect(read(Date.now()).remoteUsage?.estimate).toBeUndefined();
    expect(ledger.list<SharedWindow>("hubwin:")[0].savedSplit?.apps?.hermes).toBeUndefined();
    expect(packets.at(-1)).toMatchObject({ reports: [{ meter: 6, points: 1.5, partial: true }] });
    if (delivered) {
      hub.hermes.upload(token, { events: [event] });
      await peer.sync();
      expect(read(Date.now()).remoteUsage?.estimate).toBeGreaterThan(0);
      expect(packets.at(-1)).toMatchObject({ reports: [{ points: expect.closeTo(1.623), partial: false }] });
    }
    const { member } = hub.addMember(owner, { name: "New", cap: 98, pools: ["codex"] });
    const members = hub.usage(["codex", "Weekly limit", end], Date.now()).members;
    expect(members.some((m: { member: string }) => m.member === member)).toBe(delivered);
    expect(members.find((m: { member: string }) => m.member === "owner").cap).toBe(delivered ? 2 : 100);
  },
);

it.each([false, true])(
  "waits for new counters after a window reset (heartbeat during sync: %s)",
  async (duringSync) => {
    const start = installed - 30000;
    const { ledger, peer, hub, owner, read } = await withHermes(true, false, start + week);
    const token = "Z".repeat(43);
    const { id } = hub.hermes.join({ invite: hub.hermes.invite(owner, { name: "Empty" }).code, token });
    hub.db.prepare("UPDATE hermes_instances SET lastSeen=? WHERE id=?").run(start - 10000, id);
    await peer.sync();
    peer.bindHermes(id, key);
    const period = hub.hermes.period.bind(hub.hermes);
    const request = vi.spyOn(hub.hermes, "period").mockImplementationOnce((...args: unknown[]) => {
      const rows = period(...args);
      if (duringSync) hub.hermes.upload(token, { events: [] });
      return rows;
    });
    await peer.sync();
    expect(request).toHaveBeenCalledWith(owner, { id, start, at: now });
    request.mockRestore();
    const pending = read(Date.now());
    expect(pending.remoteUsage?.tokens).toBe(0);
    expect(pending.remoteUsage?.estimate).toBeUndefined();
    expect(pending.apps?.hermes).toBeUndefined();
    expect(ledger.list<SharedWindow>("hubwin:")[0].savedSplit?.hermesZeroConfirmed).toBeUndefined();
    hub.hermes.upload(token, { events: [hermesEvent(0, 100)] });
    if (!duringSync) await peer.sync();
    await peer.sync();
    expect(read(Date.now()).remoteUsage?.estimate).toBe(0);
    expect(ledger.list<SharedWindow>("hubwin:")[0].savedSplit?.hermesZeroConfirmed).toBe(true);
  },
);

it("keeps the measured Hermes subtotal when a heartbeat expires", async () => {
  const { peer, hub, id, packets, read } = await withHermes(true);
  peer.bindHermes(id, key);
  hub.db.prepare("UPDATE hermes_instances SET lastSeen=? WHERE id=?").run(now - 130000, id);
  await peer.sync();
  await peer.sync();
  const w = read(Date.now());
  expect(w.remoteUsage?.estimate).toBeCloseTo(0.123);
  expect(packets.at(-1)).toMatchObject({ reports: [{ points: expect.closeTo(1.623), partial: true }] });
});

it.each([true, false])("protects admission with a silent agent (idle Mac: %s)", async (idle) => {
  const { ledger, peer, hub, owner, packets } = await withHermes(true, idle);
  const other = hub.hermes.join({
    invite: hub.hermes.invite(owner, { name: "No heartbeat" }).code,
    token: "S".repeat(43),
  });
  if (idle) {
    const append = ledger.desktop.append.bind(ledger.desktop);
    vi.spyOn(ledger.desktop, "append").mockImplementation((...args) => ({
      ...append(...args)!,
      status: "ready",
      checkedAt: now,
    }));
  } else {
    hub.db.prepare("UPDATE hermes_instances SET lastSeen=? WHERE id=?").run(now - 130000, other.id);
  }
  await peer.sync();
  peer.bindHermes(other.id, key);
  await peer.sync();
  expect(packets.at(-1)).toMatchObject({
    records: expect.arrayContaining([expect.objectContaining({ used: idle ? null : expect.any(Number) })]),
    reports: [{ partial: true, points: idle ? null : 1.5 }],
  });
  if (idle) expect(ledger.windows(Date.now(), "owner")[0].split).toBe("waiting");
  const { member } = hub.addMember(owner, {
    name: "New",
    cap: 5,
    pools: ["codex"],
  });
  const members = hub.usage(["codex", "Weekly limit", end], Date.now()).members;
  expect(members.some((m: { member: string }) => m.member === member)).toBe(false);
});

it("shows the full local reading on both tabs and never distributes it to later sessions", async () => {
  const { ledger, read, record, poll } = await sharedBands();
  const w = read(now);
  const panel = panelReading(ledger, w, undefined, "owner");
  expect(panel.partialLocal).toBeUndefined();
  expect(panel.models.find((m) => m.model === model)?.portion).toBeCloseTo(1.5);
  expect(panel.sessions.find((s) => s.threadId === "thread")?.portion).toBeCloseTo(1);
  expect(w.sessions.every((r) => r.portion == null)).toBe(true);
  record(now + 100, 2e6, "new");
  poll(now + 200, end, 7);
  const next = withInsights(ledger, ledger.windows(now + 200, "owner")[0], false, w);
  const held = panelReading(ledger, next, panel, "owner");
  expect(held.localEstimate).toBe(1.5);
  expect(held.sessions.find((s) => s.session === hash("new"))).toMatchObject({ tokens: 2e6 });
  expect(held.sessions.find((s) => s.session === hash("new"))?.portion).toBeUndefined();
  expect(held.sessions.reduce((n, s) => n + (s.portion ?? 0), 0)).toBeCloseTo(1.5);
});

it("keeps a valid plan fallback when a step has no meter reading", async () => {
  const { file, ledger, read, path, record } = await sharedBands(false, false, true);
  record(now - 2000, 200000);
  appendFileSync(path, events(now - 2000, 200000, null, { meter: 1 }));
  file("no-meter", events(now - 1000, 500000, "composer"));
  await ledger.desktop.refresh();
  const panel = panelReading(ledger, read(now), undefined, "owner");
  expect(panel.localEstimate).toBeCloseTo(1.75);
  expect(panel.partialLocal).toBeUndefined();
  expect(panel.models[0].portion).toBeCloseTo(1.75);
});

it("uses verified bands when an otherwise clean scan has an unknown price", async () => {
  const { file, ledger, read, peer, packets } = await sharedBands();
  file("extra", events(now - 1500, 123123, "composer", { model: "unrated-llm", meter: 3 }));
  await ledger.desktop.refresh();
  await peer.sync();
  const w = read(now);
  expect(w).toMatchObject({ mac: { status: "ready" }, incomplete: false, used: null });
  expect(w.localEstimate).toBeUndefined();
  const panel = panelReading(ledger, w, undefined, "owner");
  expect(panel).toMatchObject({ partialLocal: true, localEstimate: 1.5, blocked: false });
  expect(panel.models.find((m) => m.model === "unrated-llm")?.portion).toBeUndefined();
  expect(panel.models.find((m) => m.model === model)?.portion).toBeCloseTo(1.5);
  expect(JSON.stringify(packets)).not.toMatch(/verifiedCosts|localPortions|localEstimate|partialLocal/);
});

it("counts verified steps in mixed bands but excludes those bands from the median rate", async () => {
  const { file, ledger, read, poll, path, record } = await sharedBands(false, false, true);
  poll(now + 100, end, 20);
  // 12 bands costing 8 and 3 costing 4.2. Eight of the first 12 have only
  // 4.2 of verified cost. Using them in the median would give 15 points.
  for (let meter = 1; meter <= 15; meter++) {
    const at = now - 2000 + meter * 10;
    if (meter === 1) {
      record(at, 420000);
      appendFileSync(path, events(at, 420000, null, { meter }));
    } else file("light" + meter, events(at, 420000, "composer", { meter }));
    if (meter <= 12)
      file(
        "extra" + meter,
        events(at + 1, 380000, "composer", { meter, model: meter <= 8 ? "unrated" : model }),
      );
  }
  await ledger.desktop.refresh();
  const w = read(now + 100);
  const panel = panelReading(ledger, w, undefined, "owner");
  expect(w.verifiedCosts?.incomplete.size).toBe(8);
  expect(panel.localEstimate).toBeCloseTo(4 + (11 * 4.2) / 8);
  expect(panel.models.find((m) => m.model === model)?.portion).toBeCloseTo(panel.localEstimate!);
});

it("only shares verified model subtotals for display with calibrated reporting enabled", async () => {
  const { ledger, file, read, peer, packets, poll } = await sharedBands(true);
  ledger.configure(key, { ...read(now).policy, shareCalibrated: true });
  ledger.ingest({
    ...meta,
    at: now - 500,
    id: "missing-prefix",
    threadId: "another",
    model: "unknown",
    input: 80000,
    tokens: 80000,
    output: 0,
    reasoning: 0,
    cacheRead: 0,
    cacheWrite: 0,
    incomplete: true,
  });
  // A verified native BB step without a matching ledger row must stay out.
  file("unmatched", events(now - 1100, 9000000, null, { meter: 3 }), "bb");
  await ledger.desktop.refresh();
  await peer.sync();
  const w = read(now);
  expect(w).toMatchObject({
    split: "waiting",
    incomplete: true,
    personalUsed: null,
    used: null,
    blocked: false,
  });
  expect(w.localEstimate).toBeUndefined();
  const panel = panelReading(ledger, w, undefined, "owner");
  expect(panel).toMatchObject({ partialLocal: true, localEstimate: 1.5, blocked: false, personalUsed: null });
  expect(distribution({ w: panel, now, hub: peer.connection() })).toMatchObject({ me: 1.5, others: null });
  expect(panel.models.find((r) => r.model === model)?.portion).toBeCloseTo(1.5);
  expect(panel.sessions.find((r) => r.threadId === "thread")?.portion).toBeCloseTo(1);
  expect(panel.sessions.find((r) => r.model === "unknown")?.portion).toBeUndefined();
  expect(panel.sessions.reduce((n, r) => n + (r.portion ?? 0), 0)).toBeCloseTo(panel.localEstimate!);
  expect(w.sessions.every((r) => r.portion == null)).toBe(true);
  expect(packets.at(-1)).toMatchObject({ reports: [{ points: null, reference: [{ model, points: 1.5, tokens: 10200000 }] }] });
  expect(JSON.stringify(packets)).not.toMatch(/verifiedCosts|partialLocal|localEstimate/);
  for (const override of [{ stale: true }, { waitingAlone: false }, { deviceShare: 50 }, { total: 2 }]) {
    expect(panelReading(ledger, { ...w, ...override }, panel, "owner").localEstimate).toBeUndefined();
  }
  poll(now + 30000, end, 6);
  const scanning = read(now + 30000);
  expect(panelReading(ledger, scanning, panel, "owner")).toMatchObject({ asOf: now, localEstimate: 1.5 });
  for (const override of [{ total: 7 }, { asOf: now + 120000 }, { cap: 25 }, { waitingAlone: false }]) {
    expect(panelReading(ledger, { ...scanning, ...override }, panel, "owner").localEstimate).toBeUndefined();
  }
  poll(now + 60000, end, 7);
  await ledger.desktop.refresh();
  expect(panelReading(ledger, read(now + 60000), panel, "owner")).toMatchObject({
    localEstimate: 2.5,
    total: 7,
  });
});

it("keeps a verified local subtotal visible after an older peer sends a current percentage", async () => {
  const { ledger, file, read, peer, packets, hub, friend, poll } =
    await sharedBands(true);
  ledger.configure(key, { ...read(now).policy, shareCalibrated: true });
  file(
    "unrated",
    events(now - 1500, 80000, "composer", { model: "unrated", meter: 3 }),
  );
  await ledger.desktop.refresh();
  await peer.sync();
  const ownerReport = packets.at(-1) as { reports: [{ scale: string }] };
  const before = panelReading(ledger, read(now), undefined, "owner");
  expect(before.localEstimate).toBeCloseTo(1.5);
  expect(before.members.find((m) => m.member === "friend")?.independent).toBeUndefined();
  hub.sync(friend, {
    records: [
      {
        pool: "codex",
        window: "Weekly limit",
        end,
        model,
        seq: 1,
        tokens: 100,
        used: 1.25,
      },
    ],
    reports: [
      {
        pool: "codex",
        window: "Weekly limit",
        end,
        tokens: 100,
        scale: ownerReport.reports[0].scale,
        meter: 6,
        at: now,
        partial: false,
        points: 1.25,
      },
    ],
  });
  await peer.sync();
  const w = read(now);
  expect(w.waitingAlone).toBeUndefined();
  expect(w).toMatchObject({
    split: "waiting",
    personalUsed: null,
    blocked: false,
  });
  const panel = panelReading(ledger, w, undefined, "owner");
  expect(panel).toMatchObject({
    partialLocal: true,
    localEstimate: 1.5,
    personalUsed: null,
    blocked: false,
  });
  expect(distribution({ w: panel, now: Date.now(), hub: peer.connection() })).toMatchObject(
    {
      me: 1.5,
      peers: [{ used: 1.25 }],
      others: null,
      ownPartialEstimate: true,
    },
  );
  expect(packets.at(-1)).toMatchObject({ reports: [{ points: null }] });
  expect(
    panelReading(
      ledger,
      { ...w, policy: { ...w.policy, shareCalibrated: false } },
      panel,
      "owner",
    ).localEstimate,
  ).toBeUndefined();
  poll(now + 30000, end, 6);
  const scanning = panelReading(ledger, read(now + 30000), before, "owner");
  expect(scanning).toMatchObject({ asOf: now, partialLocal: true, localEstimate: 1.5 });
  expect(scanning.members.find((m) => m.member === "friend")?.independent).toBe(1.25);
});

it.each(["other model", "missing native ID"])(
  "does not credit a deduplicated BB row with %s",
  async (kind) => {
    const { ledger, read } = await sharedBands();
    if (kind === "other model")
      ledger.db.prepare("UPDATE aq_events SET model=? WHERE threadId=?").run("gpt-6.1-terra", "thread");
    else ledger.db.prepare("DELETE FROM qs_scan WHERE thread=?").run("thread");
    const w = read(now);
    expect(w.mac?.matchedTokens).toBe(10e6);
    expect(w.localEstimate).toBeCloseTo(1.5);
    const panel = panelReading(ledger, w, undefined, "owner");
    const row = panel.sessions.find((s) => s.threadId === "thread")!;
    expect(row.portion).toBeUndefined();
    expect(panel.models.reduce((n, m) => n + (m.portion ?? 0), 0)).toBeCloseTo(0.5);
  },
);

it("only credits completed bands in a partial display with a fractional reading", async () => {
  const { file, ledger, read, poll } = await sharedBands();
  file("missing-rate", events(now - 1200, 80000, "composer", { model: "unrated", meter: 2 }));
  poll(now + 100, end, 6.5);
  await ledger.desktop.refresh();
  const panel = panelReading(ledger, read(now + 100), undefined, "owner");
  expect(panel).toMatchObject({ total: 6.5, partialLocal: true, localEstimate: 1.5 });
  expect(panel.models.find((m) => m.model === model)?.portion).toBeCloseTo(1.5);
});

it("ignores a fork's replayed prefix even if the repeated snapshot has no reset", async () => {
  const { ledger, file, view } = setup();
  file(
    "aa-original",
    events(now - 4000, 200, null, { total: 200 }) +
      events(now - 3000, 100, null, { turn: "same", total: 300 }),
    "bb",
  );
  file("zz-fork", events(now - 1000, 100, null, { turn: "same", total: 300, plan: "missing" }), "bb");
  await ledger.desktop.refresh();
  expect(view().mac).toMatchObject({ duplicates: 1, counterGaps: 0 });
  file("another", events(now - 500, 100, null, { turn: "other", total: 300 }), "bb");
  await ledger.desktop.refresh();
  expect(view().mac?.counterGaps).toBe(1);
});

it("accepts a delayed BB delivery only with the same verified session and exact counters", async () => {
  const { ledger, path, record, view } = setup();
  appendFileSync(path, events(now - 5000, 1000, null, { total: 10e6 + 1000 }));
  record(now - 3500, 1000);
  appendFileSync(path, events(now - 3400, 2000, null, { total: 10e6 + 3000 }));
  record(now - 1500, 2000, "different");
  await ledger.desktop.refresh();
  expect(view().mac).toMatchObject({ matchedTokens: 10e6 + 1000, skipped: 1 });
});

it("resolves a delegated model only on exact counts and verified child lineage", async () => {
  const { ledger, file, view, native, db } = setup();
  for (const i of [0, 1]) {
    const at = now - 2000 + i * 1000;
    const id = "child-" + i;
    const tokens = 100 + i;
    const turn_id = "delegated-" + i;
    file(id, events(at, tokens, null, { turn: turn_id }), "bb");
    ledger.ingest({
      ...meta,
      id,
      threadId: "thread",
      session: "child-" + hash("bb-sess"),
      at,
      tokens,
      input: tokens,
      model: "unknown",
      cacheRead: 0,
      cacheWrite: 0,
      reasoning: 0,
      output: 0,
    });
  }
  native.exec("ALTER TABLE threads ADD COLUMN source TEXT");
  for (const [i, parent] of ["bb-sess", "foreign"].entries())
    native
      .prepare("UPDATE threads SET source=? WHERE id=?")
      .run(JSON.stringify({ subagent: { thread_spawn: { parent_thread_id: parent } } }), "child-" + i);
  const before = ledger.historyRevision;
  await ledger.desktop.refresh();
  expect(ledger.historyRevision).toBe(before + 1);
  expect(db.prepare("SELECT model FROM aq_events WHERE id like 'child-%' order by id").pluck().all()).toEqual(
    [model, "unknown"],
  );
  expect(view().tokens).toBe(10e6 + 201);
});

it("never publishes a provisional child counter under a model that may change", async () => {
  const { ledger, peer, packets, read } = await sharedBands();
  ledger.ingest({
    ...meta,
    id: "delegate",
    threadId: "thread",
    session: "child-" + hash("bb-sess"),
    at: now - 500,
    tokens: 300,
    input: 300,
    model: "unknown",
    cacheRead: 0,
    cacheWrite: 0,
    reasoning: 0,
    output: 0,
  });
  await peer.sync();
  const packet = packets.at(-1) as { records: SharedRecord[] };
  expect(packet.records.find((r) => r.model === "unknown")).toMatchObject({ tokens: 0, used: null });
  expect(packet.records.find((r) => r.model === model)?.tokens).toBeGreaterThan(0);
  const sent = packet.records.reduce((n, r) => n + r.tokens, 0);
  expect(packet).toMatchObject({ reports: [{ tokens: sent, partial: true, points: null }] });
  expect(ledger.get("tokensSynced:" + read(now).id)).toBe(sent);
});

it("keeps the same Hub price for peers on devices with and without a linked agent", async () => {
  // Align the control receipt with the poll, regardless of test runtime.
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  cleanup.push(() => clock.mockRestore());
  const { ledger, packets, peer, hub, friend, id, read, record } = await withHermes();
  const { records, reports } = packets.at(-1) as { records: SharedRecord[]; reports: object[] };
  const tokens = 1_220_000;
  hub.sync(friend, {
    records: [{ ...records[0], model, tokens, used: null }],
    reports: [{ ...reports[0], tokens, points: null }],
  });
  peer.bindHermes(id, key);
  await peer.sync();
  const stored = () => ledger.list<SharedWindow>("hubwin:")[0];
  const raw = read(Date.now());
  const display = (w = raw) => modelPanel(ledger, w, stored(), "owner", Date.now())!;
  const split = (w = display()) => distribution({ w, now: Date.now(), hub: peer.connection() });
  expect(raw).toMatchObject({ split: "waiting", personalUsed: null, blocked: false });
  const panel = display();
  expect(panel).toMatchObject({ modelEstimate: true, personalUsed: null, blocked: false });
  expect(panel.models.find((m) => m.model === model)?.portion).toBeCloseTo(1.5);
  expect(panel.models.find((m) => m.model === "codex-auto-review")?.portion).toBeUndefined();
  expect(panel.sessions.reduce((sum, s) => sum + (s.portion ?? 0), 0)).toBeCloseTo(1.5);
  expect(split().me).toBeCloseTo(1.5 + panel.apps!.hermes!);
  const projected = panel.members.find((m) => m.member !== "owner")!;
  expect(projected.projected).toBe(true);
  expect(projected.independent).toBeGreaterThan(0);
  expect(split().peers[0].used).toBe(projected.independent);
  expect(split().others).toBeCloseTo(6 - split().me! - projected.independent!);
  const reportAt = panel.asOf! + 30000;
  const latePeer = distribution({
    w: {
      ...panel,
      members: panel.members.map((m) => (m.member === "owner" ? m : { ...m, lastSeen: reportAt })),
    },
    now: reportAt,
    hub: peer.connection(),
  });
  expect(latePeer).toMatchObject({ me: split().me, peers: [{ used: projected.independent }], others: null });
  const missingPrice = panel.members.map((m) =>
    m.member === "owner" ? m : { ...m, independent: undefined, projected: false });
  expect(split({ ...panel, members: missingPrice }).peers[0].used).toBeNull();
  expect(split({ ...panel, total: 1.7 }).others).toBeNull();
  for (const override of [
    { incomplete: true },
    { stale: true },
    { deviceShare: 50 },
    { total: 9 },
    { end: now },
    { budget: 100 },
  ])
    expect(display({ ...raw, ...override })).toBeUndefined();
  expect(modelPanel(ledger, raw, stored(), "owner", now + 180001)).toBeUndefined();
  const scan = { ...raw, asOf: now + 60000, mac: { ...raw.mac!, checkedAt: now + 60000 } };
  const interim = (w = scan) => modelPanel(ledger, w, stored(), "owner", now + 60000, panel);
  expect(interim()).toMatchObject({ modelEstimate: true, asOf: now, apps: panel.apps });
  const { apps, appsAt, ...delayed } = stored();
  expect(modelPanel(ledger, scan, delayed, "owner", now + 60000, panel)?.apps).toEqual(apps);
  // A newer receipt at the same meter can arrive without an app breakdown.
  // The retained poll must not hide the fresh price or split it using old apps.
  const updated = scan.members.map((m) => m.member === "owner"
    ? { ...m, tokens: m.tokens + 400, independent: 3, lastSeen: now + 60000 }
    : { ...m, independent: 3.5, projected: false });
  const reused = modelPanel(ledger, { ...scan, members: updated }, { ...delayed, members: updated },
    "owner", now + 60000, panel)!;
  const p = { w: reused, now: now + 60000, hub: peer.connection() };
  const current = distribution(p);
  expect(current).toMatchObject({ others: null, scale: 6 / 6.5 });
  expect(current.me).toBeCloseTo(3 * 6 / 6.5);
  expect(current.peers[0].used).toBeCloseTo(3.5 * 6 / 6.5);
  expect(planComponents(current.me, current.apps, current.hermesEstimate)).toEqual({ local: current.me, hermes: null });
  expect(modelPanel(ledger, scan, delayed, "owner", now + 60000, { ...panel, split: "incompatible" }))
    .toBeUndefined();
  expect(modelPanel(ledger, scan, delayed, "owner", now + 180001, panel)).toBeUndefined();
  expect(interim({ ...scan, total: 7 })).toMatchObject({ total: 6, latestTotal: 7, asOf: now });
  expect(interim({ ...scan, total: 5 })).toBeUndefined();
  expect(interim({ ...scan, members: [scan.members[0]] })).toBeUndefined();
  expect(interim({ ...scan, policy: { ...scan.policy, shareDesktop: false } })).toBeUndefined();
  record(now + 1, 400);
  const later = read(now + 10);
  expect(later.tokens).toBe(raw.tokens + 400);
  expect(display(later).tokens).toBe(raw.tokens);
  expect(JSON.stringify(packets)).not.toMatch(/modelEstimate|hermes|appsAt/i);
  expect(read(Date.now()).modelEstimate).toBeUndefined();
});

it("rescans once when a native step is flushed after its BB event", async () => {
  const { ledger, peer, record, path, packets, read } = await sharedBands();
  ledger.configure(key, { ...read(now).policy, shareCalibrated: true });
  const at = now - 300;
  record(at, 27989);
  expect(ledger.windows(now, "owner")[0].meterCosts?.size).toBe(0);
  appendFileSync(path, events(at - 31, 27989, null, { meter: 6, total: 10e6 + 27989 }));
  const refresh = vi.spyOn(ledger.desktop, "refresh");
  await peer.sync();
  expect(refresh).toHaveBeenCalledOnce();
  expect(packets.at(-1)).toMatchObject({ reports: [{ points: 1.5, meter: 6 }] });
  record(now - 100, 99);
  await peer.sync();
  expect(refresh).toHaveBeenCalledOnce();
  expect(packets.at(-1)).toMatchObject({ reports: [{ points: null }] });
  refresh.mockRestore();
});

it.each([
  [2000, 1000, 1000],
  [400, 400, 400],
  [400, 400, 475],
  [400, 400, 340],
])(
  "reserves the closest BB match across installation (-%i, +%i, BB +%i ms)",
  async (before, after, delivery) => {
    const { ledger, path, record, view } = setup(true);
    appendFileSync(path, events(installed - before, 100, null));
    appendFileSync(path, events(installed + after, 100, null, { total: 200 }));
    record(installed + delivery, 100);
    await ledger.desktop.refresh();
    const w = view();
    expect(w.mac).toMatchObject({ matchedTokens: 100, beforeInstall: 100, skipped: 0 });
    expect(w.tokens).toBe(200);
  },
);

it("recognizes a copied prefix dated before the fork was created", async () => {
  const { ledger, file, view, native } = setup();
  const at = now - 3000;
  const step = events(at, 100, null, { turn: "same", total: 300 });
  file("aa-original", events(at - 1000, 200, null) + step, "bb");
  file("zz-fork", step, "bb");
  native.prepare("UPDATE threads SET created_at_ms=? WHERE id='zz-fork'").run(at + 500);
  await ledger.desktop.refresh();
  expect(view().mac).toMatchObject({ duplicates: 1, counterGaps: 0 });
});

function delegated({ ledger, file, native }: Awaited<ReturnType<typeof sharedBands>>, delay: number) {
  const at = now - 4000;
  const tokens = 1234;
  ledger.ingest({
    ...meta,
    id: "late-child",
    threadId: "thread",
    session: "child-" + hash("bb-sess"),
    at: at + delay,
    tokens,
    input: tokens,
    model: "unknown",
    cacheRead: 0,
    cacheWrite: 0,
    reasoning: 0,
    output: 0,
  });
  file("late-child", events(at, tokens, null, { turn: "delegated", meter: 3 }), "bb");
  native.exec("ALTER TABLE threads ADD COLUMN source TEXT");
  native
    .prepare("UPDATE threads SET source=? WHERE id='late-child'")
    .run(JSON.stringify({ subagent: { thread_spawn: { parent_thread_id: "bb-sess" } } }));
}

it.each([0, 1800])(
  "credits a verified delegated step delayed by %i ms to the correct band",
  async (delay) => {
    const test = await sharedBands();
    const { ledger, read } = test;
    delegated(test, delay);
    await ledger.desktop.refresh();
    const w = read(now);
    expect(w.mac).toMatchObject({ matchedTokens: 10e6 + 1234, skipped: 0 });
    expect(w.verifiedCosts?.incomplete.has(3)).toBe(false);
    expect(w.verifiedCosts?.bands.get(3)?.size).toBe(1);
    expect(w.sessions.find((r) => r.session?.startsWith("child-"))?.model).toBe(model);
  },
);

it("keeps BB-only child counters stable when rejoining the same pool with Mac tracking", async () => {
  const test = await sharedBands();
  const { ledger, peer, packets, read } = test;
  const leave = { ...base, pool: "", shareDesktop: false };
  ledger.configure(key, leave);
  ledger.configure(key, { ...leave, pool: "codex", includeDesktop: false });
  delegated(test, 0);
  await peer.sync();
  const uploaded = () => (packets.at(-1) as { records: SharedRecord[] }).records;
  expect(uploaded().find((r) => r.model === "unknown")?.tokens).toBe(1234);
  ledger.configure(key, { ...leave, includeDesktop: false });
  ledger.configure(key, { ...base, pool: "codex", shareDesktop: true });
  await ledger.desktop.refresh();
  await peer.sync();
  expect(uploaded().find((r) => r.model === "unknown")?.tokens).toBe(1234);
  expect(uploaded().reduce((n, r) => n + r.tokens, 0)).toBe(read(now).tokens);
  // A repeated scan and retry cannot reclassify a frozen row or add a
  // second model counter for the matched step.
  await ledger.desktop.refresh();
  await peer.sync();
  expect(ledger.db.prepare("SELECT COUNT(*) FROM aq_fixed_children WHERE id='late-child'").pluck().get()).toBe(1);
  expect(ledger.db.prepare("SELECT model FROM aq_events WHERE id='late-child'").pluck().get()).toBe("unknown");
  expect(uploaded().find((r) => r.model === "unknown")?.tokens).toBe(1234);
  expect(uploaded().reduce((n, r) => n + r.tokens, 0)).toBe(read(now).tokens);
});

it("does not guess between identical candidates in the extended delivery window", async () => {
  const { ledger, path, record, view } = setup();
  appendFileSync(path, events(now - 5000, 100, null, { total: 10e6 + 100 }));
  appendFileSync(path, events(now - 4000, 100, null, { total: 10e6 + 200 }));
  record(now - 1000, 100);
  await ledger.desktop.refresh();
  expect(view().mac).toMatchObject({ matchedTokens: 10e6, skipped: 2 });
});

it("does not resolve a model when two siblings could be the same BB event", async () => {
  const test = await sharedBands();
  const { ledger, file, native, read } = test;
  delegated(test, 1800);
  file("sibling", events(now - 4400, 1234, null, { turn: "sibling", meter: 3 }), "bb");
  native.exec(
    "UPDATE threads SET source=(SELECT source FROM threads WHERE id='late-child') WHERE id='sibling'",
  );
  await ledger.desktop.refresh();
  expect(read(now).sessions.find((r) => r.session?.startsWith("child-"))?.model).toBe("unknown");
});

it("uses both nearby BB events even when the shortest pair would strand the first step", async () => {
  const { ledger, path, record, view } = setup(true);
  appendFileSync(path, events(installed - 400, 100, null));
  appendFileSync(path, events(installed + 400, 100, null, { total: 200 }));
  record(installed + 350, 100);
  record(installed + 1300, 100);
  await ledger.desktop.refresh();
  expect(view().tokens).toBe(200);
  expect(view().mac).toMatchObject({ matchedTokens: 200, beforeInstall: 0, skipped: 0 });
});

it("uses dated activity for a missing plan with a legacy peer and a linked agent only in the panels", async () => {
  const { ledger, peer, id, packets, read, hub, friend, record } = await withHermes();
  peer.bindHermes(id, key);
  ledger.ingest({
    ...meta, at: now - 1100, id: "no-price", threadId: "gap", model: "unknown", incomplete: true,
    tokens: 1000, input: 1000, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0,
  });
  record(now + 50, 500000, "post-poll");
  await ledger.desktop.refresh();
  await peer.sync();
  const packet = packets.at(-1) as { reports: Array<{
    pool: string; window: string; end: number; scale: string;
    activity: { models: Array<{ model: string; tokens: number; units: number }>; agent: { units: number } };
  }> };
  const r = packet.reports[0];
  expect(r).toMatchObject({ partial: true, points: null, activity: { agent: { units: expect.any(Number) } } });
  expect(r.activity.models.map(x => x.model)).toEqual([model]);
  expect(r.activity.models[0].tokens).toBe(12_200_000);
  const target = { pool: r.pool, window: r.window, end: r.end };
  const raw = hub.sync(friend, {
    records: [{ ...target, model, used: null, seq: 1, tokens: 1220000 }],
    reports: [{ ...target, scale: r.scale, at: now, meter: 6, points: null, partial: false, tokens: 1220000 }],
  }).windows[0];
  expect(raw.activity).toEqual({ observed: 0, proxy: true, meter: 6 });
  await peer.sync();
  const stored = ledger.list<SharedWindow>("hubwin:")[0];
  const live = read(now + 100);
  expect(live.members.every(m => m.used == null && m.independent == null)).toBe(true);
  const connection = peer.connection()!;
  const panel = activityPanel(live, stored, connection, now+100)!;
  expect(panel).toMatchObject({ activityEstimate: { proxy: true }, partialLocal: true, personalUsed: null, blocked: false });
  const d = panelUsage({ w: panel, now: now + 100, hub: connection }).d;
  expect(d.hermesEstimate).toBeGreaterThan(0);
  expect(d.partialHermes).toBeUndefined();
  expect(d.me! + d.peers[0].used!).toBeCloseTo(6);
  expect(d.peers[0].used).toBeCloseTo(panel.localEstimate! / 10);
  expect(d.peers[0].used).toBe(raw.members.find((m: { member: string })=>m.member==="friend").independent);
  expect(activityPanel(live, stored, connection, now+130000)).toBeUndefined();
  expect(activityPanel({ ...live, total: 7 }, stored, connection, now+100)).toBeUndefined();
  expect(activityPanel(live, stored, { ...connection, reportsEnabled: false }, now+100)).toBeUndefined();
  expect(activityPanel(live, stored, { ...connection, hermesQuota: undefined }, now+100)).toBeUndefined();
  hub.sync(friend, {
    records: [{ ...target, model, used: null, seq: 2, tokens: 1320000 }],
    reports: [{ ...target, scale: r.scale, at: now, meter: 7, points: null, partial: false, tokens: 1320000 }],
  });
  await peer.sync();
  const skew = ledger.list<SharedWindow>("hubwin:")[0];
  expect(skew.activity).toBeUndefined();
  expect(skew.lastActivity).toMatchObject({ at: now, total: 6, activity: { hermes: d.hermesEstimate } });
  const fallback = panelUsage({ w: { ...live, localEstimate: undefined, savedSplit: skew.lastActivity },
    hub: connection, now: now+100 });
  expect(fallback.saved?.at).toBe(now);
  expect(fallback.d.hermesEstimate).toBe(d.hermesEstimate);
});

it.each(["verified", "different categories", "different account", "no parent"])(
  "separates an inherited counter from a real first-step gap (%s)", async (variant) => {
    const { file, native, ledger, db, view } = setup();
    const at = now - 4000;
    const cost = (time: number, step: number, total: number, cache: number) =>
      events(time, step, null, { total, meter: 3 }).replace(
        '"total_token_usage":{"total_tokens":' + total + '}',
        JSON.stringify({ total_token_usage: { total_tokens: total, input_tokens: total,
          cached_input_tokens: cache, output_tokens: 0 } }).slice(1, -1),
      );
    if (variant !== "no parent") {
      file("original", cost(now - week, 500, 500, variant === "different categories" ? 1 : 0),
        "bb", variant === "different account" ? "other" : account);
      native.prepare("UPDATE threads SET updated_at=? WHERE id='original'").run((now - week) / 1000);
    }
    const path = file("child", cost(at, 100, 600, 0), "bb");
    writeFileSync(path, readFileSync(path, "utf8").replace('"id":"child"', '"id":"child","forked_from_id":"original"'));
    native.prepare("UPDATE threads SET created_at_ms=? WHERE id='child'").run(at - 1000);
    db.prepare("INSERT INTO qs_scan VALUES(?,?)").run("fork", JSON.stringify({ providerThreadId: "child" }));
    const session = createHash("sha256").update(JSON.stringify(["fork", "child"])).digest("hex").slice(0, 16);
    ledger.ingest({ ...meta, model, id: "first", threadId: "fork", session, at, incomplete: true,
      input: 100, output: 0, tokens: 100, reasoning: 0, cacheRead: 0, cacheWrite: 0 });
    for (let i = 0; i < 2; i++) {
      await ledger.desktop.refresh();
      const w = view();
      expect(w.tokens).toBe(10e6 + 100);
      expect(w.mac?.counterGaps).toBe(variant === "verified" ? 0 : 1);
      expect(w.gapCount ?? 0).toBe(variant === "verified" ? 0 : 1);
      expect(w.mac?.inheritedGaps ?? 0).toBe(variant === "verified" ? 1 : 0);
      expect(db.prepare("SELECT count(*) FROM aq_gaps").pluck().get()).toBe(1);
    }
  },
);

it.each(["verified", "different plan", "wrong reset", "wrong session", "wrong model"])(
  "recovers a tierless Codex meter only for an exact BB match (%s)", async (variant) => {
    const { ledger, path, record, peer, read, packets } = await sharedBands(true);
    ledger.configure(key, { ...read(now).policy, shareCalibrated: true });
    const at = now - 1200;
    const raw = events(at, 100000, null, {
      model: variant === "wrong model" ? "gpt-6.2-sol" : model, total: 10100000, meter: 3,
      end: variant === "wrong reset" ? end + 1000 : end,
    });
    appendFileSync(path, variant === "different plan" ? raw.replace('"pro"', '"plus"') :
      raw.replace('"plan_type":"pro"', '"plan_type":null'));
    record(at, 100000, variant === "wrong session" ? "other" : "bb-sess");
    await ledger.desktop.refresh();
    await peer.sync();
    const w = read(now);
    const panel = panelReading(ledger, w, undefined, "owner");
    expect(panel.localEstimate).toBeCloseTo(variant === "verified" ? 1.75 : 1.5);
    expect(w.tokens).toBe(14300000);
    expect(w.meterCosts?.has(3)).toBe(false);
    expect(w.blocked).toBe(false);
    if (variant === "verified") expect(packets.at(-1)).toMatchObject({ reports: [{ points: null, partial: true }] });
  },
);

it("keeps a dated guest subtotal across an over-meter report while a child is pending", async () => {
  const { ledger, read, peer, packets, hub, friend, openPeer, poll } = await sharedBands(true);
  ledger.configure(key, { ...read(now).policy, shareCalibrated: true });
  ledger.ingest({ ...meta, id: "pending", model: "unknown", threadId: "thread",
    session: "child-" + hash("bb-sess"), at: now - 500, tokens: 100, input: 100,
    cacheRead: 0, cacheWrite: 0, output: 0, reasoning: 0 });
  await ledger.desktop.refresh();
  await peer.sync();
  expect(packets.at(-1)).toMatchObject({ reports: [{ partial: true, points: null,
    reference: [{ model, tokens: 10200000, points: 1.5 }] }] });
  const { reports: [report] } = packets.at(-1) as { reports: [{ scale: string }] };
  const send = (tokens: number, seq: number) => {
    const period = { pool: "codex", window: "Weekly limit", end };
    const record = { ...period, used: null, seq };
    hub.sync(friend, {
      records: [{ ...record, model, tokens }, { ...record, model: "unknown", tokens: 4000 },
        { ...record, model: "other-unpriced", tokens: 2000 }],
      // One point apart allows model prices but no activity split.
      reports: [{ ...period, tokens: tokens + 6000, scale: report.scale, meter: 5,
        at: Date.now(), points: null, partial: false }],
    });
  };
  const at = Date.now();
  send(3400000, 1);
  await peer.sync();
  const guest = () => read(Date.now()).members.find((m) => m.member === "friend")!;
  expect(guest()).toMatchObject({ used: null, independent: expect.closeTo(0.5), projected: true, partialEstimate: true,
    lastEstimate: { used: expect.closeTo(0.5), partial: true, total: 6, at } });
  vi.setSystemTime(at + 1000);
  send(51000000, 2);
  const restarted = openPeer();
  await restarted.sync();
  expect(guest().independent).toBeUndefined();
  expect(guest()).toMatchObject({ used: null, overMeter: true, lastEstimate: { used: expect.closeTo(0.5), at } });
  expect(JSON.stringify(packets)).not.toMatch(/lastEstimate/);
  expect(read(Date.now())).toMatchObject({ blocked: false, personalUsed: null });
  poll(Date.now(), end, 4);
  await ledger.desktop.refresh();
  await restarted.sync();
  expect(guest().lastEstimate).toBeUndefined();
});

it("restores the original counters when a legacy Hub cannot accept calibrated reports", async () => {
  const { ledger, packets, peer, hub, read } = await sharedBands();
  ledger.configure(key, { ...read(now).policy, shareCalibrated: true });
  vi.spyOn(hub, "sync").mockImplementationOnce(() => { throw Error("HTTP 400"); });
  await peer.sync();
  const [first, retry] = packets.slice(-2) as { records: SharedRecord[]; reports?: object[] }[];
  expect(first.reports).toMatchObject([{ points: 1.5, meter: 6 }]);
  expect(retry).not.toHaveProperty("reports");
  expect(retry.records.reduce((sum, row) => sum + row.used!, 0)).toBeCloseTo(6);
});
