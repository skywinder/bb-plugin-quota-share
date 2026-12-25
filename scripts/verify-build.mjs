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
  const hub = new Hub(join(dir, "hub"));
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
  async function client(member, device, amounts) {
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
    const action = (type, params = {}) => harness.callRpc("action", { type, ...params });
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
    const invite = hub.invite(member, device);
    const joined = await action("join", { url, invite });
    assert.equal(joined.hub.error, null);
    assert.equal(joined.hub.device, device);
    assert(!JSON.stringify(joined).includes(invite));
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
    return { action, dispatch };
  }
  const a = await client("alex", "desktop", [400, 80]);
  const b = await client("alex", "laptop", [50, 30]);
  const friend = await client("max", "work", [100, 140]);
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
  hub.revoke("alex", "desktop");
  const offline = await a.action("refresh");
  assert.match(offline.hub.error, /rejected/);
  assert.equal((await a.dispatch("codex")).action, "wait");
  await a.action("disconnect");
  assert.equal((await a.action("refresh")).hub, null);
});
