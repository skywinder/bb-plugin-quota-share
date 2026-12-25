import { weightSignature } from "./weights.js";
import { z } from "zod";
import { Ledger, windowKey, type LocalWindow } from "./ledger.js";
import type { Dashboard, SharedRecord, SharedWindow } from "./types.js";
import { createHash } from "node:crypto";

const id = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/);
const pct = z.number().min(0).max(100);
const counter = z.number().int().nonnegative();
const identity = z.object({ member: id, device: id });
const joinResponse = identity.extend({ token: z.string().regex(/^[A-Za-z0-9_-]{43}$/) });
const response = identity.extend({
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
type TokenStore = { read(): Promise<string>; write(secret: string | null): Promise<void> };

export function originOnly(url: string) {
  const u = new URL(url);
  if (u.protocol !== "https:" || u.search || u.hash || u.username || u.password || u.pathname !== "/")
    throw Error("Укажите HTTPS-адрес Hub без пути и параметров.");
  return u.origin;
}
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
async function post(url: string, path: string, payload: unknown, token?: string) {
  const res = await fetch(originOnly(url) + path, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: "Bearer " + token } : {}),
    },
    body: JSON.stringify(payload),
    redirect: "error",
    signal: AbortSignal.timeout(9000),
  });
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
  async join(url: string, invite: string) {
    if (this.connection()) throw Error("Сначала отключите текущий Hub.");
    const origin = originOnly(url);
    const joined = await this.request(origin, "/v1/join", { invite })
      .then((v) => joinResponse.parse(v))
      .catch(() => {
        throw Error("Не удалось подключиться к Hub. Проверьте адрес и одноразовое приглашение.");
      });
    await this.secrets.write(joined.token);
    this.epoch++;
    this.ledger.set("connection", {
      url: origin,
      member: joined.member,
      device: joined.device,
      lastSync: null,
      error: null,
    });
  }
  async disconnect() {
    this.epoch++;
    this.ledger.db.transaction(() => {
      this.ledger.set("connection", undefined);
      for (const s of this.ledger.subscriptions())
        if (s.policy.pool) this.ledger.configure(s.key, { ...s.policy, pool: "" });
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
        if (!pool || !w.end || w.mac || w.policy.includeDesktop) continue;
        const window = wireLabel(w);
        for (const { model, tokens } of w.models.length ? w.models : [{ model: "unknown", tokens: 0 }]) {
          const amount = tokens === 0 ? 0 : w.contributions[model];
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
      const windows = this.ledger.windows(Date.now(), c.member).filter((w) => w.policy.pool && w.end);
      this.stage(windows);
      const queued = db.prepare("SELECT k,body FROM aq_pending ORDER BY rowid LIMIT 512").all() as {
        k: string;
        body: string;
      }[];
      const packet: Packet = { records: queued.map((r) => JSON.parse(r.body)), ack: [] };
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
          packet.ack.push({ pool: prev.pool, window: label, end: prev.end, version: prev.version });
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
          error: conflict
            ? "Разные единицы или бюджеты. Сверьте настройки подписки с участниками."
            : count < windows.length
              ? "Проверьте идентификатор подписки и план устройства на Hub. Для несвязанных окон действуют локальные доли."
              : null,
        });
      })();
    } catch (e) {
      if (this.epoch === epoch)
        this.ledger.set("connection", {
          ...c,
          error:
            e instanceof Error && e.message === "HTTP 401"
              ? "Ключ устройства отклонён. Подключитесь повторно."
              : "Нет синхронизации. Действуют сохранённые лимиты.",
        });
    }
  }
}
