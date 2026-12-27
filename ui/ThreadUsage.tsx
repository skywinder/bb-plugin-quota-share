import { Info } from "./Info.js";
import { useState } from "react";
import type { Turn } from "../turns.js";
import type { Pause, Stat } from "../types.js";
import { count, dateTime, percent, portionPercent, ratio } from "./format.js";
import { PauseCard, type Act } from "./Usage.js";

export type ThreadView = {
  turns?: Turn[];
  turnCount?: number;
  unlinkedTokens?: number;
  periods: { label: string; portion: number; budget: boolean }[];
  tokens: number;
  models: Stat[];
  paused: Pause | null;
};

export function TurnBreakdown({ turns = [], turnCount = 0, unlinkedTokens = 0, tokens }: ThreadView) {
  const [open, setOpen] = useState(false);
  if (!turnCount && !unlinkedTokens) return null;
  return (
    <div className="flow close divide">
      {turnCount > 0 && (
        <button className="link" type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? "Hide turns" : "Turns"} · {count(turnCount)}
        </button>
      )}
      {open && (
        <div className="flow close" style={{ maxHeight: 240, overflowY: "auto" }}>
          {turns.length < turnCount && <small>Latest {count(turns.length)} turns</small>}
          {turns.map((turn, i) => (
            <div className="divide" key={turnCount - i}>
              <div className="line">
                <small>
                  #{count(turnCount - i)} · {dateTime(turn.at)}
                </small>
                <strong>
                  {percent(ratio(turn.tokens, tokens))} <small>of thread · {count(turn.tokens)} tokens</small>
                </strong>
              </div>
              {turn.models.map((m) => (
                <div key={m.model} className="line note">
                  <span>{m.model}</span>
                  {turn.models.length > 1 && (
                    <span>
                      {percent(ratio(m.tokens, turn.tokens))} <small>of turn · {count(m.tokens)}</small>
                    </span>
                  )}
                </div>
              ))}
            </div>
          ))}
        </div>
      )}
      {unlinkedTokens > 0 && <small>Unlinked · {count(unlinkedTokens)} tokens</small>}
    </div>
  );
}

function Contributions({ periods }: Pick<ThreadView, "periods">) {
  // Group the presentation only. A single turn can be in both a short and
  // a weekly window, so their percentages are never additive.
  const groups = new Map<string, ThreadView["periods"]>();
  for (const p of periods) {
    const [provider, ...parts] = p.label.split(" · ");
    const rows = groups.get(provider) ?? [];
    rows.push({ ...p, label: parts.join(" · ") });
    groups.set(provider, rows);
  }
  return (
    <section className="divide flow close">
      <h2>
        Thread share{" "}
        <Info label="Thread share">
          One turn can count toward both a short and a weekly limit. Each percentage uses its own period.
        </Info>
      </h2>
      {[...groups].map(([provider, rows]) => (
        <div key={provider} className="flow close">
          <strong>{provider}</strong>
          {rows.map((row, i) => (
            <div key={i} className="line">
              <small>{row.label}</small>
              <strong>
                {portionPercent(row.portion, !row.budget)} {row.budget ? "budget" : "limit"}
              </strong>
            </div>
          ))}
        </div>
      ))}
    </section>
  );
}

function ModelRow({ model, tokens }: { model: Stat; tokens: number }) {
  const share = ratio(model.tokens, tokens);
  const fields: [string, number][] = [
    ["Uncached input", model.input],
    ["Cache reads", model.cacheRead],
    ["Cache writes", model.cacheWrite],
    ["Output", model.output],
    ["Includes reasoning", model.reasoning],
  ];
  return (
    <details>
      <summary>
        <span className="thread-row">
          <span className="clip" title={model.model}>
            {model.model}
          </span>
          <strong>
            {percent(share)} <small>· {count(model.tokens)}</small>
          </strong>
        </span>
        {share !== null && (
          <span
            className="track"
            role="img"
            aria-label={percent(share) + " of thread tokens"}
            title={percent(share)}
          >
            <span style={{ width: Math.min(100, share) + "%", background: "var(--qs-accent)" }} />
          </span>
        )}
      </summary>
      <div className="flow close note">
        {fields.map(([title, value]) => (
          <div className="line" key={title}>
            <span>{title}</span>
            <span>
              {percent(ratio(value, model.tokens))} <small>· {count(value)}</small>
            </span>
          </div>
        ))}
      </div>
    </details>
  );
}

export function ThreadUsage({
  data,
  busy,
  act,
  open,
}: {
  data: ThreadView;
  busy: boolean;
  act: Act;
  open: () => void;
}) {
  return (
    <section className="thread-usage flow" aria-label="BB thread usage">
      <style>{`
        .aqs .thread-usage {font-size:12px; gap:10px}
        .aqs .thread-usage .line {gap:4px}
        .aqs .thread-usage summary {display:grid; gap:5px; cursor:pointer; padding:4px 0}
        .aqs .thread-usage summary::-webkit-details-marker {display:none}
        .aqs .thread-usage summary:focus-visible {outline:2px solid var(--qs-accent); outline-offset:2px}
        .aqs .thread-usage .thread-row {display:grid; grid-template-columns:auto minmax(0,1fr) auto; align-items:center; gap:6px}
        .aqs .thread-usage .thread-row::before {content:""; width:5px; height:5px; border:solid var(--soft); border-width:1px 1px 0 0; transform:rotate(45deg)}
        .aqs .thread-usage details[open] .thread-row::before {transform:rotate(135deg)}
        .aqs .thread-usage .track {display:flex; height:5px; background:var(--tint); border-radius:4px; overflow:hidden}
        .aqs .thread-usage details > .note {padding:4px 0 5px 11px; gap:2px}
      `}</style>
      <div className="line">
        <h2>This thread</h2>
        <button className="link" type="button" onClick={open}>
          All quotas ↗
        </button>
      </div>
      {data.paused && <PauseCard pause={data.paused} busy={busy} act={act} />}
      {data.periods.length > 0 && <Contributions periods={data.periods} />}
      {data.tokens > 0 ? (
        <div className="flow close">
          <small>Share of thread tokens · {count(data.tokens)} tokens</small>
          {data.models.map((model) => (
            <ModelRow key={model.model} model={model} tokens={data.tokens} />
          ))}
        </div>
      ) : (
        <small>No usage yet.</small>
      )}
      <TurnBreakdown {...data} />
    </section>
  );
}
