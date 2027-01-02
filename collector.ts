import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { childLaunches, childResponse, type ChildLaunch } from "./childModels.js";
import { createHash } from "node:crypto";
import type { CollectorSink, Limits, UsageEvent } from "./types.js";

type Row = Awaited<ReturnType<BbPluginApi["sdk"]["threads"]["events"]["list"]>>[number];
type Snapshot = Extract<Row, { type: "thread/tokenUsage/updated" }>["data"]["tokenUsage"]["total"];
type Counts = Pick<UsageEvent, "input" | "output" | "cacheRead" | "cacheWrite" | "reasoning" | "tokens">;
type Thread = {
  id: string;
  title?: string | null;
  providerId: string;
  environmentId: string | null;
  environmentHostId?: string | null;
  createdAt: number;
  updatedAt: number;
  status: string;
};
type PendingRequest = {
  key: string;
  model: string;
  seq: number;
  account: string | null;
  host: string;
  boundSince?: number;
  provisioningAt?: number;
  ambiguous: boolean;
};
const requestKey = (id: string) => createHash("sha256").update(id).digest("hex");
type Cursor = {
  seq: number;
  model: string;
  turnId?: string;
  providerThreadId?: string;
  cumulative?: Counts;
  account?: string | null;
  host?: string;
  ambiguous?: boolean;
  boundSince?: number;
  requested?: boolean;
  requests?: PendingRequest[];
  opening?: { seq: number; providerThreadId: string; previousModel: string };
  changed?: boolean;
  resumed?: boolean;
  launch?: ChildLaunch;
  children?: Cursor[];
  recentChildren?: Cursor[];
  completedTurn?: string;
};
type Binding = { account: string | null; since: number; inactive: number };

const types = [
  "client/turn/requested",
  "client/turn/start",
  "provider/modelFallback",
  "thread/contextWindowUsage/updated",
  "thread/tokenUsage/updated",
  "turn/started",
  "turn/input/accepted",
  "turn/completed",
  "system/thread/interrupted",
  "client/turn/rejected",
] as const;

function count(n?: number) {
  return n != null && Number.isSafeInteger(n) && n > 0 ? n : 0;
}

// The model field on the provider's limit can be a family (e.g. Antigravity's
// Claude / GPT) or a specific model. Don't apply its limit to unrelated models.
export function matchesModel(model: string, group: string): boolean {
  const m = model.trim().toLowerCase();
  const g = group
    .trim()
    .toLowerCase()
    .replace(/\s+models?$/, "");
  if (!g || ["all", "*", "any", "total", "all models"].includes(g)) return true;
  if (!m || m === "unknown") return false;
  if (m === g) return true;
  const slug = (s: string) => s.replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  const family = (name: string) => {
    if (/gemini|neon|hydrogen|helium|carbon/.test(name)) return "gemini";
    if (/claude|opus|sonnet|haiku|fable/.test(name)) return "claude";
    if (/gpt|codex|openai|\bo[134]\b/.test(name)) return "gpt";
    return null;
  };
  return g.split(/\s*(?:[,/+&]|\band\b)\s*/).some((part) => {
    if (!part) return false;
    if (["gemini", "claude", "gpt", "openai", "codex"].includes(part)) return family(m) === family(part);
    const id = slug(part);
    return (
      (!!id && m.split("/").some((s) => slug(s) === id || slug(s).startsWith(id + "-"))) ||
      (["opus", "sonnet", "haiku", "fable", "flash", "pro"].includes(part) &&
        m.split(/[^a-z0-9]+/).includes(part))
    );
  });
}

// Codex counts cached input inside inputTokens. Claude reports it separately
// and cachedInputTokens can already be the sum of cache reads and writes.
// The provider's total is authoritative; reasoning is a subset of output.
export function tokenCounts(raw: Snapshot): Counts {
  const cacheWrite = count(raw.cacheWriteInputTokens);
  const cacheRead =
    raw.cacheReadInputTokens == null
      ? Math.max(0, count(raw.cachedInputTokens) - cacheWrite)
      : count(raw.cacheReadInputTokens);
  const output = count(raw.outputTokens);
  const input = count(raw.inputTokens);
  const tokens =
    count(raw.totalTokens) || input + output + (input < cacheRead + cacheWrite ? cacheRead + cacheWrite : 0);
  const remaining = Math.max(0, tokens - output);
  const write = Math.min(cacheWrite, remaining);
  const read = Math.min(cacheRead, remaining - write);
  return {
    tokens,
    input: remaining - write - read,
    cacheRead: read,
    cacheWrite: write,
    output: Math.min(tokens, output),
    reasoning: Math.min(count(raw.reasoningOutputTokens), output, tokens),
  };
}

function subtract(total: Counts, before: Counts): Counts | null {
  const delta = {
    tokens: total.tokens - before.tokens,
    input: total.input - before.input,
    cacheRead: total.cacheRead - before.cacheRead,
    cacheWrite: total.cacheWrite - before.cacheWrite,
    output: total.output - before.output,
    reasoning: total.reasoning - before.reasoning,
  };
  return Object.values(delta).some((n) => n < 0) || delta.reasoning > delta.output ? null : delta;
}

// BB retains only a tail of some histories. A first observation or a reset
// must not charge the entire pre-existing context to a single call.
export function tokenDelta(before: Counts | undefined, total: Counts, last: Counts): Counts | null {
  if (before && total.tokens === before.tokens) return null;
  // A new counter may already exceed the previous one under the same session ID.
  if (!before || total.tokens === last.tokens) return last.tokens ? last : null;
  return subtract(total, before) ?? (last.tokens ? last : null);
}

function fingerprint(key: unknown, email: string | null) {
  const value = typeof key === "string" && key.trim() ? key.trim() : email?.trim().toLowerCase();
  return value ? createHash("sha256").update(value).digest("hex").slice(0, 20) : null;
}

function parseEnd(value: string | null) {
  const ms = value ? Date.parse(value) : NaN;
  return Number.isFinite(ms) ? ms : null;
}

function windowLabel(label: string, kind: unknown) {
  // Some scoped windows contain just a model name in the label, e.g.
  // Claude's "Sonnet" weekly limit. Preserve the period for ledger bucketing.
  const unit = kind === "weekly" ? "7d" : kind === "daily" ? "1d" : kind === "five-hour" ? "5h" : "";
  return !unit || /week|daily|day|hour|\d\s*[hwd]\b/i.test(label) ? label : label + " · " + unit;
}

export function startCollector(
  bb: BbPluginApi,
  sink: CollectorSink,
  includesDesktop?: (meta: Pick<UsageEvent, "provider" | "host" | "account">) => boolean,
) {
  const db = bb.storage.database();
  const abort = new AbortController();
  const { signal } = abort;
  const now = Date.now();
  db.exec(`
    CREATE TABLE IF NOT EXISTS qs_scan(thread TEXT PRIMARY KEY, state TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS qs_scan_meta(id INTEGER PRIMARY KEY, installed INTEGER NOT NULL, scanned INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS qs_bindings(
      provider TEXT NOT NULL, host TEXT NOT NULL, account TEXT, since INTEGER NOT NULL,
      PRIMARY KEY(provider,host));
    CREATE TABLE IF NOT EXISTS qs_signed_out(
      provider TEXT NOT NULL, host TEXT NOT NULL, PRIMARY KEY(provider,host));
  `);
  const fresh = db.prepare("INSERT OR IGNORE INTO qs_scan_meta VALUES (1,?,?)").run(now, now).changes > 0;
  const startupBindings = new Map<string, number>();
  const { installed } = db.prepare("SELECT installed FROM qs_scan_meta WHERE id=1").get() as {
    installed: number;
  };
  const read = db.prepare("SELECT state FROM qs_scan WHERE thread=?");
  const save = db.prepare("INSERT OR REPLACE INTO qs_scan VALUES (?,?)");
  // Keep the original binding columns compatible with 0.1.0 positional inserts.
  const binding = db.prepare(
    `SELECT account,since,qs_signed_out.host IS NOT NULL AS inactive FROM qs_bindings
      LEFT JOIN qs_signed_out USING(provider,host) WHERE provider=? AND host=?`,
  );
  const bind = db.prepare("INSERT OR REPLACE INTO qs_bindings VALUES (?,?,?,?)");
  const markOut = db.prepare("INSERT OR IGNORE INTO qs_signed_out VALUES (?,?)");
  const markIn = db.prepare("DELETE FROM qs_signed_out WHERE provider=? AND host=?");
  const hostByEnvironment = new Map<string, string>();

  // The built-in Codex, Claude Code and ACP usage sources call this same
  // host-specific SDK route. No agent credentials or transcripts are needed.
  async function poll(hostId: string | undefined, refresh: boolean) {
    const host = hostId ?? "local";
    const result = await bb.sdk.system.usageLimits({ hostId, refresh, signal });
    if (signal.aborted) return;
    try {
      applyLimits(host, result);
    } finally {
      // All providers in one reply are processed before dispatch can resume.
      sink.flush?.();
    }
  }

  function applyLimits(host: string, result: Awaited<ReturnType<typeof bb.sdk.system.usageLimits>>) {
    for (const [provider, value] of Object.entries(result)) {
      const at = Date.now();
      const old = binding.get(provider, host) as Binding | undefined;
      if (value.status === "expired" || value.status === "unauthenticated") {
        // An API-only provider has no previous subscription binding. Persist
        // actual sign-outs, even if the adapter never returned an account ID.
        if (old && !old.inactive) {
          sink.limits({ provider, host, account: old.account, at, windows: [], inactive: true });
          markOut.run(provider, host);
        }
        continue;
      }
      if (value.status !== "ok") continue; // transient failure, keep last observation
      const account = fingerprint(value.accountKey, value.accountEmail);
      const windows: Limits["windows"] = [];
      for (const w of value.windows) {
        if (!Number.isFinite(w.usedPercent)) continue;
        const model = typeof w.model === "string" ? w.model.trim() : "";
        windows.push({
          label: windowLabel(w.label, w.kind),
          used: Math.max(0, Math.min(100, w.usedPercent)),
          end: parseEnd(w.resetsAt),
          ...(model && { model }),
        });
      }
      if (!windows.length && !account) continue;
      sink.accountLabel?.({ provider, host, account }, value.accountEmail);
      sink.limits({ provider, host, account, at, windows, planLabel: value.planLabel ?? null });
      if (!old || old.inactive || old.account !== account) {
        // Backlogged events between an old account and a newly observed one
        // must not be stamped with the new identity.
        bind.run(provider, host, account, at);
        if (fresh && !old && !firstInventoryDone) startupBindings.set(JSON.stringify([provider, host]), at);
        if (old?.inactive) markIn.run(provider, host);
      }
    }
  }

  async function pollLimits(refresh: boolean) {
    let ids: (string | undefined)[];
    try {
      const hosts = await bb.sdk.hosts.list({ signal });
      ids = hosts.length ? hosts.filter((h) => h.status !== "disconnected").map((h) => h.id) : [undefined];
    } catch {
      ids = [undefined]; // SDK can also address the primary host implicitly.
    }
    if (signal.aborted) return;
    await Promise.all(
      ids.map((id) =>
        poll(id, refresh).catch(() => {
          if (!signal.aborted) bb.log.debug("Quota Share: provider counters unavailable");
        }),
      ),
    );
  }

  async function resolveHost(thread: Thread) {
    const env = thread.environmentId;
    if (!env) return thread.environmentHostId ?? "local";
    const known = thread.environmentHostId ?? hostByEnvironment.get(env);
    if (known) return known;
    const item = await bb.sdk.environments.get({ environmentId: env, signal });
    if (hostByEnvironment.size >= 2048) hostByEnvironment.clear();
    hostByEnvironment.set(env, item.hostId);
    return item.hostId;
  }

  // Only store the numeric running total, provider/model identifiers and
  // sequence. Never persist client/turn/requested bodies or provider errors.
  async function consume(thread: Thread, host: string, root: Cursor, rows: Row[]) {
    const launches = thread.providerId === "codex" ? await childLaunches(bb, thread.id, rows, signal) : undefined;
    if (signal.aborted) return;
    try {
      processPage(thread, host, root, rows, launches);
    } finally {
      // Publish committed deltas even if a later row fails. Never advance the
      // cursor until quota checks and staging have seen this page.
      sink.flush?.();
    }
    save.run(thread.id, JSON.stringify(root));
  }

  function processPage(thread: Thread, host: string, root: Cursor, rows: Row[], launches?: Map<number, ChildLaunch>) {
    let cur = root;
    const provider = thread.providerId;
    const current = binding.get(provider, host) as Binding | undefined;
    const account = current?.account ?? null;
    const unavailable = !!current?.inactive;
    // Live events on an assigned host can arrive during the first inventory
    // of a fresh install. Keep their original coverage without backdating
    // the observation used to authorize a request from an unassigned host.
    const since =
      current && startupBindings.get(JSON.stringify([provider, host])) === current.since
        ? installed
        : current?.since;
    const bindTurn = (at: number) => {
      if (
        cur.account !== account ||
        cur.host !== host ||
        (cur.boundSince !== undefined && cur.boundSince !== current?.since)
      )
        cur.changed = true;
      cur.boundSince = current?.since;
      cur.account = account;
      cur.host = host;
      cur.ambiguous = unavailable || (since != null && since > installed && at < since);
    };
    const selectModel = (name: string) => {
      const model = name.trim() || "unknown";
      if (model !== cur.model) cur.changed = true;
      cur.model = model;
    };
    const takeRequest = (id: string) => {
      if (!id || !cur.requests?.length) return;
      const key = requestKey(id);
      const index = cur.requests.findIndex((r) => r.key === key);
      if (index >= 0) return cur.requests.splice(index, 1)[0];
    };
    for (const row of rows) {
      if (row.seq <= root.seq) continue;
      const at = row.createdAt;
      const turnId = row.scope.kind === "turn" ? row.scope.turnId : undefined;
      // BB multiplexes delegated Codex runs under the parent's providerThreadId.
      // Each child has its own cumulative counter, model and account binding.
      cur = root;
      if (provider === "codex" && turnId) {
        let child = root.children?.find((c) => c.turnId === turnId);
        if (!child && row.type === "turn/started" && row.data.parentToolCallId) {
          const source = launches?.get(row.seq);
          // A retained tool start can belong to an earlier turn on this
          // session. Check the active parent, including nested delegations.
          const launch = source?.parentTurn &&
            (source.parentTurn === root.turnId || root.children?.some((c) => c.turnId === source.parentTurn))
            ? source : { session: row.data.providerThreadId };
          child = { seq: 0, model: launch.model ?? "unknown", turnId, launch };
          root.children = [...(root.children ?? []), child];
          cur = child;
          bindTurn(at);
        }
        if (child) cur = child;
        else if (row.type === "thread/tokenUsage/updated") {
          const recent = root.recentChildren?.find((c) => c.turnId === turnId);
          const parent = root.turnId ?? root.completedTurn;
          if (recent) cur = recent;
          else if (parent && turnId !== parent) {
            // A truncated or evicted delegation cannot establish a new
            // baseline for an unrelated turn in the same provider session.
            root.seq = row.seq;
            continue;
          }
        }
      }
      if (row.type === "client/turn/requested") {
        // A queued request can arrive before the previous turn's final usage.
        // Only the acceptance links the request to its actual turn. Even a
        // steer targeting the old turn can start a new one.
        const { requestId, execution } = row.data;
        if (requestId) {
          takeRequest(requestId);
          cur.requests = [
            ...(cur.requests ?? []),
            {
              key: requestKey(requestId),
              model: execution.model,
              seq: row.seq,
              account,
              host,
              boundSince: current?.since,
              // A worktree request can precede assignment to a real host.
              ...(!thread.environmentId && !thread.environmentHostId && !current && { provisioningAt: at }),
              ambiguous: unavailable || (since != null && since > installed && at < since),
            },
          ].slice(-32);
        } else {
          // Legacy histories lack the request/acceptance pair.
          selectModel(execution.model);
          bindTurn(at);
          cur.requested = true;
        }
      } else if (row.type === "client/turn/start") {
        const model = row.data.request.params.model;
        if (!cur.requested) {
          bindTurn(at);
          selectModel(typeof model === "string" ? model : "");
          cur.requested = true;
        } else if (typeof model === "string" && model.trim()) selectModel(model);
      } else if (row.type === "turn/started") {
        // Spawned turns and retained history need not include a client request.
        // Never inherit an unrelated turn's model or subscription in that case.
        if (!turnId || cur.turnId !== turnId) {
          // A different client may have continued this session between BB turns.
          cur.resumed = !!cur.cumulative;
          cur.opening = undefined;
          if (!cur.requested) {
            bindTurn(at);
            if (turnId && cur.requests?.length) {
              cur.opening = {
                seq: row.seq,
                providerThreadId: row.data.providerThreadId,
                previousModel: cur.model,
              };
              cur.model = "unknown";
            } else selectModel("");
          }
        }
        cur.requested = false;
        cur.turnId = turnId;
      } else if (row.type === "turn/input/accepted") {
        const request = takeRequest(row.data.clientRequestId);
        // A subsequent steer must not override the active model or a fallback.
        if (turnId && turnId === cur.turnId && cur.opening) {
          const opening = cur.opening;
          cur.opening = undefined;
          if (
            request &&
            request.seq < opening.seq &&
            row.data.providerThreadId === opening.providerThreadId
          ) {
            if (cur.model === "unknown") {
              // Compare with the actual previous model, not the temporary
              // unknown while waiting for acceptance across an event page.
              cur.model = opening.previousModel;
              selectModel(request.model);
            }
            const provisioned =
              request.provisioningAt != null &&
              !!thread.environmentId &&
              current &&
              !current.inactive &&
              current.since <= request.provisioningAt;
            if (
              request.ambiguous ||
              (!provisioned &&
                (request.host !== host ||
                  request.account !== account ||
                  request.boundSince !== current?.since))
            )
              cur.ambiguous = true;
          } else {
            cur.changed = true;
            cur.ambiguous = true;
          }
        }
      } else if (cur.launch && (row.type === "provider/modelFallback" || row.type === "thread/contextWindowUsage/updated")) {
        const model = childResponse(row, cur.launch);
        if (model) selectModel(model);
      } else if (row.type === "provider/modelFallback") {
        if (!turnId || turnId === cur.turnId) selectModel(row.data.fallbackModel);
      } else if (row.type === "thread/tokenUsage/updated") {
        const { providerThreadId, tokenUsage } = row.data;
        const before = providerThreadId === cur.providerThreadId ? cur.cumulative : undefined;
        const cumulative = tokenCounts(tokenUsage.total);
        const last = tokenCounts(tokenUsage.last);
        // A late replay of an older snapshot cannot reset a finished child's
        // high-water mark. Real resets on live turns still follow tokenDelta.
        if (before && cumulative.tokens < before.tokens && root.recentChildren?.includes(cur)) {
          root.seq = row.seq;
          continue;
        }
        const delta = tokenDelta(before, cumulative, last);
        if (delta && at >= installed) {
          const ambiguous =
            !!cur.opening ||
            unavailable ||
            !!cur.ambiguous ||
            (since != null && at < since) ||
            (cur.boundSince !== undefined && cur.boundSince !== current?.since) ||
            (cur.account !== undefined && cur.account !== account) ||
            (cur.host !== undefined && cur.host !== host) ||
            (!!turnId && !!cur.turnId && turnId !== cur.turnId);
          const event = {
            id: thread.id + ":" + row.seq,
            at,
            threadId: thread.id,
            session: providerThreadId
              ? (cur === root ? "" : "child-") +
                createHash("sha256")
                  .update(JSON.stringify([thread.id, providerThreadId]))
                  .digest("hex")
                  .slice(0, 16)
              : undefined,
            turnId,
            title: thread.title ?? undefined,
            provider,
            host,
            model: cur.launch && cur.launch.session !== providerThreadId ? "unknown" : cur.model,
            account: ambiguous ? null : account,
            ambiguous,
          };
          // A resumed Codex counter can include Desktop steps counted separately.
          // Only the last step is confirmed as BB. Preserve ordinary same-turn
          // deltas and BB-only accounting even when intermediate events are absent.
          const mixed =
            delta.tokens > last.tokens &&
            cur.resumed &&
            provider === "codex" &&
            includesDesktop?.({ provider, host, account });
          // Separate IDs make retries safe even if one write was interrupted.
          if ((cur.changed || mixed) && delta.tokens > last.tokens) {
            // Revised cache/output categories can prevent subtracting individual
            // fields. A mixed prefix still has a known token count, not a price.
            const gap =
              subtract(delta, last) ??
              (mixed
                ? {
                    tokens: delta.tokens - last.tokens,
                    input: 0,
                    output: 0,
                    reasoning: 0,
                    cacheRead: 0,
                    cacheWrite: 0,
                  }
                : null);
            sink.usage({
              ...event,
              ...(gap ?? delta),
              id: event.id + ":gap",
              ...(!ambiguous && { gapAccount: account }),
              model: "unknown",
              account: null,
              ambiguous: true,
              incomplete: true,
            });
            if (gap && last.tokens) sink.usage({ ...event, ...last, incomplete: true });
          } else {
            // The prefix before a first retained sample may predate installation.
            // Record only the last known step and disallow calibrating on it.
            // A resumed delegation starts a new BB turn with a pre-existing
            // counter. Its prefix belongs to a previous delegated turn.
            const incomplete =
              (cur === root || !!before) &&
              cumulative.tokens !== last.tokens &&
              (!before || before.tokens + delta.tokens !== cumulative.tokens || delta.tokens < last.tokens);
            sink.usage({ ...event, ...delta, ...(incomplete && { incomplete }) });
          }
        }
        if (!before || before.tokens !== cumulative.tokens) {
          cur.changed = false;
          cur.resumed = false;
        }
        cur.cumulative = cumulative;
        cur.providerThreadId = providerThreadId;
      } else if (row.type === "client/turn/rejected" && row.data.requestId) {
        takeRequest(row.data.requestId);
        // The rejected request may have been queued behind a live turn.
        if (!cur.turnId && at >= installed) sink.finished(thread.id, turnId);
      } else if (
        row.type === "turn/completed" ||
        row.type === "system/thread/interrupted" ||
        row.type === "client/turn/rejected"
      ) {
        if (at >= installed) sink.finished(thread.id, turnId ?? cur.turnId);
        if (!turnId || turnId === cur.turnId || !cur.turnId) {
          // Final usage can follow completion, even across a restart. Keep
          // the child turn ID and last counter for late deltas and replays.
          if (root.children?.length && (cur !== root || !turnId)) {
            const finished = cur === root ? root.children : [cur];
            root.recentChildren = [...(root.recentChildren ?? []), ...finished].slice(-32);
            root.children = cur === root ? [] : root.children.filter((c) => c !== cur);
          }
          if (cur === root) {
            if (provider === "codex" && cur.turnId) cur.completedTurn = cur.turnId;
            cur.turnId = undefined;
            cur.opening = undefined;
            cur.requested = false;
            if (row.type === "system/thread/interrupted") cur.requests = undefined;
          }
        }
      }
      root.seq = row.seq;
    }
  }

  async function scan(thread: Thread) {
    const host = await resolveHost(thread);
    if (signal.aborted) return;
    const saved = read.get(thread.id) as { state: string } | undefined;
    const cur: Cursor = saved ? JSON.parse(saved.state) : { seq: 0, model: "unknown" };
    if (!saved && thread.createdAt < installed) {
      // Find the first relevant page for an existing session. Consume an
      // earlier page as a baseline, never as current subscription spend.
      let beforeSeq: number | undefined;
      while (!signal.aborted) {
        const page: Row[] = await bb.sdk.threads.events.list({
          threadId: thread.id,
          beforeSeq,
          order: "desc",
          types,
          limit: 100,
          signal,
        });
        if (!page.length || signal.aborted) break;
        const oldest = page[page.length - 1];
        if (page.length < 100 || oldest.createdAt < installed) {
          await consume(thread, host, cur, page.reverse());
          break;
        }
        if (beforeSeq !== undefined && oldest.seq >= beforeSeq) throw Error("Non-paging BB history");
        beforeSeq = oldest.seq;
      }
    }
    while (!signal.aborted) {
      const page = await bb.sdk.threads.events.list({
        threadId: thread.id,
        afterSeq: cur.seq || undefined,
        order: "asc",
        types,
        limit: 100,
        signal,
      });
      if (!page.length || signal.aborted) return;
      const seq = cur.seq;
      await consume(thread, host, cur, page);
      if (page.length < 100 || cur.seq <= seq) return;
    }
  }

  // Re-read after a concurrent notification; dropping a wake-up can lose
  // a thread's final usage update just as it becomes idle.
  const pending = new Map<string, Thread>();
  const running = new Map<string, Promise<void>>();
  function schedule(thread: Thread): Promise<void> {
    if (signal.aborted) return Promise.resolve();
    pending.set(thread.id, thread);
    const previous = running.get(thread.id);
    if (previous) return previous;
    const task = (async () => {
      try {
        while (!signal.aborted && pending.has(thread.id)) {
          const next = pending.get(thread.id)!;
          pending.delete(thread.id);
          await scan(next);
        }
      } catch {
        if (!signal.aborted) {
          bb.log.debug("Quota Share: thread scan failed; will retry");
          if (!pending.has(thread.id)) pending.set(thread.id, thread);
        }
      } finally {
        running.delete(thread.id);
      }
    })();
    running.set(thread.id, task);
    return task;
  }

  let firstScan = true;
  let firstInventoryDone = false;
  let firstPoll: Promise<void> | undefined;
  let inFlight: Promise<void> | undefined;
  // A live notification may arrive before the first timer. Wait for the
  // first account inventory before recording a turn under an anonymous id.
  function initialInventory(force: boolean) {
    return (firstPoll ??= pollLimits(force)
      .then(async () => {
        if (!signal.aborted) await sink.prepare?.(signal);
        firstInventoryDone = true;
      })
      .catch((error) => {
        firstPoll = undefined;
        throw error;
      }));
  }
  async function reconcile(force: boolean) {
    const start = Date.now();
    await (firstInventoryDone ? pollLimits(force) : initialInventory(force));
    if (signal.aborted) return;
    for (const t of [...pending.values()]) await schedule(t);
    const { scanned } = db.prepare("SELECT scanned FROM qs_scan_meta WHERE id=1").get() as {
      scanned: number;
    };
    for (const archived of firstScan ? [false, true] : [false]) {
      for (let offset = 0; !signal.aborted; offset += 100) {
        const threads = await bb.sdk.threads.list({
          archived,
          includeHidden: true,
          limit: 100,
          offset,
          signal,
        });
        for (const t of threads) {
          if (signal.aborted) return;
          if (t.updatedAt >= scanned - 60_000 || t.status === "active") await schedule(t);
        }
        if (!firstScan || threads.length < 100) break;
      }
    }
    firstScan = false;
    if (!signal.aborted && !pending.size) {
      db.prepare("UPDATE qs_scan_meta SET scanned=? WHERE id=1").run(start);
      return true;
    }
    return false;
  }
  function run(force: boolean) {
    if (signal.aborted) return Promise.resolve();
    // Desktop collection must not stall behind an unrelated missing BB
    // thread. Only learn a rate when BB reconciliation also completed.
    return (inFlight ??= (async () => {
      let complete = false;
      try {
        complete = !!(await reconcile(force));
      } finally {
        try {
          if (!signal.aborted) await sink.reconciled?.(complete);
        } finally {
          inFlight = undefined;
        }
      }
    })());
  }

  for (const name of [
    "experimental_thread.events",
    "thread.idle",
    "thread.failed",
    "thread.archived",
  ] as const)
    bb.events.on(name, async ({ thread }) => {
      if (signal.aborted) return;
      await initialInventory(false);
      await schedule(thread);
    });
  const tick = () => {
    void run(false).catch(() => {
      if (!signal.aborted) bb.log.debug("Quota Share: reconciliation unavailable");
    });
  };
  const boot = setTimeout(tick, 0);
  const timer = setInterval(tick, 60_000);
  return {
    refresh: () => run(true),
    dispose() {
      clearTimeout(boot);
      clearInterval(timer);
      abort.abort();
      pending.clear();
    },
  };
}
