import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Ledger, subKey, windowKey } from "../ledger.js";
import { Peer } from "../sync.js";
import { panelReading, withInsights } from "../insights.js";
import type { SharedRecord, SharedWindow } from "../types.js";
// @ts-expect-error The standalone Hub runs as native ESM without TypeScript.
import { Hub } from "../hub/store.mjs";

const week = 7 * 86_400_000;
const start = Date.UTC(2027, 2, 8, 15);
const endpoint = "https://quota.example.test";
const pool = "shared-codex";
type Packet = {
  records: SharedRecord[];
  ack: Pick<SharedWindow, "pool" | "window" | "end" | "version">[];
};

const cleanup: Array<() => void> = [];
afterEach(() => {
  while (cleanup.length) cleanup.pop()!();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function group(env: Record<string, string> = {}) {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(start);
  const network = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("unexpected network I/O"));
  const dir = mkdtempSync(join(tmpdir(), "quota-peer-integration-"));
  const hub = new Hub(join(dir, "hub"), () => Date.now(), env);
  cleanup.push(() => {
    hub.close();
    rmSync(dir, { recursive: true, force: true });
  });
  hub.plan(pool, {
    alice: { cap: 50, devices: { mac: 80, laptop: 20 } },
    bob: { cap: 50, devices: { work: 100 } },
  });

  function computer(member: string, device: string, share: number) {
    const db = new Database(join(dir, device + ".sqlite"));
    cleanup.push(() => db.close());
    const ledger = new Ledger(db);
    const context = {
      provider: "codex",
      host: "private-host-" + device,
      account: device + "@private.invalid",
    };
    const limits = (end: number, used = 60, planLabel?: string) =>
      ledger.limits({
        planLabel,
        ...context,
        at: Date.now(),
        windows: [{ label: "7d", end, used }],
      });
    limits(start + week);
    const key = subKey(context);
    const configure = (budget: number | null) =>
      ledger.configure(key, {
        pool,
        personal: 50,
        device: share,
        enabled: true,
        budget,
      });
    configure(1000);
    const ingest = (id: string, tokens: number, model = "model-a") =>
      ledger.ingest({
        ...context,
        at: Date.now(),
        id,
        tokens,
        input: tokens,
        model,
        threadId: "private-thread-" + id,
        title: "private-title-" + id,
        output: 0,
        reasoning: 0,
        cacheRead: 0,
        cacheWrite: 0,
      });
    const packets: Packet[] = [];
    const transport = { offline: false, loseReply: false, wait: null as Promise<void> | null };
    let secret: string | null = null;
    const request = vi.fn(async (origin: string, path: string, payload: unknown, token?: string) => {
      if (origin !== endpoint) throw new Error("Unexpected origin");
      if (path === "/v1/join") return hub.join((payload as { invite: string }).invite);
      if (path === "/v1/offer") return hub.offer(token, payload);
      if (path === "/v1/accept") return hub.accept(token, payload);
      if (path !== "/v1/sync") throw new Error("Unexpected route");
      const packet = structuredClone(payload as Packet);
      packets.push(packet);
      if (transport.offline) throw new Error("offline");
      const result = hub.sync(token, packet);
      if (transport.wait) await transport.wait;
      if (transport.loseReply) throw new Error("reply lost");
      return result;
    });
    const peer = new Peer(
      ledger,
      {
        read: async () => secret ?? "",
        write: async (value) => {
          secret = value;
        },
      },
      request,
    );
    return {
      peer,
      ledger,
      limits,
      configure,
      ingest,
      packets,
      transport,
      request,
      secret: () => secret,
      connect: async () => {
        await peer.join(endpoint, hub.invite(member, device));
        peer.setReports(true);
      },
      window: () => ledger.windows(Date.now(), member)[0],
      pending: () => db.prepare("SELECT k FROM aq_pending").all().length,
    };
  }

  return { hub, network, computer };
}

describe("Peer, Ledger and Hub over an isolated transport", () => {
  it("shares aggregates for two people, reserves 80/20 on three machines, and reconciles retries exactly once", async () => {
    const { hub, network, computer } = group();
    const mac = computer("alice", "mac", 80);
    const laptop = computer("alice", "laptop", 20);
    const friend = computer("bob", "work", 100);
    expect(mac.ingest("one", 400)).toBe(true);
    expect(mac.ingest("one", 400)).toBe(false);
    friend.ingest("two", 170, "model-b");
    expect(mac.window()).toMatchObject({
      shared: false,
      tokens: 400,
      used: 40,
      allowance: 40,
      blocked: true,
    });
    await mac.peer.sync();
    expect(mac.request).not.toHaveBeenCalled();
    for (const pc of [mac, laptop, friend]) {
      await pc.connect();
      await pc.peer.sync();
      expect(pc.peer.connection()?.error).toBeNull();
    }
    expect(friend.window().members.find((m) => m.member === "alice")).toMatchObject({
      tokens: 400,
      used: 40,
    });
    const { window, end } = mac.packets[0].records[0];
    hub.rebalance({ pool, window, end }, "alice");
    await mac.peer.sync();
    await mac.peer.sync(); // Only one of the devices has acknowledged the temporary hold.
    expect(mac.window().allowance).toBe(40);
    await laptop.peer.sync();
    expect(laptop.window().blocked).toBe(true);
    await laptop.peer.sync();
    await mac.peer.sync();
    expect(mac.window()).toMatchObject({ shared: true, allowance: 48, blocked: false });
    expect(laptop.window()).toMatchObject({ shared: true, allowance: 2, blocked: false });

    mac.transport.offline = true;
    mac.ingest("three", 60, "model-c");
    await mac.peer.sync();
    expect(mac.pending()).toBe(2);
    expect(mac.window()).toMatchObject({ tokens: 460, used: 46, allowance: 48, personalUsed: 46 });
    expect(mac.peer.connection()?.error).toBeTruthy();
    laptop.ingest("four", 10);
    await laptop.peer.sync();
    expect(laptop.window()).toMatchObject({ personalUsed: 41, used: 1, allowance: 2 });
    mac.transport.offline = false;
    mac.transport.loseReply = true;
    await mac.peer.sync();
    expect(mac.pending()).toBe(2);
    mac.transport.loseReply = false;
    await Promise.all([mac.peer.sync(), mac.peer.sync()]);
    expect(mac.pending()).toBe(0);
    await friend.peer.sync();
    expect(mac.window().personalUsed).toBe(47);
    expect(friend.window().personalUsed).toBe(17);
    expect(friend.window().members.find((m) => m.member === "alice")).toMatchObject({
      tokens: 470,
      used: 47,
      models: expect.arrayContaining([
        { model: "model-a", tokens: 410 },
        { model: "model-c", tokens: 60 },
      ]),
    });
    expect(friend.window().sessions).toHaveLength(1);
    expect(friend.window().sessions[0].title).toBe("private-title-two");
    for (const pc of [mac, laptop, friend]) {
      const outbound = JSON.stringify(pc.packets);
      expect(outbound).not.toContain("private");
      expect(outbound).not.toContain(pc.secret()!);
      for (const { records, ack } of pc.packets) {
        for (const record of records)
          expect(Object.keys(record).sort()).toEqual([
            "end",
            "model",
            "pool",
            "seq",
            "tokens",
            "used",
            "window",
          ]);
        for (const item of ack)
          expect(Object.keys(item).sort()).toEqual(["end", "pool", "version", "window"]);
      }
    }
    laptop.ingest("limit", 10);
    expect(laptop.window().blocked).toBe(true);
    expect(mac.window().blocked).toBe(false);
    expect(friend.window().blocked).toBe(false);
    expect(network).not.toHaveBeenCalled();
  });

  it("shares BB-only estimates per model for one full device, without learning from group usage", async () => {
    const { computer, network } = group();
    const mac = computer("alice", "mac", 80);
    const friend = computer("bob", "work", 100);
    for (const pc of [mac, friend]) {
      pc.configure(null);
      await pc.connect();
      pc.ingest("first", 2e6, "gpt-6.2-sol");
      pc.ingest("second", 1e6, "gpt-6.3-astra");
    }
    for (let i = 0; i < 2; i++) {
      await mac.peer.sync();
      await friend.peer.sync();
    }
    const local = withInsights(friend.ledger, friend.window(), true);
    expect(local).toMatchObject({
      tokens: 3e6,
      shared: true,
      source: "unknown",
      split: "waiting",
      used: null,
      personalUsed: null,
    });
    expect(friend.packets.at(-1)?.records).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ model: "gpt-6.2-sol", tokens: 2e6, used: 10 }),
        expect.objectContaining({ model: "gpt-6.3-astra", tokens: 1e6, used: 20 }),
      ]),
    );
    const split = withInsights(mac.ledger, mac.window(), true);
    expect(split).toMatchObject({ tokens: 3e6, shared: true, source: "unknown", used: null });
    expect(split.members).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ member: "bob", tokens: 3e6, used: null }),
        expect.objectContaining({ member: "alice", tokens: 3e6, used: null }),
      ]),
    );
    for (const pc of [mac, friend]) {
      expect(pc.peer.connection()?.error).toBeNull();
      expect(pc.ledger.list("auto:")).toEqual([]);
    }
    expect(network).not.toHaveBeenCalled();
  });

  it("isolates unlike budgets and sends a closed offline period without adding it to the new period", async () => {
    const { computer } = group();
    const mac = computer("alice", "mac", 80);
    const friend = computer("bob", "work", 100);
    await mac.connect();
    await friend.connect();
    mac.ingest("one", 50);
    await mac.peer.sync();
    friend.configure(2000);
    friend.ingest("two", 100);
    await friend.peer.sync();
    expect(friend.peer.connection()?.error).toBeTruthy();
    expect(friend.window().members.find((m) => m.member === "alice")?.tokens ?? 0).toBe(0);
    mac.transport.offline = true;
    mac.ingest("three", 50);
    await mac.peer.sync();
    vi.setSystemTime(start + week + 1);
    mac.limits(start + 2 * week);
    mac.ingest("four", 10);
    mac.transport.offline = false;
    await mac.peer.sync();
    expect(mac.packets.at(-1)?.records).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ end: start + week, tokens: 100 }),
        expect.objectContaining({ end: start + 2 * week, tokens: 10 }),
      ]),
    );
    expect(mac.window()).toMatchObject({ personalUsed: 1, tokens: 10, shared: true });
    expect(mac.pending()).toBe(0);
  });

  it("discards a late reply after disconnect, keeps local sessions and stops outbound traffic", async () => {
    const { computer } = group();
    const laptop = computer("alice", "laptop", 20);
    await laptop.connect();
    laptop.ingest("local", 30);
    await laptop.peer.sync();
    expect(laptop.window().shared).toBe(true);
    let finish!: () => void;
    laptop.transport.wait = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const delayed = laptop.peer.sync();
    await Promise.resolve();
    expect(laptop.packets.length).toBe(2);
    await laptop.peer.disconnect();
    finish();
    await delayed;
    expect(laptop.secret()).toBeNull();
    expect(laptop.peer.connection()).toBeNull();
    expect(laptop.pending()).toBe(0);
    expect(laptop.window()).toMatchObject({
      shared: false,
      tokens: 30,
      members: [],
      sessions: [{ threadId: "private-thread-local", tokens: 30 }],
      policy: { pool: "" },
    });
    await laptop.peer.sync();
    expect(laptop.packets.length).toBe(2);
  });
});

it("ignores idle sliding Antigravity windows until the provider reports a usable reset", async () => {
  const { computer } = group();
  const client = computer("bob", "work", 100);
  await client.connect();
  const initial = client.window();
  const idle = { ...initial, provider: "antigravity-plus", total: 0, start: start, asOf: start };
  client.peer.stage([idle, { ...idle, end: idle.end! + 60000, start: start + 60000, asOf: start + 60000 }]);
  expect(client.pending()).toBe(0);
  client.peer.stage([{ ...idle, asOf: start + 60000 }]);
  expect(client.pending()).toBe(1);
});

describe("private invitation RPC transport", () => {
  const seat = { member: "bob", device: "work", paired: true, pendingUntil: null };
  const token = "a".repeat(43);
  const code = "b".repeat(43);
  function setup(request: () => Promise<unknown>) {
    const db = new Database(":memory:");
    cleanup.push(() => db.close());
    const ledger = new Ledger(db);
    ledger.set("connection", {
      member: "alice",
      device: "mac",
      url: endpoint,
      lastSync: Date.now(),
      error: null,
      inviteTargets: [seat],
    });
    const send = vi.fn(request);
    const peer = new Peer(ledger, { read: async () => token, write: async () => {} }, send);
    return { peer, send, db };
  }
  it("checks the cached target before any request and never exposes raw response errors", async () => {
    const { peer, send, db } = setup(async () => {
      throw Error("private " + token);
    });
    await expect(peer.issueInvite({ ...seat, paired: false })).rejects.toThrow(/target/);
    expect(send).not.toHaveBeenCalled();
    await expect(peer.issueInvite(seat)).rejects.toThrow(/^Invite unavailable\. Refresh and try again\.$/);
    expect(send).toHaveBeenCalledWith(endpoint, "/v1/invite", seat, token);
    expect(db.serialize().includes(token)).toBe(false);
    expect(peer.connection()?.error).toBeNull();
  });
  it("rejects malformed, expired and late replies after disconnect", async () => {
    for (const result of [
      { code: token, expiresAt: Date.now() + 10000 },
      { code, expiresAt: 1 },
      { code: "short", expiresAt: Date.now() + 10000 },
    ]) {
      const { peer } = setup(async () => result);
      await expect(peer.issueInvite(seat)).rejects.toThrow(/Invite unavailable/);
      expect(peer.connection()?.inviteTargets).toEqual([seat]);
    }
    let release!: () => void;
    const waiting = new Promise<void>((resolve) => (release = resolve));
    const { peer, send, db } = setup(async () => {
      await waiting;
      return { code, expiresAt: Date.now() + 10000 };
    });
    const reply = peer.issueInvite(seat);
    await Promise.resolve();
    expect(send).toHaveBeenCalledTimes(1);
    await peer.disconnect();
    release();
    await expect(reply).rejects.toThrow(/Invite unavailable/);
    expect(peer.connection()).toBeNull();
    expect(db.serialize().includes(code)).toBe(false);
  });
  it("drops stale invitation rights on a subsequent sync to an older Hub", async () => {
    const { peer, send } = setup(async () => ({ member: "alice", device: "mac", windows: [] }));
    await peer.sync();
    expect(peer.connection()?.inviteTargets).toBeUndefined();
    await expect(peer.issueInvite(seat)).rejects.toThrow(/target/);
    expect(send).toHaveBeenCalledTimes(1);
  });
  it("remembers invited pools and lets only a Hub-designated device change quotas", async () => {
    const quotas = [{ pool, caps: { alice: 70, bob: 30 } }];
    const { peer, send, db } = setup(async () => ({ pool, caps: { alice: 60, bob: 40 } }));
    await expect(peer.setQuota(pool, { alice: 60, bob: 40 })).rejects.toThrow(/Refresh/);
    expect(send).not.toHaveBeenCalled();
    const ledger = new Ledger(db);
    ledger.set("connection", { ...peer.connection()!, quotas });
    await peer.setQuota(pool, { alice: 60, bob: 40 });
    expect(send).toHaveBeenCalledWith(endpoint, "/v1/quota", { pool, caps: { alice: 60, bob: 40 } }, token);
    expect(peer.connection()?.quotas).toEqual([{ pool, caps: { alice: 60, bob: 40 } }]);
    peer.rememberPool("sub", pool);
    expect(peer.connection()?.pools).toEqual({ sub: pool });

    const failing = setup(async () => {
      throw Error("private " + token);
    });
    new Ledger(failing.db).set("connection", { ...failing.peer.connection()!, quotas });
    await expect(failing.peer.setQuota(pool, { alice: 1, bob: 1 })).rejects.toThrow(/didn’t save/);
    expect(failing.peer.connection()?.quotas).toEqual(quotas);
  });
});

describe("people", () => {
  const caps = { alice: 60, bob: 20, cat: 20 };
  function setup(request: (path: string, payload: unknown) => unknown = () => ({})) {
    const db = new Database(":memory:");
    cleanup.push(() => db.close());
    const ledger = new Ledger(db);
    const connect = (quotas?: { pool: string; caps: Record<string, number> }[], extra = {}) =>
      ledger.set("connection", {
        member: "alice",
        device: "mac",
        url: endpoint,
        lastSync: Date.now(),
        error: null,
        quotas,
        ...extra,
      });
    const send = vi.fn(async (_url: string, path: string, payload: unknown) => request(path, payload));
    const peer = new Peer(ledger, { read: async () => "a".repeat(43), write: async () => {} }, send);
    return { peer, send, connect, ledger };
  }
  it("keeps each color with its person and reuses one only when the palette runs out", () => {
    const { peer, connect } = setup();
    connect();
    const colors = (...members: string[]) =>
      Object.fromEntries(peer.people(["alice", ...members]).map((p) => [p.member, p.color]));
    expect(colors("bob", "cat")).toEqual({ bob: 0, cat: 1 });
    expect(colors("cat")).toEqual({ cat: 1 });
    expect(colors("ann", "bob", "cat")).toEqual({ bob: 0, cat: 1, ann: 2 });
    expect(colors("cat", "d", "e", "f")).toEqual({ cat: 1, d: 3, e: 4, f: 0 });
    expect(colors("cat", "d", "e", "f", "g", "h")).toEqual({ cat: 1, d: 3, e: 4, f: 0, g: 2, h: 5 });
  });
  it("assigns distinct stable slots beyond the fixed palette", () => {
    const { peer, connect } = setup();
    connect();
    const members = ["a", "b", "c", "d", "e", "f", "g", "h"];
    const colors = (ids: string[]) => new Map(peer.people(ids).map((p) => [p.member, p.color]));
    const first = colors(members);
    expect(new Set(first.values()).size).toBe(members.length);
    expect(colors([...members].reverse())).toEqual(first);
    const changed = colors([...members.slice(1), "i"]);
    expect(changed.get("h")).toBe(first.get("h"));
    expect(new Set(changed.values()).size).toBe(members.length);
  });
  it("prefers my private name, falls back to the Hub name and never sends mine", async () => {
    const { peer, connect, send } = setup();
    connect(undefined, { names: { bob: "Bob B." } });
    const name = () => peer.people(["bob", "cat"]).map((p) => p.name);
    expect(name()).toEqual(["Bob B.", "cat"]);
    peer.rename(peer.people(["bob"])[0], "Боря");
    expect(name()).toEqual(["Боря", "cat"]);
    expect(send).not.toHaveBeenCalled();
    await peer.disconnect();
    expect(peer.people(["bob"])).toEqual([]);
    connect(undefined, { names: { bob: "Bob B." } });
    expect(name()).toEqual(["Боря", "cat"]);
    peer.rename(peer.people(["bob"])[0], "");
    expect(name()).toEqual(["Bob B.", "cat"]);
  });
  it("adds and removes people only with the Hub's permission", async () => {
    const reply = (path: string) =>
      path === "/v1/member" ? { member: "dan", device: "bb" } : { member: "bob" };
    const { peer, connect, send } = setup(reply);
    connect();
    await expect(peer.addPerson("Dan", 10, [pool])).rejects.toThrow(/Refresh/);
    await expect(peer.removePerson("bob")).rejects.toThrow(/Refresh/);
    expect(send).not.toHaveBeenCalled();
    connect([{ pool, caps }]); // Quotas alone are not enough.
    await expect(peer.addPerson("Dan", 10, [pool])).rejects.toThrow(/Refresh/);
    expect(send).not.toHaveBeenCalled();
    connect([{ pool, caps }], { admin: true });
    await peer.addPerson("Dan", 10, [pool]);
    expect(send.mock.lastCall!.slice(1, 3)).toEqual(["/v1/member", { name: "Dan", cap: 10, pools: [pool] }]);
    await peer.removePerson("bob");
    expect(send.mock.lastCall!.slice(1, 3)).toEqual(["/v1/member/remove", { member: "bob" }]);
    // A reply about somebody else is not a confirmation.
    await expect(peer.removePerson("cat")).rejects.toThrow(/didn’t remove/);
  });
});

it("sends an incomplete period without confirmed steps as unknown, not zero", async () => {
  const { computer } = group();
  const client = computer("bob", "work", 100);
  await client.connect();
  const window = { ...client.window(), total: 60, tokens: 0 };
  const sent = (incomplete: boolean) => {
    client.peer.stage([{ ...window, incomplete, models: [{ model: "m", tokens: 0 }] as never }]);
    return client.ledger.db.prepare("SELECT * FROM aq_pending").all();
  };
  const unknown = /\\?"used\\?":null/;
  expect(JSON.stringify(sent(true))).toMatch(unknown);
  expect(JSON.stringify(sent(false))).not.toMatch(unknown);
});

it("keeps read-only peers visible without mixing unmatched counters into local limits", async () => {
  const { computer } = group();
  const owner = computer("alice", "mac", 80);
  const guest = computer("bob", "work", 100);
  await owner.connect();
  owner.ingest("one", 100);
  await owner.peer.sync();
  await guest.connect();
  const local = guest.window();
  guest.ledger.configure(local.subscription, { ...local.policy, pool: "" });
  await guest.peer.sync();
  expect(guest.packets[0].records).toEqual([]);
  expect(guest.peer.connection()).toMatchObject({
    error: null,
    receipt: { accepted: 0 },
    remote: [
      {
        pool,
        members: [
          { member: "alice", tokens: 100, used: 10 },
          { member: "bob", lastSeen: null },
        ],
      },
    ],
  });
  expect(guest.peer.people([]).map((m) => m.member)).toEqual(["alice"]);
  expect(guest.window()).toMatchObject({ shared: false, members: [], tokens: 0, blocked: false });
  await owner.peer.sync();
  expect(guest.packets[0]).toMatchObject({ empty: "share-off" });
  expect(owner.peer.connection()?.roster?.[0].members).toContainEqual({
    member: "bob",
    issue: "share-off",
    lastSeen: start,
    cap: 50,
  });
  expect(owner.window().members.find((m) => m.member === "bob")?.lastSeen).toBeNull();
  guest.configure(1000);
  guest.ingest("guest", 80);
  await guest.peer.sync();
  expect(guest.peer.connection()?.remote).toEqual([]);
  await owner.peer.sync();
  expect(owner.window().members.find((m) => m.member === "bob")).toMatchObject({ tokens: 80, used: 8 });
  guest.limits(start + week + 3600000);
  await guest.peer.sync();
  expect(guest.peer.connection()?.remote?.[0].end).toBe(start + week);
  expect(guest.window().members.find((m) => m.member === "alice")?.lastSeen).toBeNull();
  await guest.peer.disconnect();
  expect(guest.peer.connection()).toBeNull();
});

it("retains the incompatible split on unmatched Hub reports", async () => {
  const { computer, hub } = group();
  hub.plan(pool, {
    alice: { cap: 50, devices: { mac: 100 } },
    bob: { cap: 50, devices: { work: 100 } },
  });
  hub.plan("other-codex", { bob: { cap: 100, devices: { work: 100 } } });
  const owner = computer("alice", "mac", 100);
  const guest = computer("bob", "work", 100);
  await owner.connect();
  await guest.connect();
  const period = { pool, window: "7d", end: start + week };
  for (const [client, scale] of [[owner, "a".repeat(16)], [guest, "b".repeat(16)]] as const) {
    hub.sync(client.secret(), {
      records: [{ ...period, model: "model-a", seq: 1, tokens: 100, used: 10 }],
      reports: [{ ...period, tokens: 100, points: 10, meter: 40, at: start, scale, partial: false }],
    });
  }
  const local = guest.window();
  guest.ledger.configure(local.subscription, { ...local.policy, pool: "other-codex" });
  guest.ingest("other-account", 80);
  await guest.peer.sync();
  expect(guest.peer.connection()?.remote).toMatchObject([{ ...period, split: "incompatible", meter: 40 }]);
});

it("keeps automatic Hub reports aligned with a fresh provider poll during continuous use", async () => {
  const client = group().computer("bob", "work", 100);
  client.configure(null);
  await client.connect();
  client.ingest("first", 1e6, "gpt-6.3-astra");
  await client.peer.sync();
  vi.setSystemTime(start + 5000);
  client.ingest("newer", 1e6, "gpt-6.3-astra");
  client.peer.stage([client.window()]);
  await client.peer.sync();
  expect(client.window().tokens).toBe(2e6);
  expect(client.packets.at(-1)?.records).toMatchObject([{ used: 20, tokens: 1e6 }]);
  client.limits(start + week);
  await client.peer.sync();
  expect(client.packets.at(-1)?.records).toMatchObject([{ used: 40, tokens: 2e6 }]);
});

it("classifies transport failures safely and tests health independently of authentication", async () => {
  const client = group().computer("bob", "work", 100);
  await client.connect();
  for (const [err, reason] of [
    [new Error("HTTP 401"), /rejected/],
    [new Error("HTTP 502"), /502/],
    [new Error("private", { cause: { code: "ERR_TLS_CERT_ALTNAME_INVALID" } }), /TLS/],
    [new Error("private", { cause: { code: "ENOTFOUND" } }), /DNS/],
    [new DOMException("private", "TimeoutError"), /timed out/],
  ] as const) {
    client.request.mockResolvedValueOnce({ ok: true }).mockRejectedValueOnce(err);
    await client.peer.checkHub();
    expect(client.request.mock.calls.at(-2)).toEqual([endpoint, "/health", undefined]);
    expect(client.peer.connection()?.probe?.error).toBeNull();
    expect(client.peer.connection()?.error).toMatch(reason);
    expect(JSON.stringify(client.peer.connection())).not.toContain("private");
    expect(client.pending()).toBe(1);
  }
  client.request.mockResolvedValueOnce({ ok: false });
  await client.peer.checkHub();
  expect(client.peer.connection()?.probe?.error).toMatch(/Invalid Hub/);
  expect(client.peer.connection()?.error).toBeNull();
  expect(client.pending()).toBe(0);
});

it("preserves independent estimates from model weights, never by quotas or clipped readings", async () => {
  const { hub, computer } = group();
  hub.plan(pool, { alice: { cap: 85, devices: { mac: 100 } }, bob: { cap: 15, devices: { work: 100 } } });
  const a = computer("alice", "mac", 100),
    b = computer("bob", "work", 100);
  for (const c of [a, b]) {
    c.configure(null);
    c.limits(start + week, 15);
    await c.connect();
  }
  const read = (c: typeof a) => withInsights(c.ledger, c.window());
  a.ingest("first", 1.8e6, "gpt-6.2-sol");
  b.ingest("other", 300000, "gpt-6.3-astra");
  await a.peer.sync();
  expect(read(a)).toMatchObject({ used: null, personalUsed: null, blocked: false, split: "waiting" });
  await b.peer.sync();
  for (let i = 0; i < 3; i++) {
    await a.peer.sync();
    await b.peer.sync();
    expect(read(a)).toMatchObject({
      used: 9,
      personalUsed: 9,
      split: "weighted",
      models: [{ portion: 9 }],
      blocked: false,
    });
    expect(read(b)).toMatchObject({
      used: 6,
      personalUsed: 6,
      split: "weighted",
      sessions: [{ portion: 6 }],
      blocked: false,
    });
    expect(read(b).members).toEqual(read(a).members);
    expect(a.packets.at(-1)).toMatchObject({ reports: [{ points: 9, meter: 15 }] });
    expect(b.packets.at(-1)).toMatchObject({ reports: [{ points: 6, meter: 15 }] });
  }
  a.limits(start + week, 30);
  expect(read(a)).toMatchObject({ split: "waiting", personalUsed: null });
  vi.setSystemTime(start + 121000);
  a.limits(start + week, 15);
  await a.peer.sync();
  expect(read(a)).toMatchObject({ used: null, split: "waiting", blocked: false });
});

it("keeps legacy and view-only diagnostics local until enabled and can withdraw consent", async () => {
  const { computer } = group();
  const c = computer("bob", "work", 100);
  await c.connect();
  const w = c.window();
  c.ledger.configure(w.subscription, { ...w.policy, pool: "" });
  c.peer.setReports(false);
  await c.peer.sync();
  expect(c.packets.at(-1)).toEqual({ records: [], ack: [] });
  expect(c.peer.connection()).toMatchObject({ issue: "share-off", keyStatus: "accepted" });
  c.peer.setReports(true);
  await c.peer.sync();
  expect(c.packets.at(-1)).toMatchObject({ empty: "share-off" });
  c.configure(null);
  c.ingest("active", 1e6, "gpt-6.3-astra");
  await c.peer.sync();
  expect(c.packets.at(-1)).toMatchObject({ reports: [{ points: 20 }] });
  c.peer.setReports(false);
  await c.peer.sync();
  expect(c.packets.at(-1)).not.toHaveProperty("reports");
  expect(c.packets.at(-1)?.records).toHaveLength(1);
});

it("explains missing provider windows and recovers after a Hub downgrade", async () => {
  const { computer } = group();
  const c = computer("bob", "work", 100);
  await c.connect();
  c.ledger.set("sub:" + c.window().subscription, undefined);
  await c.peer.sync();
  expect(c.packets.at(-1)).toEqual({ records: [], ack: [], empty: "no-windows" });
  c.request
    .mockRejectedValueOnce(Error("HTTP 400"))
    .mockResolvedValueOnce({ member: "bob", device: "work", windows: [] });
  await c.peer.sync();
  expect(c.request.mock.calls.at(-1)?.[2]).toEqual({ records: [], ack: [] });
  expect(c.peer.connection()).toMatchObject({ weightedV1: false, error: null, issue: "no-windows" });
});

it("separates an explicit dated zero from an empty upload and keeps the last split dated during a turn", async () => {
  const { hub, computer } = group();
  hub.plan(pool, { alice: { cap: 85, devices: { mac: 100 } }, bob: { cap: 15, devices: { work: 100 } } });
  const a = computer("alice", "mac", 100),
    b = computer("bob", "work", 100);
  for (const c of [a, b]) {
    c.configure(null);
    c.limits(start + week, 15);
    await c.connect();
  }
  a.ingest("first", 3e6, "gpt-6.2-sol");
  await b.peer.sync();
  expect(b.packets.at(-1)).toMatchObject({ records: [{ tokens: 0 }], reports: [{ tokens: 0, points: 0 }] });
  await a.peer.sync();
  expect(withInsights(a.ledger, a.window())).toMatchObject({ split: "weighted", used: 15 });
  vi.setSystemTime(start + 2000);
  a.ingest("new", 1e6, "gpt-6.2-sol");
  await a.peer.sync();
  const view = withInsights(a.ledger, a.window());
  expect(view).toMatchObject({
    used: null,
    split: "waiting",
    members: [{ previousShare: 15, used: null }, { previousShare: 0 }],
  });
  expect(view.members[0].lastSeen).toBe(start + 2000);
  const panel = panelReading(a.ledger, view, undefined, "alice");
  expect(panel).toMatchObject({ split: "weighted", personalUsed: 15, members: [{ used: 15 }, { used: 0 }] });
  expect(view.personalUsed).toBeNull();
  vi.setSystemTime(start + 60000);
  a.limits(start + week, 15);
  const newer = withInsights(a.ledger, a.window());
  expect(newer.personalUsed).toBeNull();
  expect(panelReading(a.ledger, newer, panel, "alice")).toMatchObject({ personalUsed: 15, asOf: start });
  a.limits(start + week, 16);
  expect(panelReading(a.ledger, withInsights(a.ledger, a.window()), panel, "alice").personalUsed).toBeNull();
  expect(panelReading(a.ledger, { ...view, total: 22 }, undefined, "alice").personalUsed).toBeNull();
});

it("lets guests share a separate account by link without disclosing unshared accounts, keys or local aliases", async () => {
  const { computer, hub } = group({ HUB_ADMIN: "alice/mac" });
  hub.plan(pool, { alice: { cap: 85, devices: { mac: 100 } }, bob: { cap: 15, devices: { work: 100 } } });
  const owner = computer("alice", "mac", 100),
    guest = computer("bob", "work", 100);
  for (const client of [owner, guest]) {
    client.configure(null);
    await client.connect();
    await client.peer.sync();
  }
  const ownerSub = owner.window().subscription;
  owner.peer.emails.set(ownerSub, "one@example.org");
  await owner.peer.sync();
  await guest.peer.sync();
  expect(guest.peer.connection()?.roster?.[0]).toMatchObject({ publisher: "alice", provider: "codex" });
  expect(JSON.stringify(guest.peer.connection())).not.toContain("one@example.org");
  owner.peer.shareEmail(ownerSub, "one@example.org");
  await owner.peer.sync();
  await guest.peer.sync();
  expect(guest.peer.connection()?.roster?.[0].email).toBe("one@example.org");
  owner.peer.emails.set(ownerSub, "changed@example.org");
  await owner.peer.sync();
  await guest.peer.sync();
  expect(guest.peer.connection()?.roster?.[0].email).toBeUndefined();
  const ids = [guest.secret(), owner.secret()];
  const add = (client: typeof owner) => {
    const account = { provider: "codex", account: "another", host: "here" };
    client.ledger.limits({ ...account, at: start, windows: [{ label: "7d", end: start + week, used: 15 }] });
    const key = subKey(account);
    client.peer.emails.set(key, "another@example.org");
    return key;
  };
  const sub = add(guest);
  await guest.peer.sync();
  expect(JSON.stringify(guest.packets)).not.toContain("another");
  const link = await guest.peer.offer(sub, "alice", false, "another@example.org");
  const id = guest.ledger.find(sub)!.policy.pool;
  expect(JSON.stringify(guest.peer.connection())).not.toContain(link.code);
  guest.peer.emails.set(sub, "changed@example.org");
  await expect(guest.peer.offer(sub, "alice", false, "another@example.org")).rejects.toThrow("Check the subscription");
  guest.peer.emails.set(sub, "another@example.org");
  await owner.peer.sync();
  expect(JSON.stringify(owner.peer.connection())).not.toContain("another");
  await owner.peer.accept(link.code);
  await owner.peer.sync();
  expect(owner.peer.connection()?.roster?.find((r) => r.pool === id)).toMatchObject({
    publisher: "bob",
    email: "another@example.org",
  });
  expect([guest.secret(), owner.secret()]).toEqual(ids);
  const local = add(owner);
  const opt = owner.ledger.find(local)!.policy;
  owner.ledger.configure(local, { ...opt, pool: id });
  await guest.peer.sync();
  await owner.peer.sync();
  await guest.peer.sync();
  expect(guest.ledger.windows(start, "bob", sub)[0]).toMatchObject({ shared: true, cap: 50 });
  expect(owner.ledger.windows(start, "alice", local)[0].members).toHaveLength(2);
  guest.ledger.configure(sub, { ...guest.ledger.find(sub)!.policy, pool: "" });
  await guest.peer.sync();
  await owner.peer.sync();
  expect(owner.ledger.find(local)!.policy.pool).toBe("");
  expect(JSON.stringify(owner.peer.connection()?.roster)).not.toContain(id);
  expect(owner.ledger.windows(start, "alice", local)[0].shared).toBe(false);
});

it("retains the last comparable report through missing peer updates without sending it back", async () => {
  const { hub, computer } = group();
  hub.plan(pool, { alice: { cap: 85, devices: { mac: 100 } }, bob: { cap: 15, devices: { work: 100 } } });
  const a = computer("alice", "mac", 100),
    b = computer("bob", "work", 100);
  for (const c of [a, b]) {
    c.configure(null);
    c.limits(start + week, 15);
    await c.connect();
  }
  a.ingest("one", 1000000, "gpt-6.2-sol");
  b.ingest("two", 100000, "gpt-6.3-astra");
  await b.peer.sync();
  await a.peer.sync();
  const key = "hubwin:" + windowKey(pool, a.window().label, start + week);
  const last = () => a.ledger.get<SharedWindow>(key)?.savedSplit;
  expect(last()).toEqual({ at: start, total: 15, shares: [5, 2], counts: [1000000, 100000] });
  vi.setSystemTime(start + 121000);
  a.limits(start + week, 16);
  await a.peer.sync();
  expect(a.window().split).toBe("waiting");
  expect(last()).toEqual({ at: start, total: 15, shares: [5, 2], counts: [1000000, 100000] });
  expect(JSON.stringify(a.packets)).not.toContain("savedSplit");
  a.limits(start + week, 10);
  await a.peer.sync();
  expect(last()).toBeUndefined();
});

it.each(["offline", "loseReply"] as const)("retains the publisher key and stops uploads on %s during disconnect", async (failure) => {
  const { computer, hub } = group({ HUB_ADMIN: "alice/mac" });
  const owner = computer("alice", "mac", 80);
  await owner.connect();
  await owner.peer.sync();
  const key = owner.secret()!;
  const sub = owner.window().subscription;
  owner.peer.emails.set(sub, "one@example.org");
  owner.peer.shareEmail(sub, "one@example.org");
  await owner.peer.sync();
  expect(hub.sync(key, { records: [] }).roster[0].email).toBe("one@example.org");
  owner.transport[failure] = true;
  await expect(owner.peer.disconnect()).rejects.toThrow("Retry Disconnect");
  expect(owner.secret()).toBe(key);
  expect(owner.peer.connection()?.withdrawing).toBe(true);
  const packets = owner.packets.length;
  owner.transport[failure] = false;
  await owner.peer.sync();
  expect(owner.packets).toHaveLength(packets);
  await owner.peer.disconnect();
  expect(owner.peer.connection()).toBeNull();
  expect(owner.secret()).toBeNull();
  expect(hub.sync(key, { records: [] }).roster[0].email).toBeUndefined();
});

it("allows explicit local removal after a publisher cannot withdraw", async () => {
  const owner = group({ HUB_ADMIN: "alice/mac" }).computer("alice", "mac", 80);
  await owner.connect();
  await owner.peer.sync();
  owner.transport.offline = true;
  await expect(owner.peer.disconnect(true)).rejects.toThrow("Retry Disconnect");
  await owner.peer.disconnect(true);
  expect(owner.secret()).toBeNull();
  expect(owner.peer.connection()).toBeNull();
});

describe("invitation account matching", () => {
  async function pair(automatic = true, legacy = false, early: boolean | "empty" = false) {
    const { hub, computer } = group({ HUB_ADMIN: "alice/mac" });
    hub.plan(pool, { alice: { cap: 85, devices: { mac: 100 } }, bob: { cap: 15, devices: { work: 100 } } });
    const owner = computer("alice", "mac", 100);
    const guest = computer("bob", "work", 100);
    owner.configure(null);
    const local = guest.window();
    guest.ledger.configure(local.subscription, { ...local.policy, budget: null, pool: "" });
    await owner.connect();
    if (early === "empty") hub.sync(owner.secret(), { records: [], catalog: [] });
    if (!early) {
      await owner.peer.sync();
      await owner.peer.sync();
    }
    const code = hub.invite("bob", "work");
    await guest.peer.join(endpoint, code, {}, automatic);
    if (legacy) {
      const c = guest.peer.connection()!;
      delete c.autoPools;
      guest.ledger.set("connection", { ...c, pools: { codex: pool }, lastSync: start - 1000 });
    }
    const match = (host = "guest") => {
      const account = { provider: "codex", host, account: owner.window().account };
      guest.ledger.limits({ ...account, at: start, windows: [{ label: "7d", end: start + week, used: 37 }] });
      return subKey(account);
    };
    return { owner, guest, match, hub };
  }
  it.each([true, false])(
    "survives an empty catalog before joining by bare code (upgrade %s)",
    async (legacy) => {
      const { guest, owner, match } = await pair(true, legacy, "empty");
      const key = match();
      if (legacy) guest.ledger.set("connection", { ...guest.peer.connection(), pools: undefined });
      await guest.peer.sync();
      expect(guest.ledger.find(key)!.policy.pool).toBe("");
      expect(guest.peer.connection()!.roster).toEqual([]);
      await owner.peer.sync();
      await owner.peer.sync();
      await guest.peer.sync();
      if (legacy) {
        expect(guest.packets.every((p) => !p.records.length)).toBe(true);
        expect(guest.peer.connection()!.suggestions).toEqual([pool]);
        guest.peer.confirmMatches();
        await guest.peer.sync();
      }
      expect(guest.ledger.find(key)!.policy.pool).toBe(pool);
    },
  );
  it("keeps invited pools until publication, and only resumes the original identity", async () => {
    const { owner, guest, match, hub } = await pair(true, false, true);
    const key = match();
    const linked = () => guest.ledger.find(key)!.policy.pool;
    await guest.peer.sync();
    expect(linked()).toBe("");
    await owner.peer.sync();
    await owner.peer.sync();
    await guest.peer.sync();
    expect(linked()).toBe(pool);
    const suspend = async (fingerprint?: string) => {
      hub.sync(owner.secret(), {
        records: [],
        catalog: [{ pool, provider: "codex", ...(fingerprint && { match: fingerprint }) }],
      });
      await guest.peer.sync();
      expect(linked()).toBe("");
      await guest.peer.sync();
      expect(guest.packets.at(-1)?.records).toEqual([]);
    };
    await suspend();
    await owner.peer.sync();
    await guest.peer.sync();
    expect(linked()).toBe(pool);
    await suspend("0".repeat(64));
    await owner.peer.sync();
    await guest.peer.sync();
    expect(linked()).toBe("");
  });
  it("shows the matching invite cap even in view only without changing the local limit", async () => {
    const { guest, match } = await pair(false);
    const key = match();
    await guest.peer.sync();
    expect(guest.peer.connection()?.invitedCaps?.[key]).toBe(15);
    expect(guest.ledger.find(key)!.policy).toMatchObject({ pool: "", personal: 50 });
    expect(guest.peer.connection()?.suggestions).toEqual([]);
  });
  it("requires confirmation for a legacy invite with a skipped checkbox", async () => {
    const { guest, match } = await pair(true, true);
    const key = match();
    await guest.peer.sync();
    await guest.peer.sync();
    expect(guest.packets.every((p) => !p.records.length)).toBe(true);
    expect(guest.ledger.find(key)!.policy.pool).toBe("");
    expect(guest.peer.connection()!.suggestions).toEqual([pool]);
    guest.peer.confirmMatches();
    await guest.peer.sync();
    expect(guest.peer.connection()).toMatchObject({ reportsEnabled: true, receipt: { accepted: 1 } });
    expect(guest.ledger.find(key)!.policy.pool).toBe(pool);
  });
  it("syncs a late exact BB match and cap immediately after joining", async () => {
    const { owner, guest, match } = await pair();
    await guest.peer.sync();
    expect(guest.packets.at(-1)?.records).toEqual([]);
    expect(JSON.stringify(owner.packets)).not.toContain(owner.window().account);
    expect(JSON.stringify(guest.peer.connection())).not.toContain('"match"');
    const key = match();
    const w = () => guest.ledger.windows(start, "bob", key)[0];
    await guest.peer.sync();
    expect(w()).toMatchObject({ shared: true, cap: 15, policy: { pool } });
    expect(guest.peer.connection()).toMatchObject({ reportsEnabled: true, receipt: { accepted: 1 } });
    expect(
      guest.ledger
        .subscriptions()
        .filter((s) => s.key !== key)
        .map((s) => s.policy.pool),
    ).toEqual([""]);
    guest.ledger.configure(key, { ...w().policy, pool: "" });
    guest.peer.rememberPool(key, pool);
    await guest.peer.sync();
    await guest.peer.sync();
    expect(w().policy.pool).toBe("");
    expect(guest.packets.at(-1)?.records).toEqual([]);
  });
  it.each(["view only", "ambiguous", "desktop", "email conflict", "stale", "withdrawn"])(
    "does not upload on %s",
    async (scenario) => {
      const { guest, owner, match } = await pair(scenario !== "view only");
      const key = match();
      const s = guest.ledger.find(key)!;
      if (scenario === "ambiguous") match("another host");
      if (scenario === "desktop") guest.ledger.configure(key, { ...s.policy, includeDesktop: true });
      if (scenario === "email conflict") {
        owner.peer.emails.set(owner.window().subscription, "owner@example.org");
        owner.peer.shareEmail(owner.window().subscription, "owner@example.org");
        guest.peer.emails.set(key, "guest@example.org");
        await owner.peer.sync();
      }
      if (scenario === "stale") vi.setSystemTime(start + 181000);
      if (scenario === "withdrawn") {
        owner.ledger.configure(owner.window().subscription, { ...owner.window().policy, pool: "" });
        await owner.peer.sync();
      }
      await guest.peer.sync();
      expect(guest.ledger.find(key)!.policy.pool).toBe("");
      expect(guest.packets.every((p) => !p.records.length)).toBe(true);
    },
  );
});

it("keeps the same shared plan scale through an unpriced model without enabling quota decisions", async () => {
  const { hub, computer } = group();
  hub.plan(pool, { alice: { cap: 60, devices: { mac: 100 } }, bob: { cap: 40, devices: { work: 100 } } });
  const a = computer("alice", "mac", 100), b = computer("bob", "work", 100);
  for (const c of [a, b]) {
    c.configure(null);
    await c.connect();
  }
  a.ingest("unpriced", 50000, "no-known-rate");
  b.ingest("priced", 200000, "gpt-6.3-astra");
  await a.peer.sync();
  await b.peer.sync();
  await a.peer.sync();
  const report = (c: typeof a) =>
    (c.packets.at(-1) as Packet & { reports: { scale: string; points: number | null }[] }).reports[0];
  expect(report(a).points).toBeNull();
  expect(report(b).points).toBe(4);
  expect(report(a).scale).toBe(report(b).scale);
  for (const c of [a, b]) {
    const row = withInsights(c.ledger, c.window());
    expect(row).toMatchObject({ split: "waiting", personalUsed: null, blocked: false,
      members: [{ used: null }, { used: null, independent: 4 }] });
    expect(row.members[0].independent).toBeUndefined();
  }
});

it.each([false, true])("keeps an over-meter Pro estimate out of the split without rescaling it, unknown=%s", async (unknown) => {
  const { hub, computer } = group();
  hub.plan(pool, { alice: { cap: 70, devices: { mac: 100 } }, bob: { cap: 30, devices: { work: 100 } } });
  const a = computer("alice", "mac", 100), b = computer("bob", "work", 100);
  for (const c of [a, b]) {
    c.configure(null);
    c.limits(start + week, 10, "Pro");
    await c.connect();
  }
  a.ingest("known", 9600000, "gpt-6.3-astra"); // 24% by the plan prior alone
  if (unknown) a.ingest("child", 10000, "unknown");
  b.ingest("other", 800000, "gpt-6.3-astra");
  await a.peer.sync();
  await b.peer.sync();
  await a.peer.sync();
  const view = () => panelReading(a.ledger, withInsights(a.ledger, a.window()), undefined, "alice");
  const row = view();
  expect(row.meterCosts).toBeUndefined();
  expect(row.localEstimate).toBeUndefined();
  expect(row).toMatchObject({ split: "waiting", blocked: false, personalUsed: null,
    members: [{ used: null }, { used: null, independent: 2 }] });
  expect(a.packets.at(-1)).toMatchObject({ reports: [{ meter: 10, points: null }] });
  expect(a.packets.at(-1)?.records.every((r) => r.used == null)).toBe(true);
  for (const c of [a, b]) c.limits(start + week, 36, "Pro");
  await b.peer.sync();
  await a.peer.sync();
  if (unknown) {
    const panel = view();
    expect(panel).toMatchObject({ localEstimate: 24, partialLocal: true, personalUsed: null, blocked: false });
    expect(panel.models.find((r) => r.model === "unknown")?.portion).toBeUndefined();
    expect(panel.models.find((r) => r.model === "gpt-6.3-astra")?.portion).toBe(24);
    expect(a.packets.at(-1)).toMatchObject({ reports: [{ points: null }] });
    expect(withInsights(a.ledger, a.window()).localEstimate).toBeUndefined();
    for (const bad of [{ stale: true }, { incomplete: true }, { deviceShare: 50 }, { asOf: start - 1 }])
      expect(panelReading(a.ledger, { ...a.window(), ...bad }, undefined, "alice").localEstimate).toBeUndefined();
  } else {
    expect(view()).toMatchObject({ split: "weighted", personalUsed: 24 });
  }
  expect(a.ledger.list("auto:")).toEqual([]);
});

it("prefers the guest's own weighted Astra subset to the publisher's average cost", async () => {
  const { computer, hub } = group({ HUB_ADMIN: "alice/mac" });
  hub.plan(pool, { alice: { cap: 85, devices: { mac: 100 } }, bob: { cap: 15, devices: { work: 100 } } });
  const a = computer("alice", "mac", 100), b = computer("bob", "work", 100);
  for (const c of [a, b]) {
    c.configure(null);
    c.limits(start + week, 25, "Pro");
    await c.connect();
    await c.peer.sync();
  }
  const model = "gpt-6.3-astra";
  a.ingest("input", 800000, model);
  b.ledger.ingest({
    provider: "codex", host: "private-host-work", account: "work@private.invalid",
    id: "cached", threadId: "private-thread", at: start, model, tokens: 800000, cacheRead: 800000,
    input: 0, output: 0, cacheWrite: 0, reasoning: 0,
  });
  b.ingest("unidentified", 100000, "unknown");
  await a.peer.sync();
  await b.peer.sync();
  await b.peer.sync();
  await a.peer.sync();
  expect(b.packets.at(-1)).toMatchObject({ reports: [{ points: null, partial: true,
    reference: [{ model, points: 0.1, tokens: 800000 }] }] });
  expect(b.packets.at(-1)?.records.every((row) => row.used === null)).toBe(true);
  for (const c of [a, b]) {
    const w = withInsights(c.ledger, c.window());
    const guest = w.members.find((m) => m.member === "bob")!;
    expect(guest).toMatchObject({ independent: 0.1, partialEstimate: true, used: null });
    expect(guest.projected).toBeUndefined();
    expect(w).toMatchObject({ split: "waiting", personalUsed: null, blocked: false });
  }
  b.peer.setReports(false);
  await b.peer.sync();
  expect(b.packets.at(-1)).not.toHaveProperty("reports");
  await a.peer.sync();
  const peer = a.window().members.find((m) => m.member === "bob")!;
  expect(peer.independent).toBeUndefined();
  expect(peer.lastEstimate).toMatchObject({ at: start, used: 0.1, partial: true });
});

it.each([false, true])("retries a matched pool after a Hub downgrade (review override %s)", async override => {
  const { computer, hub } = group();
  const c = computer("bob", "work", 100);
  c.configure(null);
  await c.connect();
  c.ingest("known", 1e6, "gpt-6.3-astra");
  c.ingest("unpriced", 10, "unknown");
  if (override) {
    const w = c.window();
    c.ledger.configure(w.subscription, {
      ...w.policy, modelWeights: { "codex-auto-review": { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 } },
    });
  }
  c.ingest("review", 15, "codex-auto-review");
  const match = "a".repeat(64);
  c.ledger.set("connection", { ...c.peer.connection(), activityV1: true, bindings: { [pool]: match } });
  hub.db.prepare("INSERT INTO account_matches VALUES (?,?)").run(pool, match);
  const send = c.request.getMockImplementation()!;
  c.request.mockRejectedValueOnce(Error("HTTP 400")).mockImplementationOnce(async (...args) => {
    const { activityV1, ...legacy } = await send(...args);
    return legacy;
  });
  const before = c.request.mock.calls.length;
  await c.peer.sync();
  const [first, second] = c.request.mock.calls.slice(before).map(call => call[2] as {
    reports: unknown[]; records: { match?: string }[];
  });
  expect(first).toMatchObject({ reports: [{ activity: { unpriced: override ? 10 : 25 } }] });
  expect(second).toMatchObject({ reports: [{ points: null }] });
  expect(second.reports[0]).not.toHaveProperty("activity");
  expect(second.records).toEqual(first.records);
  expect(second.records[0].match).toBe(match);
  expect(c.peer.connection()).toMatchObject({ error: null, activityV1: false });
});

it("can fall back to counters alone on a legacy unbound Hub", async () => {
  const c = group().computer("bob", "work", 100);
  c.configure(null);
  await c.connect();
  c.ingest("known", 1e6, "gpt-6.3-astra");
  c.ingest("unpriced", 10, "unknown");
  c.ledger.set("connection", { ...c.peer.connection(), activityV1: true });
  c.request.mockRejectedValueOnce(Error("HTTP 400")).mockRejectedValueOnce(Error("HTTP 400"));
  const before = c.request.mock.calls.length;
  await c.peer.sync();
  const calls = c.request.mock.calls.slice(before).map(call => call[2]);
  expect(calls).toHaveLength(3);
  expect(calls[2]).toEqual({ records: expect.any(Array), ack: expect.any(Array) });
  expect(c.peer.connection()).toMatchObject({ error: null });
});

it("retains a dated self projection through publisher silence without a saved split", async () => {
  const { computer, hub } = group({ HUB_ADMIN: "alice/mac" });
  hub.plan(pool, { alice: { cap: 70, devices: { mac: 100 } }, bob: { cap: 30, devices: { work: 100 } } });
  const publisher = hub.join(hub.invite("alice", "mac")).token;
  const key = { pool, window: "7d", end: start + week };
  const model = "gpt-6.3-astra";
  const publish = (seq: number, meter: number, points: number) => hub.sync(publisher, {
    catalog: [{ pool, provider: "codex" }],
    records: [{ ...key, seq, tokens: 1000, model, used: null }],
    reports: [{ ...key, tokens: 1000, points: null, partial: true, meter, at: Date.now(),
      scale: "a".repeat(16), reference: [{ model, tokens: 1000, points }] }],
  });
  publish(1, 30, 10);
  const b = computer("bob", "work", 100);
  b.configure(null);
  b.limits(key.end, 30);
  b.ingest("named", 200, model);
  b.ingest("other", 20, "unknown");
  await b.connect();
  const poll = async (seconds: number, total: number) => {
    vi.setSystemTime(start + seconds * 1000);
    b.limits(key.end, total);
    await b.peer.sync();
    const w = b.window();
    expect(w).toMatchObject({ split: "waiting", personalUsed: null, blocked: false });
    const stored = b.ledger.list<SharedWindow>("hubwin:")[0];
    expect(stored.savedSplit).toBeUndefined();
    expect(stored.lastActivity).toBeUndefined();
    return w.members.find(m => m.member === "bob")!;
  };
  for (const t of [0, 119, 120])
    expect(await poll(t, 30)).toMatchObject({ independent: 2, projected: true, partialEstimate: true });
  const stale = await poll(121, 31);
  expect(stale.independent).toBeUndefined();
  expect(stale.lastEstimate).toEqual({ at: start + 120000, total: 30, used: 2, partial: true });
  expect((await poll(170, 31)).lastEstimate).toEqual(stale.lastEstimate);
  publish(2, 31, 15);
  expect(await poll(171, 31)).toMatchObject({ independent: 3, lastEstimate: { used: 3, at: start + 171000 } });
  expect(JSON.stringify(b.packets)).not.toContain("lastEstimate");
  b.peer.setReports(false);
  await b.peer.sync();
  expect(b.window().members.find(m => m.member === "bob")?.lastEstimate).toBeUndefined();
});
