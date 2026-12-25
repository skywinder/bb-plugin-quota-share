import type { Ledger } from "./ledger.js";
import type { Session, Stat } from "./types.js";

export type History = {
  start: number;
  end: number;
  since: number;
  tokens: number;
  sessions: Session[];
  models: Stat[];
  days: { start: number; tokens: number }[];
  incomplete: boolean;
};

type Row = Omit<Session, "last"> & { at: number };

const empty = (model: string): Stat => ({
  model,
  tokens: 0,
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  reasoning: 0,
});
function add(target: Stat, row: Stat) {
  target.tokens += row.tokens;
  target.input += row.input;
  target.output += row.output;
  target.cacheRead += row.cacheRead;
  target.cacheWrite += row.cacheWrite;
  target.reasoning += row.reasoning;
}

// Read local deltas once. An event may be visible in several overlapping
// provider windows, so summing the window figures would count it multiple times.
export function history(
  ledger: Ledger,
  subscription: string,
  period: "7d" | "30d",
  now = Date.now(),
): History {
  const { db } = ledger;
  const count = period === "7d" ? 7 : 30;
  const today = new Date(now);
  // Calendar midnights account for 23- and 25-hour local days.
  const days = Array.from({ length: count }, (_, i) => ({
    start: +new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1 - count + i),
    tokens: 0,
  }));
  const start = days[0].start;
  const hasMeta = db
    .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='qs_scan_meta'")
    .get();
  const installed = hasMeta
    ? (db.prepare("SELECT installed FROM qs_scan_meta WHERE id=1").pluck().get() as number | undefined)
    : undefined;
  // Old standalone databases may lack the scan cursor. Expose only verifiable
  // coverage, and never use this fallback to populate the live quota ledger.
  const since =
    installed ??
    (db.prepare("SELECT MIN(at) FROM aq_events WHERE sub=? AND at<=?").pluck().get(subscription, now) as
      | number
      | null) ??
    now;
  const from = Math.max(start, since);
  const incomplete =
    installed === undefined ||
    since > start ||
    !!db
      .prepare("SELECT 1 FROM aq_gaps WHERE sub=? AND at BETWEEN ? AND ? LIMIT 1")
      .get(subscription, from, now);

  const bySession = new Map<string, Session>();
  const byModel = new Map<string, Stat>();
  const titles = new Map<string, string>();
  let tokens = 0,
    day = 0;
  const rows = db
    .prepare(
      `
    SELECT at,threadId,session,title,model,tokens,input,output,cacheRead,cacheWrite,reasoning
    FROM aq_events WHERE sub=? AND at BETWEEN ? AND ? ORDER BY at,rowid
  `,
    )
    .iterate(subscription, from, now) as Iterable<Row>;
  for (const row of rows) {
    while (day + 1 < count && row.at >= days[day + 1].start) day++;
    days[day].tokens += row.tokens;
    tokens += row.tokens;
    const { threadId, session, model } = row;
    titles.set(threadId, row.title);
    const key = JSON.stringify([threadId, session, model]);
    const item = bySession.get(key) ?? { ...empty(model), threadId, session, title: "", last: row.at };
    item.last = row.at;
    add(item, row);
    bySession.set(key, item);
    const stat = byModel.get(model) ?? empty(model);
    add(stat, row);
    byModel.set(model, stat);
  }
  const sessions = [...bySession.values()].sort((a, b) => b.tokens - a.tokens || b.last - a.last);
  for (const item of sessions) item.title = titles.get(item.threadId) ?? "";
  const models = [...byModel.values()].sort((a, b) => b.tokens - a.tokens);
  return { start, end: now, since, incomplete, tokens, days, sessions, models };
}
