import { waitingForUsage, reasons, splits, type UploadIssue } from "./types.js";
import { originOnly } from "./invite.js";
import { resolve4 } from "node:dns";
import { request } from "node:https";
import { Readable } from "node:stream";
import { withInsights } from "./insights.js";
import { weightSignature } from "./weights.js";
import { z } from "zod";
import { Ledger, windowKey, type LocalWindow } from "./ledger.js";
import type { Dashboard, InviteTarget, IssuedInvite, Person, SharedRecord, SharedWindow } from "./types.js";
import { createHash } from "node:crypto";

const id = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/);
const pct = z.number().min(0).max(100);
const counter = z.number().int().nonnegative();
const identity = z.object({ member: id, device: id });
export const inviteTarget = z.strictObject({
  member: id,
  device: id,
  paired: z.boolean(),
  pendingUntil: counter.nullable(),
});
export const issuedInvite = z.strictObject({
  code: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  expiresAt: counter,
});
// Present only for the device the Hub operator put in charge.
export const quotaPlan = z.object({ pool: id, caps: z.record(id, pct) });
export const displayName = z
  .string()
  .trim()
  .min(1)
  .max(40)
  .regex(/^[^\p{C}\p{Zl}\p{Zp}]+$/u);
const joinResponse = identity.extend({
  weightedV1: z.boolean().optional(),
  token: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
});
export const issue = z.enum(reasons);
export const split = z.enum(splits);
const seatSummary = z.object({ issue: issue.optional(), member: id, cap: pct, lastSeen: counter.nullable() });
export const roster = z.array(z.object({ pool: id, members: z.array(seatSummary) }));
export const receipt = z.object({
  accepted: counter,
  expired: counter,
  excluded: counter,
  outdated: counter,
});
export const remote = z.array(
  z.object({
    pool: id,
    window: z.string().min(1).max(100),
    end: counter,
    members: z.array(seatSummary.extend({ used: pct.nullable(), tokens: counter })),
  }),
);
const response = identity.extend({
  weightedV1: z.boolean().optional(),
  roster: roster.optional(),
  receipt: receipt.optional(),
  rejected: z.array(counter).max(2048).optional(),
  inviteTargets: z.array(inviteTarget).optional(),
  quotas: z.array(quotaPlan).optional(),
  names: z.record(id, displayName).optional(),
  admin: z.boolean().optional(),
  windows: z.array(
    z.object({
      pool: id,
      window: z.string().min(1).max(100),
      end: counter,
      split: split.optional(),
      version: counter,
      allowance: pct,
      deviceShare: pct,
      cap: pct,
      members: z.array(
        z.object({
          member: id,
          cap: pct,
          used: pct.nullable(),
          independent: pct.optional(),
          tokens: counter,
          lastSeen: counter.nullable(),
          models: z.array(z.object({ model: z.string().max(128), tokens: counter })),
        }),
      ),
    }),
  ),
});
type Connection = NonNullable<Dashboard["hub"]>;
type Ack = Pick<SharedWindow, "pool" | "window" | "end" | "version">;
type Report = Pick<SharedRecord, "pool" | "window" | "end" | "tokens"> & {
  scale: string;
  at: number;
  meter: number | null;
  points: number | null;
  partial: boolean;
};
type Packet = { records: SharedRecord[]; ack: Ack[]; reports?: Report[]; empty?: UploadIssue };

function explainEmpty(windows: LocalWindow[]): UploadIssue {
  if (!windows.length) return "no-windows";
  const selected = windows.filter((w) => w.policy.pool);
  if (!selected.length) return "share-off";
  const dated = selected.filter((w) => w.end);
  if (!dated.length) return "no-reset";
  if (dated.every(waitingForUsage)) return "idle";
  if (dated.some((w) => w.mac || w.policy.includeDesktop || w.sessions.some((r) => r.origin)))
    return "consent";
  return "changed";
}

function uploadView(ledger: Ledger, w: LocalWindow) {
  return withInsights(ledger, w, false, undefined, undefined, true);
}
type TokenStore = {
  read(): Promise<string>;
  write(secret: string | null): Promise<void>;
};

// Only operator-defined aliases, model identifiers and window labels can leave BB.
function publicLabel(value: string, max: number) {
  if (
    value.length <= max &&
    value === value.trim() &&
    /^[\p{L}\p{N}][\p{L}\p{N} .:_+\-()/·]*$/u.test(value) &&
    !value.includes("://")
  )
    return value;
  return "id-" + createHash("sha256").update(value).digest("hex").slice(0, 16);
}
function wireLabel(w: LocalWindow) {
  const budget = w.budget ?? w.policy.budget;
  // Keep raw counters intact. Different unit scales never share an allowance.
  if (budget && w.policy.unit === "weighted") {
    const scale = createHash("sha256").update(weightSignature(w.policy)).digest("hex").slice(0, 16);
    return publicLabel(w.label + " · W" + budget + "-" + scale, 100);
  }
  return publicLabel(w.label + (budget ? " · T" + budget : ""), 100);
}
// A newly created public Hub can temporarily have a negative system cache
// entry. Query the configured DNS resolver only on a lookup miss, before any
// bytes were sent. Never retry a completed request, a TLS failure or a redirect.
// Keep the original hostname for SNI, certificate verification and HTTP Host.
async function send(
  url: URL,
  headers: Record<string, string>,
  body: string | undefined,
  signal: AbortSignal,
) {
  const method = body === undefined ? "GET" : "POST";
  try {
    return await fetch(url.href, { method, headers, body, redirect: "error", signal });
  } catch (error) {
    const cause =
      error instanceof Error ? (error.cause as NodeJS.ErrnoException & { hostname?: string }) : undefined;
    if (
      cause?.code !== "ENOTFOUND" ||
      cause.hostname !== url.hostname ||
      !/^[a-z0-9-]+(?:[.][a-z0-9-]+)+[.][a-z]{2,}$/i.test(url.hostname) ||
      /[.](?:local|localhost|internal|home|lan|arpa|ts[.]net)$/i.test(url.hostname) ||
      signal.aborted ||
      process.env.HTTPS_PROXY ||
      process.env.https_proxy
    )
      throw error;
    return new Promise<Response>((resolve, reject) => {
      const req = request(
        url,
        {
          method,
          headers,
          signal,
          agent: false,
          rejectUnauthorized: true,
          lookup: (name, opts, cb) =>
            resolve4(name, (err, addrs) => {
              if (err || !addrs?.length) return cb(err ?? new Error("DNS"), "", 4);
              cb(null, opts.all ? addrs.map((address) => ({ address, family: 4 })) : addrs[0], 4);
            }),
        },
        (response) => {
          const status = response.statusCode;
          if (status !== 200) {
            response.destroy();
            reject(Error("HTTP " + status));
            return;
          }
          resolve(new Response(Readable.toWeb(response) as ReadableStream<Uint8Array>));
        },
      );
      req.on("error", reject);
      req.end(body);
    });
  }
}

async function post(url: string, path: string, payload: unknown, token?: string) {
  const res = await send(
    new URL(originOnly(url) + path),
    {
      ...(payload !== undefined && { "Content-Type": "application/json" }),
      ...(token ? { Authorization: "Bearer " + token } : {}),
    },
    JSON.stringify(payload),
    AbortSignal.timeout(path === "/health" ? 4500 : 9000),
  );
  if (!res.ok) {
    await res.body?.cancel();
    throw Error("HTTP " + res.status);
  }
  if (!res.body) throw Error("empty");
  const reader = res.body.getReader(),
    decoder = new TextDecoder();
  let size = 0,
    data = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 2_097_152) throw Error("size");
      data += decoder.decode(value, { stream: true });
    }
    return JSON.parse(data + decoder.decode());
  } finally {
    await reader.cancel().catch(() => {});
  }
}

// Never surface raw fetch, validation or SQLite errors. They may contain
// headers, local paths or an untrusted response body.
function failure(error: unknown) {
  const e = error instanceof Error ? error : new Error();
  const code = String(
    (e.cause as NodeJS.ErrnoException | undefined)?.code ?? (e as NodeJS.ErrnoException).code ?? "",
  );
  if (e.message === "secret") return "Device key missing. Reconnect to Hub.";
  if (e.message === "identity") return "Unexpected Hub identity. Check the server and reconnect.";
  if (e.message === "HTTP 401") return "Device key rejected (HTTP 401). Reconnect to Hub.";
  if (/^HTTP [0-9]{3}$/.test(e.message))
    return "Hub returned " + e.message + ". Check the service and proxy.";
  if (/ENOTFOUND|EAI_AGAIN|ENODATA/.test(code))
    return "DNS lookup failed. Check the Hub address and network.";
  if (/TLS|CERT|SSL|SELF_SIGNED/.test(code))
    return "TLS verification failed. Check the Hub certificate and clock.";
  if (/TIMEOUT|ETIMEDOUT/.test(code) || e.name === "TimeoutError" || e.name === "AbortError")
    return "Hub timed out. Check the network and retry.";
  if (code === "ECONNREFUSED") return "Connection refused. Check the Hub service and port.";
  if (e instanceof SyntaxError || e instanceof z.ZodError || ["size", "empty", "receipt"].includes(e.message))
    return "Invalid Hub response. Check the proxy and Hub version.";
  return "Hub sync failed. Check the network and retry.";
}

// Names given on this BB and the color slots, kept per Hub across reconnects.
type Labels = { names: Record<string, string>; slots: Record<string, number> };
const PALETTE = 5;

export class Peer {
  private pending?: Promise<void>;
  private epoch = 0;
  // A user can replace a secret through BB settings between heartbeats.
  // Only the exact key verified in this process gets an accepted badge.
  private verified?: string;
  async keyState() {
    const key = await this.secrets.read();
    return {
      stored: !!key,
      verified: !!key && this.verified === createHash("sha256").update(key).digest("hex"),
    };
  }
  private pendingEpoch = 0;
  constructor(
    readonly ledger: Ledger,
    private secrets: TokenStore,
    private request: typeof post = post,
  ) {}
  connection(): Connection | null {
    return this.ledger.get<Connection>("connection") ?? null;
  }
  async join(url: string, invite: string, pools: Record<string, string> = {}) {
    if (this.connection()) throw Error("Disconnect the current Hub first.");
    const origin = originOnly(url);
    const joined = await this.request(origin, "/v1/join", { invite })
      .then((v) => joinResponse.parse(v))
      .catch((error) => {
        if (!(error instanceof Error && error.message === "HTTP 401")) throw Error(failure(error));
        throw Error("Couldn’t connect. A link works once for 15 minutes. If it’s older, ask for a new one.");
      });
    try {
      await this.secrets.write(joined.token);
      if ((await this.secrets.read()) !== joined.token) throw Error();
    } catch {
      throw Error("Invite accepted but BB could not save the device key. Ask for a new invite.");
    }
    this.epoch++;
    this.ledger.set("connection", {
      url: origin,
      member: joined.member,
      device: joined.device,
      ...(joined.weightedV1 && { weightedV1: true }),
      lastSync: null,
      error: null,
      ...(Object.keys(pools).length && { pools }),
    });
  }
  setReports(enabled: boolean) {
    const c = this.connection();
    if (!c) throw Error("Connect Hub first.");
    this.invalidate();
    this.ledger.set("connection", { ...c, reportsEnabled: enabled });
  }
  // Turning Share off and on again must find the same pool.
  rememberPool(subscription: string, pool: string) {
    const c = this.connection();
    if (c) this.ledger.set("connection", { ...c, pools: { ...c.pools, [subscription]: pool } });
  }
  private labels(c: Connection): Labels {
    return this.ledger.get<Labels>("people:" + c.url) ?? { names: {}, slots: {} };
  }
  // Everyone but me. A color never moves while its person is around, and one is
  // reused only when the palette runs out. Beyond that, people share the last slot.
  people(members: Iterable<string>): Person[] {
    const c = this.connection();
    if (!c) return [];
    const present = new Set(
      [
        ...members,
        ...(c.roster ?? []).flatMap((p) => p.members.map((m) => m.member)),
        ...(c.remote ?? []).flatMap((w) => w.members.map((m) => m.member)),
        ...(c.quotas ?? []).flatMap((q) => Object.keys(q.caps)),
      ].concat((c.inviteTargets ?? []).map((t) => t.member)),
    );
    present.delete(c.member);
    const { names, slots } = this.labels(c);
    const next = { ...slots };
    for (const member of [...present].sort()) {
      if (next[member] !== undefined) continue;
      const free = () =>
        Array.from({ length: PALETTE }, (_, i) => i).find((i) => !Object.values(next).includes(i));
      if (free() === undefined) {
        const gone = Object.keys(next).find((m) => !present.has(m));
        if (gone) delete next[gone];
      }
      const slot = free();
      if (slot !== undefined) next[member] = slot;
    }
    if (JSON.stringify(next) !== JSON.stringify(slots))
      this.ledger.set("people:" + c.url, { names, slots: next });
    return [...present]
      .map((member) => ({
        member,
        name: names[member] ?? c.names?.[member] ?? member,
        color: next[member] ?? PALETTE,
      }))
      .sort((a, b) => a.color - b.color || a.member.localeCompare(b.member));
  }
  // A private label. It never leaves this BB, and an empty one restores the Hub name.
  rename(person: Person, name: string) {
    const c = this.connection();
    if (!c) throw Error("Connect Hub first.");
    const { names, slots } = this.labels(c);
    const { [person.member]: _, ...rest } = names;
    const original = c.names?.[person.member] ?? person.member;
    if (name && name !== original) rest[person.member] = name;
    this.ledger.set("people:" + c.url, { names: rest, slots });
  }
  // The Hub sends quotas and the admin flag only to a device allowed to use them.
  private async manage<T>(path: string, payload: unknown, reply: z.ZodType<T>, failure: string) {
    const epoch = this.epoch;
    if (this.pending) await this.pending;
    const c = this.connection();
    if (!c?.quotas || epoch !== this.epoch) throw Error("Refresh the Hub connection and try again.");
    try {
      const token = await this.secrets.read();
      if (!token || epoch !== this.epoch) throw Error();
      const result = reply.parse(await this.request(c.url, path, payload, token));
      if (epoch !== this.epoch) throw Error();
      return { c, result };
    } catch {
      throw Error(failure);
    }
  }
  private requireAdmin() {
    if (!this.connection()?.admin) throw Error("Refresh the Hub connection and try again.");
  }
  async setQuota(pool: string, caps: Record<string, number>) {
    if (!this.connection()?.quotas?.some((q) => q.pool === pool))
      throw Error("Refresh the Hub connection and try again.");
    const { c, result } = await this.manage(
      "/v1/quota",
      { pool, caps },
      quotaPlan,
      "The Hub didn’t save this quota. Refresh and try again.",
    );
    this.ledger.set("connection", {
      ...c,
      quotas: c.quotas!.map((q) => (q.pool === pool ? result : q)),
    });
  }
  async addPerson(name: string, cap: number, pools: string[]) {
    this.requireAdmin();
    await this.manage(
      "/v1/member",
      { name, cap, pools },
      identity,
      "The Hub didn’t add this person. Check the name and quota, then try again.",
    );
  }
  async removePerson(member: string) {
    this.requireAdmin();
    await this.manage(
      "/v1/member/remove",
      { member },
      z.object({ member: z.literal(member) }),
      "The Hub didn’t remove this person. Refresh and try again.",
    );
  }
  async issueInvite(target: InviteTarget): Promise<IssuedInvite> {
    // The RPC serializes changes to the connection. Drain any earlier heartbeat
    // before checking the seat, so it can't overwrite the new expiry.
    const epoch = this.epoch;
    if (this.pending) await this.pending;
    const c = this.connection();
    const seat = c?.inviteTargets?.find((t) => t.member === target.member && t.device === target.device);
    if (
      !c ||
      !seat ||
      epoch !== this.epoch ||
      seat.paired !== target.paired ||
      ((seat.pendingUntil ?? 0) > Date.now() ? seat.pendingUntil : null) !== target.pendingUntil
    )
      throw Error("Refresh the Hub connection and check the invite target.");
    try {
      const token = await this.secrets.read();
      if (!token || epoch !== this.epoch) throw Error();
      const reply = await this.request(c.url, "/v1/invite", inviteTarget.parse(target), token);
      const result = issuedInvite.parse(reply);
      const remaining = result.expiresAt - Date.now();
      if (epoch !== this.epoch || remaining <= 0 || remaining > 16 * 60_000 || result.code === token)
        throw Error();
      // Store only the generation marker, so concurrent panels must confirm
      // the same pending invitation before it can be replaced.
      seat.pendingUntil = result.expiresAt;
      this.ledger.set("connection", c);
      return result;
    } catch {
      throw Error("Invite unavailable. Refresh and try again.");
    }
  }
  async disconnect() {
    this.epoch++;
    this.ledger.db.transaction(() => {
      this.ledger.set("connection", undefined);
      for (const s of this.ledger.subscriptions())
        if (s.policy.pool)
          this.ledger.configure(s.key, {
            ...s.policy,
            pool: "",
            shareDesktop: false,
          });
      this.ledger.db.exec(
        "DELETE FROM aq_pending; DELETE FROM aq_state WHERE k GLOB 'hubwin:*' OR k GLOB 'synced:*' OR k GLOB 'tokensSynced:*'",
      );
    })();
    await this.secrets.write(null);
  }
  // During an active turn the newest tokens often postdate the meter. Align
  // automatic reports to the provider poll so a mid-turn heartbeat cannot
  // replace every numeric contribution with null. Local guards still see
  // live events. Never rewind counters already acknowledged by the Hub.
  private align(w: LocalWindow, member: string) {
    if (
      !w.asOf ||
      w.stale ||
      w.incomplete ||
      w.source !== "unknown" ||
      w.policy.automatic === false ||
      w.deviceShare !== 100 ||
      w.calibrating ||
      !w.sessions.some((r) => r.last > w.asOf!)
    )
      return w;
    const atPoll = this.ledger.windows(w.asOf, member, w.subscription).find((x) => x.id === w.id);
    if (!atPoll || atPoll.tokens < (this.ledger.get<number>("tokensSynced:" + w.id) ?? 0)) return w;
    if (w.mac?.checkedAt && w.mac.checkedAt !== atPoll.mac?.checkedAt) return w;
    const reading = uploadView(this.ledger, atPoll);
    return reading.source === "automatic" ? reading : w;
  }
  // Retry cumulative counters, including periods that closed while offline.
  stage(windows: LocalWindow[], aligned = false) {
    const c = this.connection();
    if (!c) return;
    const db = this.ledger.db;
    db.transaction(() => {
      const put = db.prepare(
        "INSERT INTO aq_pending(k,pool,body) VALUES(?,?,?) ON CONFLICT(k) DO UPDATE SET body=excluded.body,pool=excluded.pool",
      );
      let seq = this.ledger.get<number>("seq") ?? 0;
      for (let w of windows) {
        const pool = w.policy.pool;
        if (!pool || !w.end || waitingForUsage(w)) continue;
        // Reject stale views even after a change of pool or withdrawal of consent.
        const saved = this.ledger.find(w.subscription)?.policy;
        if (saved?.pool !== pool || !!saved.includeDesktop !== !!w.policy.includeDesktop) continue;
        if (
          (w.mac || w.policy.includeDesktop || w.sessions.some((r) => r.origin)) &&
          !(
            w.provider === "codex" &&
            w.mac &&
            saved.includeDesktop &&
            saved.shareDesktop &&
            w.policy.shareDesktop
          )
        )
          continue;
        if (!aligned) w = this.align(w, c.member);
        if (!w.end) continue;
        const window = wireLabel(w);
        for (const { model, tokens } of w.models.length ? w.models : [{ model: "unknown", tokens: 0 }]) {
          // Unpriced automatic reviews add tokens but do not contribute to
          // an otherwise known Mac estimate. Unknown spend stays nullable.
          const excludedReview =
            w.mac &&
            model === "codex-auto-review" &&
            w.source === "automatic" &&
            w.estimate &&
            !w.policy.modelWeights?.[model];
          // A gap without a single confirmed step is unknown, never a measured zero.
          const amount =
            tokens === 0
              ? w.incomplete || (w.mac && w.mac.status !== "ready")
                ? null
                : 0
              : excludedReview
                ? 0
                : w.contributions[model];
          const rec: SharedRecord = {
            pool,
            window,
            end: w.end,
            model: publicLabel(model, 128),
            seq: ++seq,
            tokens,
            used: amount == null ? null : Math.min(100, amount),
          };
          put.run(JSON.stringify([pool, window, w.end, model]), pool, JSON.stringify(rec));
        }
      }
      this.ledger.set("seq", seq);
    })();
  }
  async checkHub() {
    const c = this.connection();
    if (!c) return;
    const epoch = this.epoch;
    // The public probe carries no credentials. A healthy web server may
    // still reject this installation or have an incompatible sync API.
    const probe = this.request(c.url, "/health", undefined)
      .then((v) => {
        z.object({ ok: z.literal(true) }).parse(v);
        return null;
      })
      .catch(failure);
    const [error] = await Promise.all([probe, this.sync()]);
    if (epoch === this.epoch)
      this.ledger.set("connection", { ...this.connection(), probe: { at: Date.now(), error } });
  }
  sync(): Promise<void> {
    if (this.pending && this.pendingEpoch !== this.epoch) return this.pending.then(() => this.sync());
    if (!this.pending) {
      this.pendingEpoch = this.epoch;
      this.pending = this.perform().finally(() => {
        this.pending = undefined;
      });
    }
    return this.pending;
  }
  invalidate() {
    this.epoch++;
  }
  private async perform() {
    const c = this.connection();
    if (!c) return;
    const epoch = this.epoch;
    try {
      const token = await this.secrets.read();
      if (epoch !== this.epoch) return;
      if (!token) throw Error("secret");
      const db = this.ledger.db;
      const all = this.ledger.windows(Date.now(), c.member);
      const windows = all
        .filter((w) => w.policy.pool && w.end && !waitingForUsage(w))
        .map((w) => this.align(uploadView(this.ledger, w), c.member));
      this.stage(windows, true);
      const queued = db.prepare("SELECT k,body FROM aq_pending ORDER BY rowid LIMIT 512").all() as {
        k: string;
        body: string;
      }[];
      const packet: Packet = {
        records: queued.map((r) => JSON.parse(r.body)),
        ack: [],
      };
      const empty = packet.records.length ? undefined : explainEmpty(all);
      if (empty && c.weightedV1 && c.reportsEnabled) packet.empty = empty;
      const ids = new Set(packet.records.map((r) => windowKey(r.pool, r.window, r.end)));
      const local = new Map<string, LocalWindow>();
      for (const w of windows) {
        const label = wireLabel(w);
        const key = windowKey(w.policy.pool, label, w.end!);
        local.set(key, w);
        if (
          c.weightedV1 &&
          c.reportsEnabled &&
          ids.has(key) &&
          w.policy.automatic !== false &&
          !w.budget &&
          (w.source === "automatic" ||
            (w.source === "unknown" && !Object.values(w.contributions).some((x) => x != null)))
        ) {
          const rate = w.estimate?.unitsPerPoint;
          const scale = createHash("sha256")
            .update(JSON.stringify([weightSignature(w.policy), rate]))
            .digest("hex")
            .slice(0, 16);
          (packet.reports ??= []).push({
            pool: w.policy.pool,
            window: label,
            end: w.end!,
            tokens: w.tokens,
            scale,
            at: w.asOf ?? 0,
            meter: w.total,
            points: rate && w.weighted != null ? w.weighted / rate : null,
            partial: !!w.mac && (w.mac.status !== "ready" || !!w.mac.skipped),
          });
        }
        const prev = this.ledger.get<SharedWindow>("hubwin:" + windowKey(w.policy.pool, w.label, w.end!));
        if (prev && ids.has(key))
          packet.ack.push({
            pool: prev.pool,
            window: label,
            end: prev.end,
            version: prev.version,
          });
      }
      let raw;
      try {
        raw = await this.request(c.url, "/v1/sync", packet, token);
      } catch (e) {
        // An older Hub rejects unknown fields before accepting any counters.
        if (
          !(e instanceof Error && e.message === "HTTP 400" && (packet.reports || packet.empty)) ||
          this.epoch !== epoch
        )
          throw e;
        raw = await this.request(c.url, "/v1/sync", { records: packet.records, ack: packet.ack }, token);
      }
      const result = response.parse(raw);
      if (this.epoch !== epoch) return;
      if (result.member !== c.member || result.device !== c.device) throw Error("identity");
      // A refused model in one pool must not invalidate another pool's
      // acknowledged baseline. Reject inconsistent receipts before dequeue.
      const rejected = new Set<string>();
      if (result.receipt) {
        const { accepted, expired, excluded, outdated } = result.receipt;
        const indexes = new Set(result.rejected);
        if (
          accepted + expired + excluded + outdated !== queued.length ||
          indexes.size !== excluded + outdated
        )
          throw Error("receipt");
        for (const i of indexes) {
          const r = packet.records[i];
          if (!r) throw Error("receipt");
          rejected.add(windowKey(r.pool, r.window, r.end));
        }
      }
      this.verified = createHash("sha256").update(token).digest("hex");
      db.transaction(() => {
        const remove = db.prepare("DELETE FROM aq_pending WHERE k=? AND body=?");
        for (const r of queued) remove.run(r.k, r.body);
        // Unmatched reports are read-only. Never use a peer's other reset,
        // plan or budget for this computer's dispatch or remaining quota.
        const unmatched: NonNullable<Connection["remote"]> = [];
        let count = 0,
          conflict = false;
        for (const sw of result.windows) {
          const key = windowKey(sw.pool, sw.window, sw.end);
          const w = local.get(key);
          if (!w || !ids.has(key)) {
            if (sw.members.some((m) => m.member !== c.member && m.lastSeen !== null))
              unmatched.push({
                pool: sw.pool,
                window: sw.window,
                end: sw.end,
                members: sw.members.map(({ models, ...summary }) => summary),
              });
            if (
              windows.some(
                (x) =>
                  x.policy.pool === sw.pool &&
                  x.end === sw.end &&
                  publicLabel(x.label, 100) === sw.window.replace(/ · (?:T[0-9]+|W[0-9]+-[0-9a-f]{16})$/, ""),
              )
            )
              conflict = true;
            continue;
          }
          const slot = "hubwin:" + windowKey(sw.pool, w.label, w.end!);
          if ((this.ledger.get<SharedWindow>(slot)?.version ?? 0) > sw.version) continue;
          this.ledger.set(slot, {
            ...sw,
            window: w.label,
            ...(sw.split &&
              !rejected.has(key) &&
              w.estimate && {
                reading: w.total,
                rate: w.estimate.unitsPerPoint,
              }),
          });
          if (!rejected.has(key)) {
            this.ledger.set("synced:" + w.id, w.used);
            this.ledger.set("tokensSynced:" + w.id, w.tokens);
          }
          count++;
        }
        this.ledger.set("connection", {
          ...c,
          lastSync: Date.now(),
          checkedAt: Date.now(),
          reachable: true,
          keyStatus: "accepted",
          weightedV1: !!result.weightedV1,
          issue: empty,
          roster: result.roster,
          receipt: result.receipt,
          remote: unmatched.sort(
            (a, b) =>
              Math.max(...b.members.map((m) => m.lastSeen ?? 0)) -
              Math.max(...a.members.map((m) => m.lastSeen ?? 0)),
          ),
          inviteTargets: result.inviteTargets,
          quotas: result.quotas,
          names: result.names,
          admin: result.admin,
          error: result.receipt?.excluded
            ? "Hub declined usage. Check the pool and this device’s allocation."
            : result.receipt?.outdated
              ? "Hub has newer or higher counters. Check for a reused device key or a restored ledger."
              : conflict
                ? "Pool budgets or units differ."
                : !empty && count < windows.length
                  ? "Check pool ID and device allocation. Local limits apply to unmatched periods."
                  : null,
        });
      })();
    } catch (e) {
      if (this.epoch === epoch)
        this.ledger.set("connection", {
          ...c,
          checkedAt: Date.now(),
          keyStatus:
            e instanceof Error && e.message === "secret"
              ? "missing"
              : e instanceof Error && e.message === "HTTP 401"
                ? "rejected"
                : "unverified",
          reachable: e instanceof Error && (/^HTTP 4\d\d$/.test(e.message) || e.message === "identity"),
          error: failure(e),
        });
    }
  }
}
