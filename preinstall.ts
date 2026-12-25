import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { tokenCounts } from "./collector.js";
import { matches, type Ledger } from "./ledger.js";
import type { Stat } from "./types.js";

type Row = Awaited<ReturnType<BbPluginApi["sdk"]["threads"]["events"]["list"]>>[number];
const types = [
  "client/turn/requested",
  "client/turn/start",
  "turn/started",
  "turn/completed",
  "provider/modelFallback",
  "thread/tokenUsage/updated",
  "client/turn/rejected",
  "system/thread/interrupted",
] as const;
export type Preview = {
  start: number;
  end: number;
  tokens: number;
  events: number;
  threads: number;
  truncated: boolean;
  models: Stat[];
};

// A historical provider/host match is not evidence of which account paid.
// Keep this projection entirely separate from the ledger and enforcement.
export async function previewBeforeInstall(
  bb: BbPluginApi,
  ledger: Ledger,
  subscription: string,
  now = Date.now(),
  windowId?: string,
): Promise<Preview> {
  const sub = ledger.find(subscription);
  if (!sub) throw Error("Подписка не найдена.");
  const installed = ledger.db.prepare("SELECT installed FROM qs_scan_meta WHERE id=1").pluck().get() as
    | number
    | undefined;
  if (!installed) throw Error("Неизвестна дата установки.");
  // Older clients request a provider-wide preview. With an explicit window
  // never fall back to another subscription, sibling period or expired ID.
  const selected =
    windowId === undefined
      ? undefined
      : ledger.windows(now).find((w) => w.subscription === subscription && w.id === windowId);
  if (windowId !== undefined && !selected) throw Error("Обновите данные и выберите текущий период.");
  const starts = sub.periods
    .filter((p) => p.end !== null && p.end > now && p.start <= now)
    .map((p) => p.start);
  const end = Math.min(now, installed),
    earliest = now - 8 * 86400_000;
  const lower = selected?.start ?? (starts.length ? Math.min(...starts) : earliest);
  const start = Math.min(end, Math.max(earliest, lower));
  const result: Preview = { start, end, tokens: 0, events: 0, threads: 0, truncated: false, models: [] };
  if (lower < earliest && lower < end) result.truncated = true;
  if (start === end) return result;

  const models = new Map<string, Stat>(),
    hosts = new Map<string, string>(),
    seen = new Set<string>();
  const signal = AbortSignal.timeout(10_000);
  let calls = 0;
  function allowed() {
    if (++calls <= 96 && !signal.aborted) return true;
    result.truncated = true;
    return false;
  }
  async function scan(threadId: string) {
    let beforeSeq: number | undefined;
    const rows = new Map<number, Row>();
    for (let page = 0; page < 4 && allowed(); page++) {
      const batch: Row[] = await bb.sdk.threads.events
        .list({ threadId, order: "desc", beforeSeq, types, limit: 100, signal })
        .catch(() => {
          // Keep pages already received if a later page times out.
          result.truncated = true;
          return [];
        });
      if (!batch.length) break;
      const oldest = batch[batch.length - 1];
      if (beforeSeq !== undefined && oldest.seq >= beforeSeq) {
        result.truncated = true;
        break;
      }
      for (const row of batch)
        if (row.createdAt < end && (beforeSeq === undefined || row.seq < beforeSeq))
          rows.set(row.seq, row);
      if (batch.length < 100 || oldest.createdAt < start) break;
      if (page === 3) result.truncated = true;
      beforeSeq = oldest.seq;
    }
    const previous = new Map<string, number>();
    const snapshots = new Set<string>();
    let model = "unknown",
      turn: string | undefined,
      providerSession: string | undefined,
      requested = false,
      counted = false;
    for (const row of [...rows.values()].sort((a, b) => a.seq - b.seq)) {
      const scope = row.scope.kind === "turn" ? row.scope.turnId : undefined;
      const differentTurn = !!(scope && turn && scope !== turn);
      if (row.type === "client/turn/requested" || row.type === "client/turn/start") {
        const value =
          row.type === "client/turn/requested"
            ? row.data.execution.model
            : row.data.request.params.model;
        if (typeof value === "string" && value.trim()) model = value.trim();
        else if (!requested || differentTurn || row.type === "client/turn/requested") model = "unknown";
        turn = scope;
        providerSession = undefined;
        requested = true;
      } else if (row.type === "turn/started") {
        if (!requested || differentTurn) model = "unknown";
        turn = scope;
        providerSession = row.data.providerThreadId;
        requested = false;
      } else if (row.type === "provider/modelFallback") {
        model = row.data.fallbackModel;
        turn = scope ?? turn;
        providerSession = row.data.providerThreadId;
      } else if (row.type === "thread/tokenUsage/updated") {
        const { providerThreadId, tokenUsage } = row.data;
        const total = tokenCounts(tokenUsage.total).tokens,
          key = providerThreadId ?? "";
        const before = previous.get(key);
        const snapshot = JSON.stringify([key, total]);
        if (snapshots.has(snapshot)) {
          // A replay after a later update or a counter reset is ambiguous.
          if (before !== total && row.createdAt >= start) result.truncated = true;
          continue;
        }
        snapshots.add(snapshot);
        previous.set(key, total);
        if (row.createdAt < start) continue;
        const last = tokenUsage.last && tokenCounts(tokenUsage.last);
        if (!last?.tokens || last.tokens > total) {
          result.truncated = true;
          continue;
        }
        // An older cumulative snapshot may include calls before the window,
        // on another model or account. Only project the retained last step.
        if (selected && total !== (before ?? 0) + last.tokens) result.truncated = true;
        const m =
          differentTurn ||
          (providerSession && providerThreadId !== providerSession) ||
          !/^[\p{L}\p{N}][\p{L}\p{N} ._+-]{0,95}$/u.test(model) ||
          /^(sk-|ghp_|bearer )/i.test(model)
            ? "unknown"
            : model;
        if (!matches(m, selected?.group)) {
          if (m === "unknown") result.truncated = true;
          continue;
        }
        const bucket = models.get(m);
        if (!bucket) models.set(m, { model: m, ...last });
        else for (const k of Object.keys(last) as (keyof typeof last)[]) bucket[k] += last[k];
        result.tokens += last.tokens;
        result.events++;
        counted = true;
      } else {
        turn = undefined;
        providerSession = undefined;
        requested = false;
        model = "unknown";
      }
    }
    if (counted) result.threads++;
  }
  for (const archived of [false, true]) {
    for (let offset = 0; offset < 400 && allowed(); offset += 100) {
      const list = await bb.sdk.threads
        .list({ archived, includeHidden: true, limit: 100, offset, signal })
        .catch(() => {
          result.truncated = true;
          return [];
        });
      for (const t of list) {
        if (calls >= 96 || signal.aborted) {
          result.truncated = true;
          break;
        }
        if (seen.has(t.id) || t.providerId !== sub.provider || t.createdAt >= end || t.updatedAt < start)
          continue;
        seen.add(t.id);
        try {
          const env = t.environmentId;
          let host = t.environmentHostId ?? (env ? hosts.get(env) : "local");
          if (!host && env && allowed()) {
            host = (await bb.sdk.environments.get({ environmentId: env, signal })).hostId;
            hosts.set(env, host);
          }
          if (host === sub.host) await scan(t.id);
        } catch {
          result.truncated = true;
        }
      }
      if (list.length < 100) break;
      if (offset === 300) result.truncated = true;
    }
  }
  result.models = [...models.values()].sort((a, b) => b.tokens - a.tokens);
  return result;
}
