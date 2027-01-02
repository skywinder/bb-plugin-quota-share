import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join, relative, sep } from "node:path";
import { parseRollout, type RolloutStep } from "./rollout.js";
import type { Ledger } from "./ledger.js";
import type { MacUsage, Session, Stat } from "./types.js";
import { weightedUnits } from "./weights.js";
import { matchesModel } from "./collector.js";

type Subscription = ReturnType<Ledger["subscriptions"]>[number];
type Period = Subscription["periods"][number];
type Native = {
  id: string;
  account: string;
  path: string;
  originator: string;
  created: number;
  parent?: string | null;
};
type BBStep = Stat & {
  id: string;
  gap: number;
  parentKey?: string;
  at: number;
  threadId: string;
  session: string;
  native: string | null;
};
// Index the display-only evidence by meter band and the exact ledger row.
export type VerifiedCosts = {
  bands: Map<number, Map<string, number>>;
  tokens: Map<number, Map<string, number>>;
  incomplete: Set<number>;
  unlocated: boolean;
};
export const sessionKey = (r: Pick<Session, "threadId" | "session" | "model">) =>
  JSON.stringify([r.threadId, r.session, r.model]);
type Parsed = Awaited<ReturnType<typeof parseRollout>>;
type FileData = { row: Native; data: Parsed };
// Only counters and pseudonyms are persisted. No native paths, titles, account or turn IDs.
type Entry = Stat & {
  parentKey?: string;
  at: number;
  key: string;
  uid: string;
  desktop: boolean;
  meter?: number;
};
type Snapshot = {
  start: number;
  end: number;
  checkedAt: number;
  entries: Entry[];
  skipped: number;
  skippedTokens: number;
  counterGaps: number;
  duplicates: number;
  partial: boolean;
};
type Saved = {
  profile: string;
  plan: string;
  windows: Snapshot[];
  failed: boolean;
};
const digest = (v: unknown) => createHash("sha256").update(JSON.stringify(v)).digest("hex");
const storage = (sub: string) => "desktop:v1:" + sub;
const tier = (s: Subscription) => s.planLabel?.trim().toLowerCase() || "";
const clients = new Set([
  "composer",
  "queue",
  "guardian_review",
  "remote_ios",
  "automation_heartbeat_scheduled",
]);
// Codex used outside BB. The app names what started a turn. Terminal, editor and
// SDK sessions may not, so their client alone identifies them.
const direct = new Set([
  "codex-tui",
  "codex_cli_rs",
  "codex_exec",
  "codex_vscode",
  "codex_work_desktop",
  "codex_sdk_ts",
]);
const origins = ["bb", "Codex Desktop", ...direct];
const fields = ["tokens", "input", "output", "cacheRead", "cacheWrite", "reasoning"] as const;
const sameCounts = (a: Stat, b: Stat) => fields.every((k) => a[k] === b[k]);
const duration = (p: Period) => (p.end ? (p.end - p.start) / 60_000 : 0);
// BB pins the first observed reset. Codex may settle a few seconds later.
// Only tolerate that drift within the same plan, duration and active window.
const resetTolerance = 10_000;
function matchingReset(step: RolloutStep, p: Period) {
  return step.resets.find(
    (r) =>
      r.minutes === duration(p) &&
      step.at >= r.end - r.minutes * 60_000 &&
      step.at < r.end &&
      Math.abs(r.end - p.end!) < resetTolerance,
  );
}

function verified(step: RolloutStep, p: Period, plan: string) {
  return (
    !!p.asOf &&
    !!p.end &&
    step.at >= p.start &&
    step.at <= p.asOf &&
    step.at < p.end &&
    step.plan === plan &&
    !!matchingReset(step, p)
  );
}

async function safeFile(root: string, path: string) {
  const f = await lstat(path);
  if (!f.isFile() || f.nlink !== 1 || !path.startsWith(root + sep) || (await realpath(path)) !== path)
    throw Error();
  return f;
}
async function inventory(root: string, start: number, ids?: string[]): Promise<Native[]> {
  const path = join(root, "state_5.sqlite");
  await safeFile(root, path);
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(path, { readOnly: true, allowExtension: false });
  try {
    db.exec("PRAGMA query_only=ON; PRAGMA trusted_schema=OFF");
    const parent = db.prepare("SELECT 1 FROM pragma_table_info('threads') WHERE name='source'").get()
      ? "CASE WHEN json_valid(source) THEN json_extract(source,'$.subagent.thread_spawn.parent_thread_id') END"
      : "NULL";
    return db
      .prepare(
        `SELECT id, creator_account_id account, rollout_path path, originator,
      COALESCE(created_at_ms,created_at*1000) created, ${parent} parent FROM threads
      WHERE ${ids ? "id IN (SELECT value FROM json_each(?))" : "updated_at>=?"}
      AND creator_account_id IS NOT NULL AND originator IN (${origins.map(() => "?").join()}) ORDER BY created, id`,
      )
      .all(ids ? JSON.stringify(ids) : Math.floor(start / 1000) - 1, ...origins) as unknown as Native[];
  } finally {
    db.close();
  }
}

function bbSteps(l: Ledger, sub: string, start: number, until: number) {
  const events = l.db
    .prepare(
      `SELECT e.id,e.threadId, e.session,e.at,e.model,e.tokens,e.input,e.output,
    EXISTS(SELECT 1 FROM aq_gaps g WHERE g.id=e.id AND g.sub=e.sub AND g.at=e.at) gap,
    e.cacheRead,e.cacheWrite,e.reasoning,json_extract(q.state,'$.providerThreadId') native
    FROM aq_events e LEFT JOIN qs_scan q ON q.thread=e.threadId
    WHERE e.sub=? AND e.at>=? AND e.at<=? ORDER BY e.at`,
    )
    .all(sub, start, until) as BBStep[];
  for (const e of events) {
    if (!e.native) continue;
    const session = digest([e.threadId, e.native]).slice(0, 16);
    // A delegated event names its parent. It cannot anchor the profile or
    // match an ordinary step in that parent's own log.
    if ("child-" + session === e.session) e.parentKey = digest(e.native).slice(0, 24);
    if (session !== e.session) e.native = null;
  }
  return events;
}

// Only the current in-memory scan can confirm that a missing BB event
// belongs to an excluded native step. Never persist failed matches.
const exclusions = new WeakMap<Snapshot, { key: string | null; parentKey?: string; step: RolloutStep }[]>();
// A partial snapshot can include entries retained from deleted files. Only
// the prefix verified in this scan is eligible for a display subtotal.
const scanned = new WeakMap<Snapshot, { length: number; gaps: Set<number>; inherited: Set<string> }>();

function collect(files: FileData[], p: Period, plan: string, failed: boolean, forks: Map<RolloutStep, string>): Snapshot {
  const entries: Entry[] = [];
  const omitted: { key: string | null; parentKey?: string; step: RolloutStep }[] = [];
  const seen = new Set<string>();
  const gaps = new Set<number>();
  const inherited = new Set<string>();
  let skipped = 0,
    skippedTokens = 0,
    counterGaps = 0,
    duplicates = 0,
    partial = failed;
  for (const { row, data } of files) {
    const key = digest(row.id).slice(0, 24);
    const parentKey =
      row.originator === "bb" && typeof row.parent === "string" && row.parent
        ? digest(row.parent).slice(0, 24)
        : undefined;
    skipped += data.invalid;
    const inside = (at: number) => at >= p.start && at <= p.asOf! && at < p.end!;
    duplicates += data.duplicateTimes.filter(inside).length;
    partial ||= data.invalid > 0;
    for (const step of data.steps) {
      if (step.at < p.start || step.at > p.asOf! || step.at >= p.end!) continue;
      // Forks can repeat earlier turns. Identical counts in two unrelated
      // turns are legitimate, even if both landed in the same millisecond.
      const fingerprint = digest([step.turn || step.at, step.total, ...fields.map((k) => step[k])]).slice(
        0,
        32,
      );
      if (seen.has(fingerprint)) {
        // A fork can begin with its parent's final cumulative snapshot.
        // A verified replay is neither new usage nor a missing prefix.
        duplicates++;
        continue;
      }
      if (step.at < row.created) {
        if (step.missingPrefix) counterGaps++;
        duplicates++;
        continue;
      }
      const fork = forks.get(step);
      if (fork) inherited.add(fork);
      else if (step.missingPrefix) counterGaps++;
      if (!verified(step, p, plan)) {
        omitted.push({ key: row.originator === "bb" ? key : null, parentKey, step });
        skipped++;
        skippedTokens += step.tokens;
        continue;
      }
      const desktop = direct.has(row.originator) || (step.trigger !== null && clients.has(step.trigger));
      if (!desktop && (row.originator !== "bb" || step.trigger !== null)) {
        omitted.push({ key: null, step });
        skipped++;
        skippedTokens += step.tokens;
        continue;
      }
      seen.add(fingerprint);
      const { at, model, tokens, input, output, cacheRead, cacheWrite, reasoning } = step;
      const meter = matchingReset(step, p)?.used;
      if (step.missingPrefix && !fork && meter != null) gaps.add(Math.floor(meter));
      entries.push({
        key,
        parentKey,
        uid: fingerprint,
        meter,
        at,
        model,
        tokens,
        input,
        output,
        cacheRead,
        cacheWrite,
        reasoning,
        desktop,
      });
    }
    partial ||= counterGaps > 0;
  }
  const snapshot = {
    start: p.start,
    end: p.end!,
    checkedAt: p.asOf!,
    entries,
    skipped,
    skippedTokens,
    counterGaps,
    duplicates,
    partial,
  };
  if (omitted.length) exclusions.set(snapshot, omitted);
  scanned.set(snapshot, { length: entries.length, gaps, inherited });
  return snapshot;
}

// Match as many ordinary steps as possible, minimizing total time skew.
// Insert one step at a time. If its closest BB event is already taken,
// follow alternating paths through the contested events. Reassigning a
// pair refunds its previous distance. Uncontested steps need no search.
function matchNearby(links: Map<Entry, BBStep[]>) {
  const matches = new Map<Entry, BBStep>();
  const owner = new Map<BBStep, Entry>();
  const distance = (e: Entry, r: BBStep) => Math.abs(e.at - r.at);
  for (const [start, rows] of links) {
    if (rows.length === 1 && !owner.has(rows[0])) {
      matches.set(start, rows[0]);
      owner.set(rows[0], start);
      continue;
    }
    const cost = new Map([[start, 0]]);
    const via = new Map<BBStep, Entry>();
    const queue = [start];
    let free: BBStep | undefined,
      best = Infinity,
      drop = start;
    for (let i = 0; i < queue.length; i++) {
      const e = queue[i];
      for (const r of links.get(e)!) {
        const next = cost.get(e)! + distance(e, r);
        const prev = owner.get(r);
        if (!prev) {
          if (next < best) {
            best = next;
            free = r;
            via.set(r, e);
          }
          continue;
        }
        const delta = next - distance(prev, r);
        if (delta >= (cost.get(prev) ?? Infinity)) continue;
        cost.set(prev, delta);
        via.set(r, e);
        queue.push(prev);
        if (delta < cost.get(drop)! || (delta === cost.get(drop) && prev.at < drop.at)) drop = prev;
      }
    }
    // With no free event, only replace an older pairing if it improves
    // alignment. On a tie prefer the later step at the install boundary.
    if (!free) {
      free = matches.get(drop);
      matches.delete(drop);
    }
    while (free) {
      const e = via.get(free)!;
      const old = matches.get(e);
      matches.set(e, free);
      owner.set(free, e);
      free = old;
    }
  }
  return matches;
}

// Reserve close matches first. Otherwise an older step with the same counts
// could consume the BB event belonging to its neighbour. Both delegated and
// delayed matches need unique evidence in both directions.
function matchSteps(entries: Entry[], rows: BBStep[]) {
  const byTokens = new Map<number, BBStep[]>();
  for (const r of rows) {
    const list = byTokens.get(r.tokens) ?? [];
    list.push(r);
    byTokens.set(r.tokens, list);
  }
  const matches = new Map<Entry, BBStep>();
  const remaining = new Set(rows);
  const close = new Set<Entry>();
  const reserved = new Set<BBStep>();
  for (const late of [false, true]) {
    const ordinary = new Map<Entry, BBStep[]>();
    const links = new Map<Entry, BBStep[]>();
    const uses = new Map<BBStep, number>();
    for (const e of entries) {
      if (late && (e.desktop || close.has(e))) continue;
      const candidates = byTokens.get(e.tokens)?.filter((r) => {
        if (!remaining.has(r)) return false;
        const delay = r.at - e.at;
        if (late ? reserved.has(r) || delay <= 1000 || delay > 5000 : Math.abs(delay) > 1000) return false;
        if (r.session.startsWith("child-"))
          return !e.desktop && !!r.parentKey && r.parentKey === e.parentKey && sameCounts(r, e);
        if (e.parentKey) return false;
        if (!r.native) return !late && sameCounts(r, e);
        return digest(r.native).slice(0, 24) === e.key && (!late || sameCounts(r, e));
      });
      if (!candidates?.length) continue;
      if (!late) {
        close.add(e);
        for (const r of candidates) reserved.add(r);
        if (!e.parentKey) {
          ordinary.set(e, candidates);
          continue;
        }
      }
      links.set(e, candidates);
      for (const r of candidates) uses.set(r, (uses.get(r) ?? 0) + 1);
    }
    for (const [entry, row] of matchNearby(ordinary)) {
      matches.set(entry, row);
      remaining.delete(row);
    }
    for (const [e, candidates] of links) {
      const [r] = candidates;
      if (candidates.length !== 1 || uses.get(r) !== 1) continue;
      matches.set(e, r);
      remaining.delete(r);
    }
  }
  return { matches, remaining };
}

// Only reclassify one-to-one matches from the opted-in, verified profile.
// Already known steps also participate so a second scan cannot reuse one.
function resolveDelegations(ledger: Ledger, sub: string, windows: Snapshot[]) {
  const steps = new Map(
    windows.flatMap((w) =>
      w.entries.filter((e) => !e.desktop && e.parentKey).map((e) => [e.uid, e] as const),
    ),
  );
  if (!steps.size) return;
  const rows = bbSteps(
    ledger,
    sub,
    Math.min(...windows.map((w) => w.start)),
    Math.max(...windows.map((w) => w.checkedAt)),
  ).filter((r) => r.parentKey);
  const { matches } = matchSteps([...steps.values()], rows);
  const update = ledger.db.prepare(`UPDATE aq_events SET model=? WHERE id=? AND sub=? AND model='unknown'
    AND id NOT IN (SELECT id FROM aq_fixed_children)`);
  ledger.db.transaction(() => {
    for (const [step, row] of matches) {
      if (row.model === "unknown" && update.run(step.model, row.id, sub).changes) ledger.historyRevision++;
    }
  })();
}

// A snapshot is replaced, never added to the BB journal. Rejoin on every
// evaluation so a late BB event immediately takes precedence over a local copy.
export class DesktopUsage {
  private cache = new Map<string, { stamp: string; data: Parsed }>();
  private snapshots = new Map<string, Saved>();
  private failed = new Set<string>();
  private controller = new AbortController();
  private flight?: Promise<void>;
  constructor(
    private ledger: Ledger,
    private root = join(homedir(), ".codex"),
  ) {}
  private saved(key: string) {
    const result = this.snapshots.get(key) ?? this.ledger.get<Saved>(storage(key));
    if (result) this.snapshots.set(key, result);
    return result;
  }
  forget(key: string) {
    this.ledger.set(storage(key), undefined);
    this.snapshots.delete(key);
    this.failed.delete(key);
    this.cache.clear();
  }
  dispose() {
    this.controller.abort();
    this.cache.clear();
    this.snapshots.clear();
  }
  private async read(row: Native) {
    const signal = this.controller.signal;
    signal.throwIfAborted();
    const path = row.path,
      parts = relative(this.root, path).split(sep);
    if (
      !["sessions", "archived_sessions"].includes(parts[0]) ||
      parts.length < 2 ||
      !/^[a-z0-9-]{1,96}$/i.test(row.id) ||
      !basename(path).endsWith("-" + row.id + ".jsonl") ||
      !Number.isSafeInteger(row.created) ||
      join(this.root, ...parts) !== path
    )
      throw Error();
    const f = await safeFile(this.root, path);
    const stamp = digest([row.account, row.originator, f.dev, f.ino, f.ctimeMs, f.mtimeMs, f.size]);
    const previous = this.cache.get(row.id);
    if (previous?.stamp === stamp) return previous.data;
    const fd = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const actual = await fd.stat();
      if (!actual.isFile() || f.ino !== actual.ino || f.dev !== actual.dev) throw Error();
      const data = await parseRollout(fd, row, signal);
      signal.throwIfAborted();
      this.cache.set(row.id, { stamp, data });
      return data;
    } finally {
      await fd.close();
    }
  }
  refresh() {
    return (this.flight ??= this.scan().finally(() => {
      this.flight = undefined;
    }));
  }
  // A newly forked BB session can inherit an entire earlier conversation's
  // counters. Only the increment is new. Require the explicit parent, the
  // same verified profile, all counter categories and one exact BB event.
  private async forkPrefixes(files: FileData[], events: BBStep[], live: Set<string>) {
    const forks = new Map<RolloutStep, string>();
    const byId = new Map(files.map((f) => [f.row.id, f]));
    const children = files.filter(({ row, data }) => row.originator === "bb" && data.forkedFrom);
    const older = children.map(({ data }) => data.forkedFrom!).filter((id) => !byId.has(id));
    // A parent may have closed before this reset. Read it only as evidence,
    // never add it to the files used to count this period's activity.
    if (older.length) {
      for (const row of await inventory(this.root, 0, older)) {
        if (row.account !== children[0].row.account) continue;
        try {
          live.add(row.id);
          byId.set(row.id, { row, data: await this.read(row) });
        } catch {
          this.controller.signal.throwIfAborted();
        }
      }
    }
    for (const { row, data } of children) {
      const parent = byId.get(data.forkedFrom!);
      const first = data.steps[0];
      if (!parent || parent.row.account !== row.account || parent.row.created >= row.created ||
          parent.data.invalid || data.invalid || first.at < row.created || first.total <= first.tokens ||
          first.trigger !== null || !first.cumulative) continue;
      const prior = parent.data.steps.filter((step) => step.at <= row.created).at(-1)?.cumulative;
      if (!prior || !fields.every((k) => first.cumulative![k] === prior[k] + first[k])) continue;
      const proof = events.filter((e) => e.gap && e.native === row.id && e.model === first.model &&
        Math.abs(e.at - first.at) <= 1000 && sameCounts(e, first));
      if (proof.length === 1) forks.set(first, proof[0].id);
    }
    return forks;
  }
  private async scan() {
    const signal = this.controller.signal;
    const targets = this.ledger
      .subscriptions()
      .filter((s) => s.provider === "codex" && s.active && s.policy.includeDesktop);
    const live = new Set<string>();
    for (const s of targets) {
      if (signal.aborted) return;
      const saved = this.saved(s.key);
      try {
        const plan = tier(s);
        const periods = s.periods.filter(
          (p) =>
            p.end &&
            p.asOf &&
            p.start <= p.asOf &&
            p.end > p.asOf &&
            [300, 1440, 10080].includes(duration(p)),
        );
        if (!s.account || !plan || !periods.length) throw Error();
        const start = Math.min(...periods.map((p) => p.start));
        const events = bbSteps(this.ledger, s.key, start, Math.max(...periods.map((p) => p.asOf!)));
        const all = await inventory(this.root, start);
        const byId = new Map(all.map((r) => [r.id, r]));
        // An account's BB fingerprint and Codex creator ID are different
        // namespaces. Pin a local profile only via a real matching BB step.
        const anchors = new Set(
          events
            .map((e) => e.native && byId.get(e.native)?.account)
            .filter(Boolean)
            .map((id) => digest(id)),
        );
        if (anchors.size > 1 || (saved && anchors.size && !anchors.has(saved.profile))) throw Error();
        const profile = saved?.profile ?? [...anchors][0];
        if (!profile) throw Error();
        const files: FileData[] = [];
        let failure = false;
        for (const row of all) {
          if (!row.account || digest(row.account) !== profile) continue;
          live.add(row.id);
          try {
            files.push({ row, data: await this.read(row) });
          } catch {
            signal.throwIfAborted();
            failure = true;
          }
        }
        signal.throwIfAborted();
        if (
          !saved &&
          !files.some(({ row, data }) =>
            events.some(
              (e) =>
                e.native === row.id &&
                data.steps.some(
                  (step) =>
                    Math.abs(step.at - e.at) <= 1000 &&
                    step.at >= row.created &&
                    sameCounts(step, e) &&
                    periods.some((p) => verified(step, p, plan)),
                ),
            ),
          )
        )
          throw Error();
        const forks = await this.forkPrefixes(files, events, live);
        signal.throwIfAborted();
        const windows = periods.map((p) => {
          const next = collect(files, p, plan, failure, forks);
          const old =
            saved?.plan === plan && saved.windows.find((w) => w.start === p.start && w.end === p.end);
          if (old) {
            // Never lose previously verified spend on rotation, deletion
            // or an interrupted read. Retire these counters at reset.
            const keys = new Set(next.entries.map((e) => e.uid));
            for (const entry of old.entries)
              if (!keys.has(entry.uid) && entry.at <= next.checkedAt) {
                next.entries.push(entry);
                next.partial = true;
              }
          }
          return next;
        });
        const current = this.ledger.find(s.key);
        if (
          !current?.active ||
          !current.policy.includeDesktop ||
          tier(current) !== plan ||
          this.saved(s.key) !== saved
        )
          continue;
        resolveDelegations(this.ledger, s.key, windows);
        const result = { profile, plan, windows, failed: false };
        // Do not rewrite a whole week to the WAL on every idle timer tick.
        // A restart uses the last durable time until the first successful scan.
        const unchanged =
          saved &&
          !saved.failed &&
          plan === saved.plan &&
          windows.length === saved.windows.length &&
          windows.every((w, i) => {
            const old = saved.windows[i];
            return (
              w.start === old.start &&
              w.end === old.end &&
              w.skipped === old.skipped &&
              w.counterGaps === old.counterGaps &&
              w.skippedTokens === old.skippedTokens &&
              w.partial === old.partial &&
              w.duplicates === old.duplicates &&
              w.entries.length === old.entries.length &&
              w.entries.every((e, j) => {
                const prior = old.entries[j];
                return (
                  prior.uid === e.uid &&
                  prior.at === e.at &&
                  prior.key === e.key &&
                  prior.parentKey === e.parentKey &&
                  prior.desktop === e.desktop &&
                  prior.meter === e.meter &&
                  prior.model === e.model
                );
              })
            );
          });
        if (!unchanged) this.ledger.set(storage(s.key), result);
        this.snapshots.set(s.key, result);
        this.failed.delete(s.key);
      } catch {
        if (signal.aborted) return;
        this.failed.add(s.key);
        if (saved && !saved.failed && this.snapshots.get(s.key) === saved) {
          saved.failed = true;
          this.ledger.set(storage(s.key), saved);
        }
      }
    }
    for (const id of this.cache.keys()) if (!live.has(id)) this.cache.delete(id);
  }

  append(
    s: Subscription,
    p: Period,
    sessions: Session[],
    family: string | undefined,
    now: number,
    meterCosts?: Map<number, number>,
    verifiedCosts?: VerifiedCosts,
  ): MacUsage | undefined {
    if (!s.policy.includeDesktop || s.provider !== "codex") return;
    const state = this.saved(s.key);
    const win =
      s.active &&
      state?.plan === tier(s) &&
      state.windows.find((w) => w.start === p.start && w.end === p.end && w.checkedAt <= now);
    const mac: MacUsage = {
      bbTokens: sessions.reduce((n, t) => n + t.tokens, 0),
      desktopTokens: 0,
      bbUsed: null,
      desktopUsed: null,
      matchedTokens: 0,
      beforeInstall: 0,
      skipped: 0,
      reviewTokens: 0,
      duplicates: 0,
      checkedAt: null,
      status:
        this.failed.has(s.key) || !s.active || !p.end || ![300, 1440, 10080].includes(duration(p))
          ? "unavailable"
          : "pending",
    };
    if (!win) return mac;
    mac.checkedAt = win.checkedAt;
    mac.status =
      win.partial || !!win.skipped || state?.failed || now - win.checkedAt > 180000 ? "partial" : "ready";
    mac.skipped = win.skipped;
    mac.skippedTokens = win.skippedTokens;
    mac.counterGaps = win.counterGaps;
    mac.duplicates = win.duplicates;
    const installed = (
      this.ledger.db.prepare("SELECT installed FROM qs_scan_meta WHERE id=1").get() as {
        installed: number;
      }
    ).installed;
    const recorded = bbSteps(this.ledger, s.key, p.start, Math.min(now, win.end - 1));
    const { matches, remaining } = matchSteps(win.entries, recorded);
    const grouped = new Map<string, Session>();
    // Unattributed steps outside the verified account/window stay excluded.
    // Their presence marks the report partial, but does not invalidate known bands.
    const current = scanned.get(win);
    const aligned = win.checkedAt === p.asOf && !state?.failed && now - win.checkedAt <= 180000;
    if (aligned && current?.inherited.size)
      mac.inheritedGaps = recorded.filter((r) => r.gap && current.inherited.has(r.id)).length;
    const complete = !win.partial && !win.counterGaps;
    // A gap in a cumulative counter is not a price for the missing work.
    // Preserve verified last steps, but never learn a rate from a broken run
    // or feed this subtotal to the guard or the complete report.
    if (aligned && !complete && current && verifiedCosts) {
      verifiedCosts.unlocated = true;
      for (const band of current.gaps) verifiedCosts.incomplete.add(band);
    }
    // A missing step can make a band too cheap to use as a rate sample.
    // Its verified neighbours still contribute to the displayed usage.
    const markGap = (meter?: number) => {
      if (!aligned || !verifiedCosts) return;
      if (meter == null) verifiedCosts.unlocated = true;
      else verifiedCosts.incomplete.add(Math.floor(meter));
    };
    let completeMeter = aligned && complete && (!win.skipped || !!s.policy.shareCalibrated);
    const addVerified = (row: Pick<Session, "threadId" | "session" | "model">, band: number, cost: number, n: number) => {
      if (!verifiedCosts) return;
      const key = sessionKey(row);
      const rows = verifiedCosts.bands.get(band) ?? new Map<string, number>();
      rows.set(key, (rows.get(key) ?? 0) + cost);
      verifiedCosts.bands.set(band, rows);
      const tokens = verifiedCosts.tokens.get(band) ?? new Map<string, number>();
      tokens.set(key, (tokens.get(key) ?? 0) + n);
      verifiedCosts.tokens.set(band, tokens);
    };
    for (const [index, e] of win.entries.entries()) {
      if (family && !matchesModel(e.model, family)) continue;
      const bb = matches.get(e);
      // BB owns its post-install events even before its stream catches up.
      if (!bb && !e.desktop && e.at >= installed) {
        markGap(e.meter);
        mac.skipped++;
        mac.skippedTokens += e.tokens;
        mac.status = "partial";
        continue;
      }
      const origin = e.desktop ? "desktop" : "bb-history";
      const local = { threadId: origin + "-" + e.key, session: e.key, model: e.model };
      // Count the verified native step once, including steps matched to BB.
      // Keep meter history local and aligned to the provider poll.
      if (
        meterCosts &&
        (completeMeter || (aligned && verifiedCosts && (complete || index < (current?.length ?? 0)))) &&
        (e.model !== "codex-auto-review" || s.policy.modelWeights?.[e.model])
      ) {
        const cost = weightedUnits(e, s.policy.weights, s.policy.modelWeights);
        if (e.meter == null || cost == null || !Number.isFinite(cost)) {
          completeMeter = false;
          markGap(e.meter);
        } else if (cost > 0) {
          const band = Math.floor(e.meter);
          if (completeMeter) meterCosts.set(band, (meterCosts.get(band) ?? 0) + cost);
          // Deduplication can tolerate a time/count match. Charging a specific
          // BB row also requires proof of the session and the model we priced.
          if (bb && ((!bb.native && !bb.parentKey) || bb.model !== e.model || !sameCounts(bb, e)))
            markGap(e.meter);
          else addVerified(bb ?? local, band, cost, e.tokens);
        }
      }
      if (bb) {
        mac.matchedTokens += e.tokens;
        continue;
      }
      if (e.at < installed) mac.beforeInstall += e.tokens;
      if (e.desktop) mac.desktopTokens += e.tokens;
      else mac.bbTokens += e.tokens;
      if (e.model === "codex-auto-review") mac.reviewTokens += e.tokens;
      const key = sessionKey(local);
      const row: Session = grouped.get(key) ?? {
        origin,
        ...local,
        title: e.desktop ? "Codex outside BB" : "BB before install",
        last: 0,
        eventCount: 0,
        tokens: 0,
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        reasoning: 0,
      };
      for (const field of fields) row[field] += e[field];
      row.last = Math.max(e.at, row.last);
      row.eventCount = (row.eventCount ?? 0) + 1;
      grouped.set(key, row);
    }
    // Ignore an unmatched BB row only when it is the same excluded
    // step. Consume each match once. It contributes nothing to the bands.
    if (meterCosts) {
      const skipped = (exclusions.get(win) ?? []).filter(
        ({ step }) =>
          (!family || matchesModel(step.model, family)) &&
          (step.model !== "codex-auto-review" || s.policy.modelWeights?.[step.model]),
      );
      // A durable snapshot cannot prove exclusions until the next scan.
      if (win.skipped && !exclusions.has(win)) completeMeter = false;
      for (const r of remaining) {
        if (
          r.at > win.checkedAt ||
          (family && !matchesModel(r.model, family)) ||
          (r.model === "codex-auto-review" && !s.policy.modelWeights?.[r.model])
        )
          continue;
        const match = skipped.findIndex(
          ({ key, parentKey, step }) =>
            (r.parentKey ? r.parentKey === parentKey : r.native && digest(r.native).slice(0, 24) === key) &&
            Math.abs(r.at - step.at) <= 1000 &&
            sameCounts(r, step),
        );
        if (match < 0) {
          completeMeter = false;
          markGap();
        } else {
          const [{ step }] = skipped.splice(match, 1);
          // A tierless sample alone cannot prove a plan or teach a rate.
          // Recover only the cost of the already recorded BB event with
          // the exact same reset, session, categories and named model.
          const reset = matchingReset(step, p);
          if (aligned && !step.plan && step.trigger === null && r.native && r.model === step.model &&
              reset?.end === p.end && reset.used != null && reset.used <= (p.used ?? -1)) {
            const cost = weightedUnits(step, s.policy.weights, s.policy.modelWeights);
            if (cost && cost > 0) {
              completeMeter = false;
              markGap(reset.used);
              addVerified(r, Math.floor(reset.used), cost, step.tokens);
            }
          }
        }
      }
      if (!completeMeter || skipped.length || mac.skipped !== win.skipped) meterCosts.clear();
    }
    for (const row of grouped.values()) sessions.push(row);
    return mac;
  }
}
