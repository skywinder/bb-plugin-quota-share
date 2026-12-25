import { Info } from "./Info.js";
import { useState } from "react";
import type { History } from "../history.js";
import type { Session, Stat } from "../types.js";
import { Breakdown } from "./Usage.js";
import { count, dateTime, percent, ratio, shortCount } from "./format.js";

const dayLabel = new Intl.DateTimeFormat("en-US", { day: "numeric", month: "short" });
const categories = ["tokens", "input", "cacheRead", "cacheWrite", "output", "reasoning"] as const;

// Filter the detail table only. Rebuild model totals from matching rows so
// a title search never includes tokens from unrelated threads.
export function filterHistory(sessions: Session[], query: string) {
  const term = query.trim().toLowerCase();
  const rows = sessions.filter(
    (s) => (s.title || s.threadId).toLowerCase().includes(term) || s.model.toLowerCase().includes(term),
  );
  const totals = new Map<string, Stat>();
  let tokens = 0;
  for (const row of rows) {
    tokens += row.tokens;
    const model = totals.get(row.model) ?? {
      model: row.model,
      tokens: 0,
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      reasoning: 0,
    };
    // Portions are additive only when every row has an estimate.
    for (const key of ["weighted", "portion"] as const) {
      if (!totals.has(row.model) || model[key] != null) {
        if (row[key] != null) model[key] = (model[key] ?? 0) + row[key];
        else delete model[key];
      }
    }
    for (const k of categories) model[k] += row[k];
    totals.set(row.model, model);
  }
  return { sessions: rows, models: [...totals.values()], tokens };
}

function Days({ data }: { data: History }) {
  const [selected, select] = useState<number>();
  const { days } = data;
  if (!days.length) return null;
  const peak = days.reduce((a, b) => (a.tokens > b.tokens ? a : b));
  const current = days.find((d) => d.start === selected) ?? peak;
  const labels = days.map((day, i) => {
    const missing = (days[i + 1]?.start ?? Infinity) <= data.since;
    const partial = !missing && day.start < data.since;
    return {
      ...day,
      missing,
      hint:
        dayLabel.format(day.start) +
        " · " +
        (missing ? "—" : shortCount(day.tokens) + (partial ? "*" : "")),
      label:
        dayLabel.format(day.start) +
        " · " +
        (missing
          ? "before tracking"
          : count(day.tokens) + " tokens" + (partial ? " · partial day" : "")),
    };
  });
  return (
    <div className="flow close">
      <div className="line">
        <h2>Daily usage</h2>
        <span className="note">
          {current === peak ? "Peak · " : ""}
          {labels.find((d) => d.start === current.start)?.label}
        </span>
      </div>
      <div className="days" role="group" aria-label="Daily tokens">
        {labels.map(({ start, tokens, label, hint, missing }) => (
          <button
            type="button"
            key={start}
            title={hint}
            aria-label={label}
            aria-pressed={start === current.start}
            onClick={() => select(start)}
            onFocus={() => select(start)}
            onMouseEnter={() => select(start)}
          >
            <span className="day-col" data-missing={missing}>
              <span style={{ height: (peak.tokens ? (tokens * 100) / peak.tokens : 0) + "%" }} />
            </span>
          </button>
        ))}
      </div>
      <div className="line note">
        <span>{dayLabel.format(days[0].start)}</span>
        <span>{dayLabel.format(days.at(-1)!.start)}</span>
      </div>
    </div>
  );
}

export function HistoryPanel({ data, openThread }: { data: History; openThread: (id: string) => void }) {
  const [query, setQuery] = useState("");
  const rows = query.trim() ? filterHistory(data.sessions, query) : data;
  const sum = (k: (typeof categories)[number]) => data.models.reduce((n, m) => n + m[k], 0);
  const input = sum("input"),
    reads = sum("cacheRead"),
    writes = sum("cacheWrite");
  const cache = ratio(reads, input + reads + writes);
  const model = data.models[0];
  const sessions = new Map<string, { row: Session; tokens: number }>();
  for (const row of data.sessions) {
    const id = JSON.stringify([row.threadId, row.session]);
    const item = sessions.get(id) ?? { row, tokens: 0 };
    item.tokens += row.tokens;
    sessions.set(id, item);
  }
  const top = Array.from(sessions.values()).sort((a, b) => b.tokens - a.tokens)[0];
  return (
    <div className="flow history">
      <style>{`
   .aqs .history .days {display:flex; align-items:stretch; height:84px; border-bottom:1px solid var(--line); background:linear-gradient(transparent 49%,var(--line) 49%,var(--line) 50%,transparent 50%)}
   .aqs .history .days button {display:flex; flex:1 1 0; min-width:0; padding:0; justify-content:center; border:0; border-radius:4px; background:transparent}
   .aqs .history .day-col {display:flex; align-items:flex-end; height:100%; width:78%; max-width:48px}
   .aqs .history .day-col[data-missing=true] {background:repeating-linear-gradient(130deg,var(--line) 0 1px,transparent 1px 5px)}
   .aqs .history .day-col span {display:block; background:var(--brand); opacity:.55; border-radius:3px 3px 0 0; width:100%}
   .aqs .history .days button[aria-pressed=true] {background:var(--tint)}
   .aqs .history .days button[aria-pressed=true] span {opacity:1}
   .aqs .history .line > .clip {flex:1}
  `}</style>
      <div className="flow box">
        {data.incomplete && (
          <small className="warn">
            Partial history
            {data.since > data.start ? " · since " + dateTime(data.since) : " · gaps in log"}
          </small>
        )}
        {!data.tokens ? (
          <h2>No activity this period</h2>
        ) : (
          <>
            <div className="line">
              <div>
                <small>BB tokens</small>
                <div className="num">{count(data.tokens)}</div>
              </div>
              <div>
                <small>
                  Cached input{" "}
                  <Info label="Cached input">
                    Cache reads as a share of all input, including cache writes.
                  </Info>
                </small>
                <div className="num">{percent(cache)}</div>
              </div>
            </div>
            <details className="qs-advanced">
              <summary>Advanced · Daily chart</summary>
              <Days data={data} />
            </details>
            <div className="line note">
              <span>Uncached input · {count(input)}</span>
              <span>Cache reads · {count(reads)}</span>
              <span>Cache writes · {count(writes)}</span>
              <span>Output · {count(sum("output"))}</span>
            </div>
            <div className="columns divide">
              {top && (
                <div>
                  <small>Top session</small>
                  <div className="line">
                    <button
                      type="button"
                      className="link clip"
                      title={top.row.title || top.row.threadId}
                      onClick={() => openThread(top.row.threadId)}
                    >
                      {top.row.title || top.row.threadId}
                    </button>
                    <strong>{shortCount(top.tokens)}</strong>
                  </div>
                </div>
              )}
              {model && (
                <div>
                  <small>Top model</small>
                  <div className="line">
                    <span className="clip" title={model.model}>
                      {model.model}
                    </span>
                    <strong>{shortCount(model.tokens)}</strong>
                  </div>
                </div>
              )}
            </div>
          </>
        )}
      </div>
      {!!data.tokens && (
        <div className="flow box">
          <input
            aria-label="Search threads and models"
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Thread or model"
          />
          {query.trim() && (
            <small role="status">
              {rows.sessions.length ? "Matches · " + count(rows.tokens) + " tokens" : "No matches"}
            </small>
          )}
          {!!rows.sessions.length && (
            <Breakdown sessions={rows.sessions} models={rows.models} openThread={openThread} />
          )}
        </div>
      )}
    </div>
  );
}
