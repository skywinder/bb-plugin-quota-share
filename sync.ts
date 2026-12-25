import { waitingForUsage } from "./types.js";
import { originOnly } from "./invite.js";
import { resolve4 } from "node:dns";
import { request } from "node:https";
import { Readable } from "node:stream";
import { withInsights } from "./insights.js";
import { weightSignature } from "./weights.js";
import { z } from "zod";
import { Ledger, windowKey, type LocalWindow } from "./ledger.js";
import type { Dashboard, InviteTarget, IssuedInvite, SharedRecord, SharedWindow } from "./types.js";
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
const joinResponse = identity.extend({
  token: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
});
const response = identity.extend({
  inviteTargets: z.array(inviteTarget).optional(),
  quotas: z.array(quotaPlan).optional(),
  windows: z.array(
    z.object({
      pool: id,
      window: z.string().min(1).max(100),
      end: counter,
      version: counter,
      allowance: pct,
      deviceShare: pct,
      cap: pct,
      members: z.array(
        z.object({
          member: id,
          cap: pct,
          used: pct.nullable(),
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
type Packet = { records: SharedRecord[]; ack: Ack[] };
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
async function send(url: URL, headers: Record<string, string>, body: string, signal: AbortSignal) {
  try {
    return await fetch(url.href, { method: "POST", headers, body, redirect: "error", signal });
  } catch (error) {
    const cause =
      error instanceof Error
        ? (error.cause as NodeJS.ErrnoException & { hostname?: string })
        : undefined;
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
          method: "POST",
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
      "Content-Type": "application/json",
      ...(token ? { Authorization: "Bearer " + token } : {}),
    },
    JSON.stringify(payload),
    AbortSignal.timeout(9000),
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

export class Peer {
  private pending?: Promise<void>;
  private epoch = 0;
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
      .catch(() => {
        throw Error(
          "Couldn’t connect. A link works once for 15 minutes. If it’s older, ask for a new one.",
        );
      });
    await this.secrets.write(joined.token);
    this.epoch++;
    this.ledger.set("connection", {
      url: origin,
      member: joined.member,
      device: joined.device,
      lastSync: null,
      error: null,
      ...(Object.keys(pools).length && { pools }),
    });
  }
  // Turning Share off and on again must find the same pool.
  rememberPool(subscription: string, pool: string) {
    const c = this.connection();
    if (c) this.ledger.set("connection", { ...c, pools: { ...c.pools, [subscription]: pool } });
  }
  async setQuota(pool: string, caps: Record<string, number>) {
    const epoch = this.epoch;
    if (this.pending) await this.pending;
    const c = this.connection();
    if (!c?.quotas?.some((q) => q.pool === pool) || epoch !== this.epoch)
      throw Error("Refresh the Hub connection and try again.");
    try {
      const token = await this.secrets.read();
      if (!token || epoch !== this.epoch) throw Error();
      const saved = quotaPlan.parse(await this.request(c.url, "/v1/quota", { pool, caps }, token));
      if (epoch !== this.epoch) throw Error();
      this.ledger.set("connection", {
        ...c,
        quotas: c.quotas.map((q) => (q.pool === pool ? saved : q)),
      });
    } catch {
      throw Error("The Hub didn’t save this quota. Refresh and try again.");
    }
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
  // Keep the last unsent cumulative record per window and model, including periods
  // that close while offline. A lost HTTP reply can safely be retried.
  stage(windows: LocalWindow[]) {
    if (!this.connection()) return;
    const db = this.ledger.db;
    db.transaction(() => {
      const put = db.prepare(
        "INSERT INTO aq_pending(k,pool,body) VALUES(?,?,?) ON CONFLICT(k) DO UPDATE SET body=excluded.body,pool=excluded.pool",
      );
      let seq = this.ledger.get<number>("seq") ?? 0;
      for (const w of windows) {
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
  sync() {
    if (!this.pending)
      this.pending = this.perform().finally(() => {
        this.pending = undefined;
      });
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
      const windows = this.ledger
        .windows(Date.now(), c.member)
        .filter((w) => w.policy.pool && w.end && !waitingForUsage(w))
        .map((w) => withInsights(this.ledger, w, false));
      this.stage(windows);
      const queued = db.prepare("SELECT k,body FROM aq_pending ORDER BY rowid LIMIT 512").all() as {
        k: string;
        body: string;
      }[];
      const packet: Packet = {
        records: queued.map((r) => JSON.parse(r.body)),
        ack: [],
      };
      const ids = new Set(packet.records.map((r) => windowKey(r.pool, r.window, r.end)));
      const local = new Map<string, LocalWindow>();
      for (const w of windows) {
        const label = wireLabel(w);
        const key = windowKey(w.policy.pool, label, w.end!);
        local.set(key, w);
        const prev = this.ledger.get<SharedWindow>(
          "hubwin:" + windowKey(w.policy.pool, w.label, w.end!),
        );
        if (prev && ids.has(key))
          packet.ack.push({
            pool: prev.pool,
            window: label,
            end: prev.end,
            version: prev.version,
          });
      }
      const result = response.parse(await this.request(c.url, "/v1/sync", packet, token));
      if (this.epoch !== epoch) return;
      if (result.member !== c.member || result.device !== c.device) throw Error("identity");
      db.transaction(() => {
        const remove = db.prepare("DELETE FROM aq_pending WHERE k=? AND body=?");
        for (const r of queued) remove.run(r.k, r.body);
        let count = 0,
          conflict = false;
        for (const sw of result.windows) {
          const key = windowKey(sw.pool, sw.window, sw.end);
          const w = local.get(key);
          if (!w || !ids.has(key)) {
            if (
              windows.some(
                (x) =>
                  x.policy.pool === sw.pool &&
                  x.end === sw.end &&
                  publicLabel(x.label, 100) ===
                    sw.window.replace(/ · (?:T[0-9]+|W[0-9]+-[0-9a-f]{16})$/, ""),
              )
            )
              conflict = true;
            continue;
          }
          const slot = "hubwin:" + windowKey(sw.pool, w.label, w.end!);
          if ((this.ledger.get<SharedWindow>(slot)?.version ?? 0) > sw.version) continue;
          this.ledger.set(slot, { ...sw, window: w.label });
          this.ledger.set("synced:" + w.id, w.used);
          this.ledger.set("tokensSynced:" + w.id, w.tokens);
          count++;
        }
        this.ledger.set("connection", {
          ...c,
          lastSync: Date.now(),
          inviteTargets: result.inviteTargets,
          quotas: result.quotas,
          error: conflict
            ? "Pool budgets or units differ."
            : count < windows.length
              ? "Check pool ID and device allocation. Local limits apply to unmatched periods."
              : null,
        });
      })();
    } catch (e) {
      if (this.epoch === epoch)
        this.ledger.set("connection", {
          ...c,
          error:
            e instanceof Error && e.message === "HTTP 401"
              ? "Device key rejected. Reconnect to Hub."
              : "Hub offline. Saved limits apply.",
        });
    }
  }
}
