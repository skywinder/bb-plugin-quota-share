import { DesktopUsage, type VerifiedCosts } from "./desktop.js";
import { createHash } from "node:crypto";
import type Database from "better-sqlite3";
import type { Limits, Policy, QuotaWindow, Session, SharedWindow, Stat, UsageEvent } from "./types.js";
import { weightedUnits, weightSignature } from "./weights.js";
import { matchesModel } from "./collector.js";
import { initTurns, linkTurn, threadTurns } from "./turns.js";

export const DEFAULT_POLICY: Policy = {
  pool: "",
  enabled: true,
  personal: 50,
  device: 100,
  budget: null,
};
export const STALE_MS = 180_000;
type Meta = Pick<UsageEvent, "provider" | "host" | "account">;
type Period = {
  label: string;
  start: number;
  end: number | null;
  used: number | null;
  model?: string;
  asOf: number | null;
};
type Subscription = Meta & {
  key: string;
  periods: Period[];
  policy: Policy;
  last: number;
  active: boolean;
  weightRevision?: number;
  planLabel?: string | null;
};
type Sample = {
  at: number;
  used: number;
  end: number;
  since: number;
  otherTokens?: number;
};
type Rate = { tokens: number; pp: number; at: number };
export type LocalWindow = QuotaWindow & {
  group?: string;
  minimum?: number;
  personalMinimum?: number;
  reported?: number | null;
  reportRate?: number;
  reportApps?: SharedWindow["apps"];
  reportAppsAt?: number;
  waitingAlone?: boolean;
  // Never exposed through the dashboard or sent to the Hub.
  meterCosts?: Map<number, number>;
  verifiedCosts?: VerifiedCosts;
  localPortions?: Map<string, number>;
  contributions: Record<string, number | null>;
};
const DAY = 86_400_000;
const hash = (...values: unknown[]) =>
  createHash("sha256").update(JSON.stringify(values)).digest("hex").slice(0, 32);
export const subKey = (m: Meta) => hash(m.provider, m.host, m.account);
export const windowKey = (pool: string, window: string, end: number) => hash(pool, window, end);
export const matches = (model: string, group?: string) => !group || matchesModel(model, group);
const periodId = (key: string, p: Period) => hash(key, p.label, p.model, p.end ?? p.start);
// BB adapters may put the family only in the label. Derive at read time
// so already recorded periods are fixed without rewriting the event log.
function scope(p: Period) {
  if (p.model?.trim()) return p.model.trim();
  const parts = p.label.toLowerCase().match(/\b(?:gemini|claude|gpt|codex|opus|sonnet|haiku|fable)\b/g);
  if (!parts) return undefined;
  const specific = parts.filter((name) => ["opus", "sonnet", "haiku", "fable"].includes(name));
  return (specific.length ? parts.filter((name) => name !== "claude") : parts).join("/");
}

type Categories = Pick<Stat, "tokens" | "input" | "output" | "cacheRead" | "cacheWrite">;
export function units(r: Categories & { model: string }, policy: Policy) {
  if (policy.unit === "weighted") return weightedUnits(r, policy.weights, policy.modelWeights);
  const w = policy.weights;
  if (!w) return r.tokens;
  // Cache is separate from input. Reasoning is already included in output.
  return r.input * w.input + r.output * w.output + r.cacheRead * w.cacheRead + r.cacheWrite * w.cacheWrite;
}

export function windowStart(label: string, end: number, seen: number, previousEnd?: number | null) {
  const match = label.match(
    /(?:^|[^a-z0-9])(\d+)\s*[-‐‑–]?\s*(hours?|hrs?|h|days?|d|weeks?|w|ч|дн|нед)(?:$|[^a-zа-я])/i,
  );
  if (match) {
    const unit = match[2].toLowerCase()[0];
    return (
      end -
      Number(match[1]) *
        (unit === "h" || unit === "ч" ? DAY / 24 : unit === "w" || unit === "н" ? DAY * 7 : DAY)
    );
  }
  if (/week|недел/i.test(label)) return end - 7 * DAY;
  if (/daily|day|день|сутк/i.test(label)) return end - DAY;
  if (/month|месяц/i.test(label)) {
    const date = new Date(end),
      day = date.getUTCDate();
    date.setUTCDate(1);
    date.setUTCMonth(date.getUTCMonth() - 1);
    const last = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
    date.setUTCDate(Math.min(day, last));
    return +date;
  }
  if (/session|сесси/i.test(label) && end - seen <= 5 * 3_600_000) return end - 5 * 3_600_000;
  if (previousEnd && previousEnd < end && previousEnd <= seen && end - previousEnd <= 35 * DAY)
    return previousEnd;
  // An unlabeled, unfamiliar window cannot safely include earlier activity.
  return seen;
}
// This 0.6.x storage and wire key participates in window IDs and calibration.
// Keep it stable for existing ledgers and peers. Translate at the display boundary.
const calendarKey = "Месяц UTC";
export const displayLabel = (label: string) => (label === calendarKey ? "UTC month" : label);
function localMonth(now: number): Period {
  const d = new Date(now),
    y = d.getUTCFullYear(),
    m = d.getUTCMonth();
  return {
    label: calendarKey,
    start: Date.UTC(y, m, 1),
    end: Date.UTC(y, m + 1, 1),
    used: null,
    asOf: null,
  };
}
function summarize(rows: Session[]): Stat[] {
  const totals = new Map<string, Stat>();
  for (const r of rows) {
    const t = totals.get(r.model) ?? {
      model: r.model,
      tokens: 0,
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      reasoning: 0,
    };
    for (const key of ["tokens", "input", "output", "cacheRead", "cacheWrite", "reasoning"] as const)
      t[key] += r[key];
    totals.set(r.model, t);
  }
  return [...totals.values()].sort((a, b) => b.tokens - a.tokens);
}
const query =
  "SELECT threadId,session,model, COUNT(*) eventCount, MAX(at) as last,title, SUM(tokens) tokens,SUM(input) input,SUM(output) output,SUM(cacheRead) cacheRead,SUM(cacheWrite) cacheWrite,SUM(reasoning) reasoning FROM aq_events ";
const group = " GROUP BY threadId,session,model ORDER BY last DESC";

export class Ledger {
  readonly desktop: DesktopUsage;
  constructor(
    readonly db: Database.Database,
    desktopRoot?: string,
  ) {
    this.desktop = new DesktopUsage(this, desktopRoot);
    db.exec(
      "CREATE TABLE IF NOT EXISTS aq_state (k TEXT PRIMARY KEY,v TEXT NOT NULL);" +
        "CREATE TABLE IF NOT EXISTS aq_events (id TEXT PRIMARY KEY,at INTEGER NOT NULL,sub TEXT,threadId TEXT NOT NULL,title TEXT NOT NULL,model TEXT NOT NULL,input INTEGER,output INTEGER,cacheRead INTEGER,cacheWrite INTEGER,reasoning INTEGER,tokens INTEGER,session TEXT NOT NULL DEFAULT '');" +
        "CREATE INDEX IF NOT EXISTS aq_sub_at ON aq_events(sub,at);CREATE INDEX IF NOT EXISTS aq_thread ON aq_events(threadId);" +
        "CREATE TABLE IF NOT EXISTS aq_gaps (id TEXT PRIMARY KEY, sub TEXT, at INTEGER NOT NULL);" +
        "CREATE TABLE IF NOT EXISTS aq_fixed_children (id TEXT PRIMARY KEY);" +
        "CREATE INDEX IF NOT EXISTS aq_gaps_at ON aq_gaps(sub,at);" +
        "CREATE TABLE IF NOT EXISTS aq_pending (k TEXT PRIMARY KEY, pool TEXT NOT NULL,body TEXT NOT NULL);",
    );
    if (!db.prepare("SELECT 1 FROM pragma_table_info('aq_events') WHERE name='session'").get()) {
      db.exec("ALTER TABLE aq_events ADD COLUMN session TEXT NOT NULL DEFAULT ''");
    }
    initTurns(db);
  }
  get<T>(k: string): T | undefined {
    const row = this.db.prepare("SELECT v FROM aq_state WHERE k=?").get(k) as { v: string } | undefined;
    return row ? JSON.parse(row.v) : undefined;
  }
  set(k: string, data: unknown) {
    if (data === undefined) {
      this.db.prepare("DELETE FROM aq_state WHERE k=?").run(k);
      return;
    }
    this.db.prepare("INSERT OR REPLACE INTO aq_state VALUES(?,?)").run(k, JSON.stringify(data));
  }
  list<T>(prefix: string): T[] {
    return (
      this.db.prepare("SELECT v FROM aq_state WHERE k GLOB ?").all(prefix + "*") as { v: string }[]
    ).map((r) => JSON.parse(r.v));
  }
  subscriptions() {
    return this.list<Subscription>("sub:");
  }
  find(key: string) {
    return this.get<Subscription>("sub:" + key);
  }
  private init(m: Meta): Subscription {
    return {
      key: subKey(m),
      provider: m.provider,
      host: m.host,
      account: m.account,
      periods: [],
      last: 0,
      active: true,
      policy: { ...DEFAULT_POLICY },
    };
  }
  ingest(e: UsageEvent) {
    if (
      !e.id ||
      !e.threadId ||
      !e.provider ||
      !Number.isSafeInteger(e.at) ||
      e.at <= 0 ||
      [e.input, e.output, e.cacheRead, e.cacheWrite, e.reasoning, e.tokens].some(
        (n) => !Number.isSafeInteger(n) || n < 0,
      )
    )
      return false;
    const sub = e.ambiguous ? null : subKey(e);
    return this.db.transaction(() => {
      const inserted = this.db
        .prepare("INSERT OR IGNORE INTO aq_events VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)")
        .run(
          e.id,
          e.at,
          sub,
          e.threadId,
          e.title ?? "",
          e.model || "unknown",
          e.input,
          e.output,
          e.cacheRead,
          e.cacheWrite,
          e.reasoning,
          e.tokens,
          e.session ?? "",
        ).changes;
      if (!inserted) return false;
      linkTurn(this.db, e);
      // Keep the 0.1 event schema intact so downgrading still allows inserts.
      if (e.incomplete) {
        const affected = e.gapAccount !== undefined ? subKey({ ...e, account: e.gapAccount }) : sub;
        this.db.prepare("INSERT OR IGNORE INTO aq_gaps VALUES(?,?,?)").run(e.id, affected, e.at);
      }
      if (sub && !this.find(sub)) {
        const s = this.init(e);
        s.active = !this.subscriptions().some(
          (x) => x.provider === s.provider && x.host === s.host && x.active,
        );
        this.set("sub:" + sub, s);
      }
      return true;
    })();
  }
  unassigned() {
    return (
      this.db.prepare("SELECT COALESCE(SUM(tokens),0) n FROM aq_events WHERE sub IS NULL").get() as {
        n: number;
      }
    ).n;
  }
  thread(threadId: string, summaryOnly = false) {
    const models = summarize(this.db.prepare(query + "WHERE threadId=?" + group).all(threadId) as Session[]);
    return {
      models,
      tokens: models.reduce((sum, m) => sum + m.tokens, 0),
      ...(!summaryOnly && threadTurns(this.db, threadId)),
    };
  }
  limits(event: Limits) {
    const s = this.find(subKey(event)) ?? this.init(event);
    if (event.at < s.last) return;
    if (event.inactive) {
      if (this.find(s.key)) {
        for (const p of s.periods) this.set("sample:" + periodId(s.key, p), undefined);
        this.set("sub:" + s.key, { ...s, active: false, last: event.at });
      }
      return;
    }
    const others = this.subscriptions().filter(
      (o) => o.active && o.host === s.host && o.provider === s.provider && o.key !== s.key,
    );
    if (others.some((o) => o.last > event.at)) return;
    const periods: Period[] = [];
    for (const w of event.windows) {
      if (
        !Number.isFinite(w.used) ||
        w.used < 0 ||
        w.used > 100 ||
        !w.label ||
        (w.end !== null && (!Number.isSafeInteger(w.end) || w.end <= event.at))
      )
        continue;
      const prev = s.periods.find((p) => p.label === w.label && p.model === w.model);
      const same =
        prev &&
        (w.end === prev.end ||
          (w.end !== null &&
            prev.end !== null &&
            Math.abs(w.end - prev.end) < 30_000 &&
            prev.end > event.at));
      const end = same ? prev.end : w.end;
      // A falling percentage alone can be rounding or an adjustment. Only a
      // real reset timestamp closes the previous window.
      const start = same
        ? prev.start
        : end
          ? windowStart(w.label, end, event.at, prev?.end)
          : prev?.end && prev.end <= event.at
            ? prev.end
            : (prev?.start ?? event.at);
      if (prev && (!same || w.used < (prev.used ?? 0)))
        this.set("sample:" + periodId(s.key, prev), undefined);
      periods.push({ ...w, used: w.used, asOf: event.at, start, end });
    }
    for (const o of others) {
      for (const p of o.periods) this.set("sample:" + periodId(o.key, p), undefined);
      this.set("sub:" + o.key, { ...o, active: false });
    }
    if (periods.length) s.periods = periods;
    s.active = true;
    if (event.planLabel !== undefined) s.planLabel = event.planLabel;
    s.last = event.at;
    this.set("sub:" + s.key, s);
  }
  // resetRates also drops finished manual calibrations of this subscription.
  configure(key: string, policy: Policy, resetRates = false) {
    const s = this.find(key);
    if (!s) throw Error("Subscription not found");
    if (policy.pool && this.subscriptions().some((x) => x.key !== key && x.policy.pool === policy.pool))
      throw Error("Another subscription uses this pool ID.");
    if (policy.includeDesktop && (s.provider !== "codex" || !s.account))
      throw Error("Connect a Codex account to include Desktop.");
    if (!!policy.shareDesktop !== !!(policy.includeDesktop && policy.pool))
      throw Error("Confirm sharing combined Mac usage with this pool.");
    if (!policy.shareDesktop || s.policy.pool !== policy.pool) {
      policy = { ...policy };
      delete policy.shareCalibrated;
    }
    const changedSource = !!s.policy.includeDesktop !== !!policy.includeDesktop;
    if (s.policy.pool && changedSource) throw Error("Leave the pool before changing sources.");
    if (s.policy.pool !== policy.pool) {
      // Never learn a rate over an interval that includes another person's usage.
      this.db
        .prepare(
          `
        UPDATE aq_state SET v=json_set(v,'$.discard',json('true'))
        WHERE k LIKE ? OR k LIKE ?
      `,
        )
        .run(`auto:v1:["${key}",%`, `mac-auto:v1:["${key}",%`);
    }
    if (changedSource) this.desktop.forget(key);
    const reweight =
      resetRates ||
      weightSignature(s.policy) !== weightSignature(policy) ||
      (s.policy.unit ?? "tokens") !== (policy.unit ?? "tokens");
    if (reweight) s.weightRevision = (s.weightRevision ?? 0) + 1;
    if (
      changedSource ||
      !!s.policy.shareCalibrated !== !!policy.shareCalibrated ||
      s.policy.pool !== policy.pool ||
      s.policy.budget !== policy.budget ||
      reweight ||
      JSON.stringify(s.policy.budgets ?? {}) !== JSON.stringify(policy.budgets ?? {})
    ) {
      for (const p of s.periods) this.set("sample:" + periodId(s.key, p), undefined);
      if (s.policy.pool) this.forgetPool(s.policy.pool);
      if (policy.pool) this.forgetPool(policy.pool);
    }
    this.set("sub:" + key, { ...s, policy });
  }
  forgetPool(pool: string) {
    this.db.prepare("DELETE FROM aq_pending WHERE pool=?").run(pool);
    for (const w of this.list<SharedWindow>("hubwin:"))
      if (w.pool === pool) this.set("hubwin:" + windowKey(pool, w.window, w.end), undefined);
  }
  private rateKey(s: Subscription, label: string, model: string) {
    return "rate:" + hash(s.key, label, model, ...(s.weightRevision ? [s.weightRevision] : []));
  }
  calibrate(id: string, mode: "start" | "finish" | "cancel", now = Date.now()) {
    const key = "sample:" + id;
    if (mode === "cancel") {
      this.set(key, undefined);
      return;
    }
    const w = this.windows(now).find((x) => x.id === id);
    if (!w || w.end === null || w.total === null || w.stale || !this.find(w.subscription)?.active)
      throw Error("Calibration needs a current plan reading and reset time.");
    if (w.policy.includeDesktop) throw Error("Manual calibration requires BB only.");
    if (w.budget) throw Error("Clear this period’s budget before calibrating.");
    // The user confirms exclusive use. Also reject intervals where Hub
    // actually observed another participant or device working.
    const sw = w.policy.pool
      ? this.get<SharedWindow>("hubwin:" + windowKey(w.policy.pool, w.label, w.end))
      : undefined;
    const sent = this.get<number>("tokensSynced:" + w.id);
    const otherTokens =
      sw && sent !== undefined ? sw.members.reduce((sum, m) => sum + m.tokens, 0) - sent : undefined;
    const unassignedSince = (since: number) =>
      (
        this.db.prepare("SELECT count(*) n FROM aq_events WHERE sub IS NULL AND rowid>?").get(since) as {
          n: number;
        }
      ).n;
    if (mode === "start") {
      if (w.sessions.some((row) => row.last > w.asOf!)) throw Error("Refresh usage after the last response.");
      const since = (this.db.prepare("SELECT COALESCE(MAX(rowid),0) n FROM aq_events").get() as { n: number })
        .n;
      this.set(key, { at: now, used: w.total, end: w.end, since, otherTokens });
      return;
    }
    const sample = this.get<Sample>(key);
    if (!sample || sample.end !== w.end || !w.asOf || w.asOf <= sample.at || w.total - sample.used < 0.1)
      throw Error("Wait for usage to change, then try again.");
    if (otherTokens !== sample.otherTokens || unassignedSince(sample.since) > 0) {
      this.set(key, undefined);
      throw Error("Calibration canceled. Usage from another device or an unknown source.");
    }
    const events = this.db
      .prepare(
        "SELECT e.model,e.tokens,e.at,e.input,e.output,e.cacheRead,e.cacheWrite,g.id AS gap FROM aq_events e LEFT JOIN aq_gaps g ON g.id=e.id WHERE e.sub=? AND e.rowid>?",
      )
      .all(w.subscription, sample.since) as (Categories & {
      model: string;
      at: number;
      gap: string | null;
    })[];
    if (events.some((r) => r.gap || r.at < sample.at || r.model === "unknown")) {
      this.set(key, undefined);
      throw Error("Calibration canceled. Session data has gaps or conflicts.");
    }
    const relevant = events.filter((r) => matches(r.model, w.group) && r.tokens > 0);
    const models = new Set(relevant.map((r) => r.model));
    if (models.size !== 1 || models.has("unknown")) throw Error("Use one known model during calibration.");
    if (relevant.some((r) => r.at > w.asOf!)) throw Error("Refresh usage after the last response.");
    const model = relevant[0].model,
      rate = this.rateKey(this.find(w.subscription)!, w.label, model);
    const old = this.get<Rate>(rate);
    const measured = relevant.reduce((n, r) => n + (units(r, w.policy) ?? NaN), 0);
    if (!Number.isFinite(measured) || measured <= 0) throw Error("Missing model weights or usage.");
    this.set(rate, {
      tokens: measured + (old?.tokens ?? 0),
      pp: (old?.pp ?? 0) + w.total - sample.used,
      at: now,
    });
    this.set(key, undefined);
  }
  windows(now = Date.now(), member?: string, onlySubscription?: string): LocalWindow[] {
    const result: LocalWindow[] = [];
    for (const s of this.subscriptions()) {
      if (onlySubscription && s.key !== onlySubscription) continue;
      // Wait for an authoritative reset before sharing the next period. A
      // fallback calendar month here would charge previous periods again.
      const periods: Period[] = s.periods.length
        ? s.periods.map((p) =>
            p.end !== null && p.end <= now ? { ...p, start: p.end, end: null, used: null, asOf: null } : p,
          )
        : [localMonth(now)];
      for (const p of periods) {
        const label = p.model && !p.label.includes(p.model) ? p.label + " · " + p.model : p.label;
        const policy = s.policy;
        const id = periodId(s.key, p);
        const family = scope(p);
        const budgetKey = hash(p.label, p.model);
        const budget = policy.budgets?.[budgetKey] ?? policy.budget;
        // Bound undated windows even if polling stops. The period ID remains
        // stable while its lower time bound slides, preserving a pending hold.
        const start =
          p.end === null
            ? Math.max(p.start, windowStart(p.label, now, /session|сесси/i.test(p.label) ? now : p.start))
            : p.start;
        const until = Math.min(now + 1, p.end ?? now + 1);
        const gapCount = this.db
          .prepare("SELECT COUNT(*) FROM aq_gaps WHERE sub=? AND at>=? AND at<?")
          .pluck()
          .get(s.key, start, until) as number;
        const rows = this.db
          .prepare(query + "WHERE sub=? AND at>=? AND at<?" + group)
          .all(s.key, start, until) as Session[];
        const incomplete = gapCount > 0 || (!!family && rows.some((r) => r.model === "unknown"));
        const sessions = rows.filter((r) => matches(r.model, family));
        const sw =
          member && policy.pool && p.end
            ? this.get<SharedWindow>("hubwin:" + windowKey(policy.pool, label, p.end))
            : undefined;
        const me = sw?.members.find((x) => x.member === member);
        const waitingAlone =
          sw?.split === "waiting" &&
          me &&
          sw.members.length > 1 &&
          sw.members.every((m) => m === me || m.lastSeen === null || now - m.lastSeen > 120_000);
        const meterCosts =
          (waitingAlone || policy.shareCalibrated) && policy.automatic !== false && !budget
            ? new Map<number, number>()
            : undefined;
        const verifiedCosts: VerifiedCosts | undefined = meterCosts
          ? { bands: new Map(), tokens: new Map(), incomplete: new Set(), unlocated: false }
          : undefined;
        const mac = this.desktop.append(s, p, sessions, family, now, meterCosts, verifiedCosts);
        const models = summarize(sessions),
          tokens = models.reduce((n, r) => n + r.tokens, 0);
        const contributions: Record<string, number | null> = Object.create(null);
        for (const m of models) {
          const rate = !mac?.checkedAt && this.get<Rate>(this.rateKey(s, label, m.model));
          const amount = budget && policy.unit !== "weighted" ? m.tokens : units(m, policy);
          contributions[m.model] =
            amount === null
              ? null
              : budget
                ? (100 * amount) / budget
                : rate && rate.tokens > 0
                  ? (rate.pp * amount) / rate.tokens
                  : null;
        }
        const known = Object.values(contributions).every((x) => x !== null);
        const minimum = Object.values(contributions).reduce<number>((n, v) => n + (v ?? 0), 0);
        const used = known ? minimum : null;
        const synced = this.get<number | null>("synced:" + id);
        const personalUsed = !sw
          ? used
          : me?.used == null || used === null || synced == null
            ? null
            : Math.max(used, me.used + used - synced);
        const cap = sw?.cap ?? policy.personal,
          deviceShare = sw?.deviceShare ?? policy.device,
          allowance = sw?.allowance ?? (cap * deviceShare) / 100;
        // A calibrated single-device report can include remote Hermes points.
        // They are an estimate, never evidence of spending by another BB device.
        // This must also hold for saved windows from before an update or unlink.
        const calibratedDevice =
          policy.shareCalibrated && policy.automatic !== false && !budget && deviceShare === 100;
        const personalMinimum =
          !calibratedDevice && me?.used != null && synced != null
            ? Math.max(minimum, me.used + minimum - synced)
            : minimum;
        const blocked =
          s.active && policy.enabled && (minimum + 1e-9 >= allowance || personalMinimum + 1e-9 >= cap);
        result.push({
          id,
          ...(mac && { mac }),
          ...(meterCosts && { meterCosts }),
          ...(verifiedCosts?.bands.size && { verifiedCosts }),
          ...(waitingAlone && { waitingAlone }),
          subscription: s.key,
          provider: s.provider,
          host: s.host,
          account: s.account,
          label,
          group: family,
          budgetKey,
          budget,
          approximateStart: p.end === null,
          ...(gapCount > 0 && { gapCount }),
          incomplete: incomplete || (!!budget && !known),
          minimum,
          personalMinimum,
          start,
          end: p.end,
          asOf: p.asOf,
          ...(!s.active && { inactive: true }),
          stale: !s.active || !p.asOf || now - p.asOf > STALE_MS,
          policy,
          total: p.used,
          used,
          personalUsed,
          cap,
          deviceShare,
          allowance,
          members: sw?.members ?? [],
          source: budget ? "budget" : known && models.length ? "calibrated" : "unknown",
          tokens,
          blocked,
          models,
          sessions,
          calibrating: !!this.get("sample:" + id),
          shared: !!sw,
          ...(sw?.remoteUsage && policy.shareCalibrated && { remoteUsage: sw.remoteUsage }),
          ...(sw?.appsAt && { reportAppsAt: sw.appsAt }),
          ...(sw?.split && {
            split: sw.split,
            reportRate: sw.rate,
            ...(sw.apps && sw.reading === p.used && me?.tokens === tokens && { reportApps: sw.apps }),
            reported:
              sw.reading === p.used &&
              me?.tokens === tokens &&
              sw.members.every((m) => m.used === null || (m.lastSeen && now - m.lastSeen <= 120_000)) &&
              sw.members.reduce((n, m) => n + (m.used ?? 0), 0) <= (p.used ?? 0) + 1e-9
                ? me.used
                : null,
          }),
          contributions,
        });
      }
    }
    return result;
  }
}
