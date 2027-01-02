import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { createHash } from "node:crypto";
import { childLaunches, childResponse } from "./childModels.js";
import { tokenCounts } from "./collector.js";
import type { Ledger } from "./ledger.js";

type Row = Awaited<ReturnType<BbPluginApi["sdk"]["threads"]["events"]["list"]>>[number];
const types = [
  "client/turn/requested",
  "turn/started",
  "turn/input/accepted",
  "provider/modelFallback",
  "thread/contextWindowUsage/updated",
  "thread/tokenUsage/updated",
  "turn/completed",
  "system/thread/interrupted",
  "client/turn/rejected",
] as const;
type Accepted = { model: string; session: string; turnId: string; accepted: number };
const hashSession = (thread: string, session: string) =>
  createHash("sha256")
    .update(JSON.stringify([thread, session]))
    .digest("hex")
    .slice(0, 16);

// 0.3 could clear the queued model on a previous turn's completion. Repair
// only confirmed last steps or a bounded turn matching all cumulative counters. No replay into Guard, no change to tokens,
// subscription, title or delivery ID. Never rewrite previously shared totals.
export async function recoverQueuedModels(bb: BbPluginApi, ledger: Ledger, signal: AbortSignal) {
  const db = ledger.db;
  if (signal.aborted || ledger.get("connection") || ledger.get("seq")) return;
  const threads = db
    .prepare(
      `SELECT threadId,sub,MAX(at) AS recent FROM aq_events
      WHERE model='unknown' AND sub IS NOT NULL AND session<>'' AND at>=?
      GROUP BY threadId,sub ORDER BY recent DESC LIMIT 16`,
    )
    .all(Date.now() - 8 * 86400000) as { threadId: string; sub: string }[];
  const stop = AbortSignal.any([signal, AbortSignal.timeout(4000)]);
  for (const { threadId, sub } of threads) {
    if (stop.aborted) return;
    const s = ledger.find(sub);
    if (!s?.active || s.policy.pool || s.provider !== "codex") continue;
    const raw = db.prepare("SELECT state FROM qs_scan WHERE thread=?").pluck().get(threadId) as
      | string
      | undefined;
    if (!raw) continue;
    const cursor = JSON.parse(raw);
    const rows = new Map<number, Row>();
    // Only look behind the persisted checkpoint. A new live turn must not
    // influence which model is assigned to a historical event.
    let beforeSeq = cursor.seq + 1;
    try {
      for (let i = 0; i < 8 && !stop.aborted; i++) {
        const page = await bb.sdk.threads.events.list({
          threadId,
          types,
          order: "desc",
          beforeSeq,
          limit: 100,
          signal: stop,
        });
        if (!page.length) break;
        const oldest = page[page.length - 1];
        if (oldest.seq >= beforeSeq) break;
        for (const row of page) if (row.seq < beforeSeq) rows.set(row.seq, row);
        if (page.length < 100 || oldest.createdAt < Date.now() - 8 * 86400000) break;
        beforeSeq = oldest.seq;
      }
    } catch {
      continue;
    }
    if (stop.aborted || ledger.get("connection") || ledger.get("seq")) return;
    if (ledger.find(sub)?.policy.pool) continue;
    const ordered = [...rows.values()].sort((a, b) => a.seq - b.seq);
    const launches = await childLaunches(bb, threadId, ordered, stop);
    // The user may have linked a Hub while we were reading the launch.
    if (stop.aborted || ledger.get("connection") || ledger.get("seq")) return;
    if (ledger.find(sub)?.policy.pool) continue;
    const requests = new Map<string, { model: string; seq: number }>();
    const started = new Map<string, { seq: number; session: string }>();
    const accepted = new Map<string, Accepted>();
    const unsafe = new Set<string>();
    const ended = new Map<string, number>();
    for (const row of ordered) {
      const turn = row.scope.kind === "turn" ? row.scope.turnId : null;
      if (row.type === "client/turn/requested") {
        const id = row.data.requestId;
        if (id)
          requests.set(id, {
            model: requests.has(id) ? "" : (row.data.execution.model?.trim() ?? ""),
            seq: row.seq,
          });
      } else if (row.type === "provider/modelFallback") {
        if (!turn) {
          unsafe.add("*");
          break;
        }
        unsafe.add(turn);
      } else if (turn && row.type === "turn/started") {
        if (started.has(turn)) unsafe.add(turn);
        const session = row.data.providerThreadId;
        started.set(turn, { seq: row.seq, session });
        const launch = launches.get(row.seq);
        if (launch && (!launch.parentTurn || ended.has(launch.parentTurn) ||
            started.get(launch.parentTurn)?.session !== session || unsafe.has(launch.parentTurn))) {
          unsafe.add(turn);
          continue;
        }
        if (launch?.model)
          accepted.set(turn, { model: launch.model, session, turnId: turn, accepted: row.seq });
      } else if (turn && row.type === "thread/contextWindowUsage/updated") {
        const launch = launches.get(started.get(turn)?.seq ?? -1);
        const model = launch && childResponse(row, launch);
        if (model && launch) {
          const previous = accepted.get(turn);
          if (previous && previous.model !== model) unsafe.add(turn);
          else if (!previous) accepted.set(turn, { model, session: launch.session, turnId: turn, accepted: row.seq });
        }
      } else if (turn && row.type === "turn/input/accepted") {
        const request = requests.get(row.data.clientRequestId);
        const model = request?.model;
        const begin = started.get(turn);
        if (
          !request ||
          !model ||
          model === "unknown" ||
          !begin ||
          request.seq >= begin.seq ||
          !begin.session ||
          begin.session !== row.data.providerThreadId ||
          accepted.has(turn)
        ) {
          unsafe.add(turn);
          continue;
        }
        accepted.set(turn, { model, session: begin.session, turnId: turn, accepted: row.seq });
      } else if (
        turn &&
        (row.type === "turn/completed" ||
          row.type === "system/thread/interrupted" ||
          row.type === "client/turn/rejected")
      )
        ended.set(turn, row.seq);
    }
    if (unsafe.has("*")) continue;
    db.transaction(() => {
      const change =
        db.prepare(`UPDATE aq_events SET model=? WHERE id=? AND threadId=? AND sub=? AND model='unknown'
        AND at=? AND session=? AND tokens=? AND input=? AND output=? AND cacheRead=? AND cacheWrite=? AND reasoning=?
        AND NOT EXISTS(SELECT 1 FROM aq_fixed_children WHERE aq_fixed_children.id=aq_events.id)
        AND NOT EXISTS(SELECT 1 FROM aq_gaps WHERE aq_gaps.id=aq_events.id)`);
      for (const row of ordered) {
        if (row.type !== "thread/tokenUsage/updated" || row.scope.kind !== "turn") continue;
        const turnId = row.scope.turnId;
        const match = accepted.get(turnId);
        if (
          !match ||
          unsafe.has(turnId) ||
          row.seq <= match.accepted ||
          row.seq >= (ended.get(turnId) ?? Infinity) ||
          row.data.providerThreadId !== match.session
        )
          continue;
        const id = threadId + ":" + row.seq;
        if (!row.data.tokenUsage?.last) continue;
        const c = tokenCounts(row.data.tokenUsage.last);
        if (!c.tokens) continue;
        const child = launches.has(started.get(turnId)!.seq);
        const changed = change.run(
          match.model,
          id,
          threadId,
          sub,
          row.createdAt,
          (child ? "child-" : "") + hashSession(threadId, match.session),
          c.tokens,
          c.input,
          c.output,
          c.cacheRead,
          c.cacheWrite,
          c.reasoning,
        ).changes;
        if (!changed) continue;
        ledger.historyRevision++;
        // Children share the parent session hash. Never infer missing child
        // rows from a range or rewrite the parent cursor.
        if (child) continue;
        // BB compacts completed turns down to one retained token snapshot.
        // Only the accepted non-overlapping range can be filled in. Require
        // an exact cumulative match including cache and reasoning, and no gap.
        const finish = ended.get(turnId);
        if (
          finish &&
          row.data.tokenUsage.total &&
          ordered.some(
            (e) =>
              e.seq === finish &&
              e.type === "turn/completed" &&
              e.data.providerThreadId === match.session,
          ) &&
          ![...started].some(
            ([key, start]) =>
              key !== turnId && start.seq < finish && (ended.get(key) ?? Infinity) > match.accepted,
          ) &&
          !ordered.some(
            (e) =>
              e.seq > match.accepted &&
              e.seq < finish &&
              e.type === "thread/tokenUsage/updated" &&
              (e.scope.kind !== "turn" ||
                e.scope.turnId !== turnId ||
                e.data.providerThreadId !== match.session),
          )
        ) {
          const keys = ["tokens", "input", "output", "cacheRead", "cacheWrite", "reasoning"] as const;
          const total = tokenCounts(row.data.tokenUsage.total);
          const values = db
            .prepare(
              `SELECT e.id,e.model,e.at,e.tokens,e.input,e.output,e.cacheRead,e.cacheWrite,e.reasoning,g.id gap
              FROM aq_events e LEFT JOIN aq_gaps g ON e.id=g.id WHERE e.threadId=? AND e.sub=? AND e.session=?`,
            )
            .all(threadId, sub, hashSession(threadId, match.session)) as (typeof total & {
            id: string;
            model: string;
            at: number;
            gap: string | null;
          })[];
          const seq = (id: string) =>
            id.startsWith(threadId + ":") ? Number(id.slice(threadId.length + 1)) : NaN;
          const begin = ordered.find((e) => e.seq === match.accepted)!;
          if (
            values.every(
              (e) =>
                !e.gap &&
                Number.isSafeInteger(seq(e.id)) &&
                seq(e.id) <= row.seq &&
                (seq(e.id) <= match.accepted ||
                  (e.at >= begin.createdAt &&
                    e.at <= row.createdAt &&
                    (e.model === "unknown" || e.model === match.model))),
            ) &&
            keys.every((k) => values.reduce((sum, e) => sum + e[k], 0) === total[k])
          ) {
            const fill = db.prepare("UPDATE aq_events SET model=? WHERE id=? AND model='unknown'");
            for (const e of values) {
              if (e.model !== "unknown" || seq(e.id) <= match.accepted || rows.has(seq(e.id))) continue;
              fill.run(match.model, e.id);
            }
          }
        }
        if (
          cursor.turnId === turnId &&
          !ended.has(turnId) &&
          cursor.providerThreadId === match.session &&
          cursor.model === "unknown" &&
          !cursor.ambiguous &&
          !cursor.requested &&
          cursor.account === s.account &&
          cursor.host === s.host
        ) {
          cursor.model = match.model;
          db.prepare("UPDATE qs_scan SET state=? WHERE thread=? AND state=?").run(
            JSON.stringify(cursor),
            threadId,
            raw,
          );
        }
      }
    })();
  }
}
