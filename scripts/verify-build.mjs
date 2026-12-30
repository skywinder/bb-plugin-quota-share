import { createFakePluginHost, makeMessageDispatchHookContext } from "@get-bb/plugin-sdk/testing";
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { tmpdir } from "node:os";
import { createServer } from "node:https";
import { getCACertificates, setDefaultCACertificates } from "node:tls";

// Use the extracted package when invoked by the release script.
const base = resolve(process.env.QUOTA_VERIFY_DIR || ".");
const load = (file) => import(pathToFileURL(join(base, file)).href);
const { default: plugin } = await load("dist/server.js");
const { Hub } = await load("hub/store.mjs");
const { createHubServer } = await load("hub/server.mjs");

test("built BB plugin • three isolated hosts, two subscriptions, HTTPS and SQLite", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "quota-share-verify-"));
  const cert = join(dir, "cert.pem"),
    key = join(dir, "key.pem");
  const previous = getCACertificates();
  const hub = new Hub(join(dir, "hub"), Date.now, {
    HUB_INVITE_FROM: "alex/desktop",
    HUB_INVITE_TO: "max/work",
    HUB_ADMIN: "alex/desktop",
  });
  const harnesses = [];
  let server;
  t.after(async () => {
    for (const h of harnesses) await h.lifecycle.dispose();
    if (server?.listening) {
      server.closeAllConnections();
      server.close();
    }
    setDefaultCACertificates(previous);
    hub.close();
    rmSync(dir, { recursive: true, force: true });
  });
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-days",
      "1",
      "-subj",
      "/CN=localhost",
      "-addext",
      "subjectAltName=IP:127.0.0.1",
      "-keyout",
      key,
      "-out",
      cert,
    ],
    { stdio: "ignore" },
  );
  const ca = readFileSync(cert, "utf8");
  // Trust only our transient certificate inside this one test process.
  setDefaultCACertificates([ca]);
  server = createServer(
    { key: readFileSync(key), cert: ca },
    createHubServer(hub).listeners("request")[0],
  );
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = "https://127.0.0.1:" + server.address().port;
  const end = new Date(Date.now() + 24 * 3600e3).toISOString();
  const providers = ["codex", "claude-code"];
  const plan = {
    alex: { cap: 50, devices: { desktop: 80, laptop: 20 } },
    max: { cap: 50, devices: { work: 100 } },
  };
  for (const p of providers) hub.plan(p, plan);
  async function client(member, device, amounts, invite = hub.invite(member, device)) {
    const usageLimits = Object.fromEntries(
      providers.map((p) => [
        p,
        {
          status: "ok",
          accountEmail: device + "@example.org",
          planLabel: null,
          windows: [{ label: "7d", usedPercent: 62, resetsAt: end }],
        },
      ]),
    );
    const threads = [],
      events = new Map();
    const { bb, harness } = createFakePluginHost({
      pluginId: "quota-share-peers",
      sdk: {
        hosts: { list: async () => [] },
        system: { usageLimits: async () => usageLimits },
        threads: {
          list: async ({ archived }) => (archived ? [] : threads),
          events: {
            list: async ({ threadId, afterSeq = 0 }) =>
              events.get(threadId).filter((row) => row.seq > afterSeq),
          },
        },
      },
    });
    harnesses.push(harness);
    await plugin(bb);
    const action = async (type, params = {}) => {
      assert.equal(await harness.callRpc("action", { type, ...params }), null);
      return harness.callRpc("dashboard");
    };
    const createdAt = Date.now();
    for (const [i, p] of providers.entries()) {
      const id = "private-thread-" + device + p;
      threads.push({
        id,
        environmentId: null,
        providerId: p,
        title: "private-title-" + device,
        status: "idle",
        createdAt,
        updatedAt: createdAt,
      });
      const raw = { totalTokens: amounts[i], inputTokens: amounts[i], outputTokens: 0 };
      const ev = (seq, type, data) => ({
        seq,
        type,
        data,
        createdAt,
        scope: { kind: "turn", turnId: "one" },
      });
      events.set(id, [
        ev(1, "client/turn/requested", { execution: { model: "model-" + p } }),
        ev(2, "turn/started", {}),
        ev(3, "thread/tokenUsage/updated", {
          providerThreadId: id,
          tokenUsage: { total: raw, last: raw },
        }),
        ev(4, "turn/completed", {}),
      ]);
    }
    const local = await action("refresh");
    assert.equal(local.hub, null);
    assert.equal(local.windows.length, 2);
    const joined = await action("join", { url, invite });
    assert.equal(joined.hub.error, null);
    assert.equal(joined.hub.device, device);
    assert(!JSON.stringify(joined).includes(invite));
    const checked = await action("checkHub");
    assert.equal(checked.hub.probe.error, null);
    assert.equal(checked.hub.reachable, true);
    assert.equal(checked.hub.receipt.accepted, 0);
    assert.equal(checked.hub.roster.length, 2);
    if (member === "max") {
      assert.equal(checked.hub.remote.length, 2);
      assert(
        checked.hub.remote.every((row) => row.members.some((m) => m.member === "alex" && m.tokens > 0)),
      );
      assert(checked.windows.every((w) => !w.shared));
    }
    for (const w of local.windows) {
      assert.equal(w.tokens, amounts[providers.indexOf(w.provider)]);
      const result = await action("save", {
        subscription: w.subscription,
        policy: {
          personal: 50,
          device: plan[member].devices[device],
          pool: w.provider,
          budget: 1000,
          enabled: true,
        },
      });
      assert.equal(result.hub.error, null);
    }
    const dispatch = (providerId) =>
      harness.registrations.hooks["message.dispatch"](
        makeMessageDispatchHookContext({
          host: { id: "local" },
          thread: { id: "next", providerId },
          requestedExecution: { providerId, model: "model-" + providerId },
          initiator: "user",
        }),
      );
    return { action, dispatch, harness, database: bb.storage.database() };
  }
  const a = await client("alex", "desktop", [400, 80]);
  const b = await client("alex", "laptop", [50, 30]);
  const target = { member: "max", device: "work", paired: false, pendingUntil: null };
  const dashboard = () => a.harness.callRpc("dashboard");
  assert.deepEqual((await dashboard()).hub.inviteTargets, [target]);
  assert.equal((await b.harness.callRpc("dashboard")).hub.inviteTargets, undefined);
  const otherPlugin = { experimental_caller: { kind: "plugin", pluginId: "other" } };
  await assert.rejects(a.harness.callRpc("issueInvite", target, otherPlugin), /another plugin/);
  await assert.rejects(b.harness.callRpc("issueInvite", target));
  await assert.rejects(a.harness.callRpc("issueInvite", { ...target, device: "elsewhere" }));
  const first = await a.harness.callRpc("issueInvite", target);
  assert.equal(first.code.length, 43);
  assert.equal((await dashboard()).hub.inviteTargets[0].pendingUntil, first.expiresAt);
  await assert.rejects(a.harness.callRpc("issueInvite", target));
  assert(!JSON.stringify(await dashboard()).includes(first.code));
  assert(!a.database.serialize().includes(first.code));
  const friend = await client("max", "work", [100, 140], first.code);
  await assert.rejects(friend.harness.callRpc("issueInvite", target));
  for (const client of [a, b, friend]) {
    const dashboard = await client.action("refresh");
    assert.equal(dashboard.hub.error, null);
    for (const w of dashboard.windows) {
      assert(w.shared);
      const totals = Object.fromEntries(w.members.map((m) => [m.member, m.tokens]));
      assert.deepEqual(
        totals,
        w.provider === "codex" ? { alex: 450, max: 100 } : { alex: 110, max: 140 },
      );
      assert.doesNotMatch(JSON.stringify(w.members), /private-thread|private-title|@example/);
    }
  }
  assert.equal((await a.dispatch("codex")).action, "wait");
  assert.equal((await a.dispatch("claude-code")).action, "proceed");
  assert.equal((await b.dispatch("codex")).action, "proceed");
  assert.equal((await friend.dispatch("codex")).action, "proceed");
  const paired = { ...target, paired: true };
  assert.deepEqual((await dashboard()).hub.inviteTargets, [paired]);
  await assert.rejects(a.harness.callRpc("issueInvite", target));
  const replacement = await a.harness.callRpc("issueInvite", paired);
  // Generating a code alone never kicks the current user off the Hub.
  assert.equal((await friend.action("refresh")).hub.error, null);
  assert(!a.database.serialize().includes(replacement.code));
  assert(!JSON.stringify(await a.harness.callRpc("compact")).includes(replacement.code));
  const replacementDevice = hub.join(replacement.code);
  assert.equal(replacementDevice.member, "max");
  assert.throws(() => hub.join(replacement.code), /invalid_invite/);
  assert.match((await friend.action("refresh")).hub.error, /rejected/);
  const refreshed = await a.action("refresh");
  assert.deepEqual(refreshed.hub.inviteTargets, [paired]);
  assert.equal(
    refreshed.windows.find((w) => w.provider === "codex").members.find((m) => m.member === "max").tokens,
    100,
  );
  // The designated owner edits member quotas; everyone sees them on the next sync.
  assert.equal((await b.harness.callRpc("dashboard")).hub.quotas, undefined);
  const codex = refreshed.windows.find((w) => w.provider === "codex");
  const saved = await a.action("save", {
    subscription: codex.subscription,
    policy: codex.policy,
    caps: { alex: 60, max: 40 },
  });
  assert.equal(saved.hub.error, null);
  assert.deepEqual(saved.hub.quotas.find((q) => q.pool === "codex").caps, { alex: 60, max: 40 });
  assert.equal(saved.windows.find((w) => w.id === codex.id).policy.personal, 60);
  await assert.rejects(
    b.action("save", {
      subscription: codex.subscription,
      policy: codex.policy,
      caps: { alex: 1, max: 1 },
    }),
  );
  // The same owner brings in a third person, who works with their own key at once.
  const joining = { name: "Анна", cap: 10, pools: providers };
  await assert.rejects(b.action("addPerson", joining));
  const grown = await a.action("addPerson", joining);
  const caps = Object.fromEntries(grown.hub.quotas.map((q) => [q.pool, q.caps]));
  assert.deepEqual(caps, {
    codex: { alex: 50, max: 40, person: 10 },
    "claude-code": { alex: 40, max: 50, person: 10 },
  });
  assert.deepEqual(
    grown.hub.people.map(({ member, name }) => [member, name]),
    [
      ["max", "max"],
      ["person", "Анна"],
    ],
  );
  const private_ = await a.action("rename", { member: "person", name: "Аня" });
  assert.equal(private_.hub.people.find((p) => p.member === "person").name, "Аня");
  // Public roster names are shared, the admin's private label must stay local.
  assert.deepEqual(hub.sync(replacementDevice.token, { records: [] }).names, { person: "Анна" });
  const seat = private_.hub.inviteTargets.find((t) => t.member === "person");
  const third = hub.join((await a.harness.callRpc("issueInvite", seat)).code);
  assert.deepEqual(hub.sync(third.token, { records: [] }).names, { person: "Анна" });
  await assert.rejects(b.action("removePerson", { member: "person" }));
  const shrunk = await a.action("removePerson", { member: "person" });
  assert.equal(
    shrunk.hub.people.some((p) => p.member === "person"),
    false,
  );
  assert.throws(() => hub.sync(third.token, { records: [] }), /unauthorized/);
  hub.revoke("alex", "desktop");
  const offline = await a.action("refresh");
  assert.match(offline.hub.error, /rejected/);
  assert.equal((await a.dispatch("codex")).action, "wait");
  await assert.rejects(a.action("disconnect"), /Retry Disconnect/);
  assert.equal((await dashboard()).hub.withdrawing, true);
  await a.action("disconnect", { forgetLocally: true });
  assert.equal((await a.action("refresh")).hub, null);
});
