import { Info } from "./Info.js";
import { useState } from "react";
import type { Action, Pause, Policy, Session, Stat } from "../types.js";
import { displayModel, weightedUnits } from "../weights.js";
import { TokenMix } from "./TokenMix.js";
import { dateTime, percent, portionPercent, ratio } from "./format.js";

export type Act = (action: Action) => Promise<void>;

export function PauseCard({
  pause,
  act,
  openThread,
  busy,
}: {
  pause: Pause;
  act: Act;
  busy: boolean;
  openThread?: (threadId: string) => void;
}) {
  const states = {
    queued: "Queued · " + pause.count,
    stopping: "Stopping…",
    stopped: "Stopped",
    pending: pause.count ? "Checking queue…" : "Send within 5 min",
    unconfirmed: "Stop unconfirmed",
  };
  const allow = pause.state === "queued" || pause.state === "stopped";
  return (
    <div className="notice flow close">
      <div className="line">
        {openThread ? (
          <button type="button" className="link" onClick={() => openThread(pause.threadId)}>
            {pause.title || pause.threadId}
          </button>
        ) : (
          <strong>Cap reached</strong>
        )}
        <span className="tag">{states[pause.state]}</span>
      </div>
      <span>{pause.reason}</span>
      {allow && (
        <div className="row">
          <button
            type="button"
            className="primary"
            disabled={busy}
            onClick={() => void act({ type: "continue", threadId: pause.threadId })}
          >
            Continue once
          </button>
          <Info label="One-time override">
            {pause.state === "stopped"
              ? "Allow the next turn in this thread for five minutes."
              : "Allow this queued turn only. Later turns still use your quota."}
          </Info>
        </div>
      )}
    </div>
  );
}

// Keep one denominator across tabs, pagination and history searches. A
// percentage of the personal spend is distinct from a point of the plan.
export function usageShares(
  models: Stat[],
  personalUsed?: number | null,
  historyTokens?: number,
  budget = false,
) {
  const byPortion =
    historyTokens == null &&
    (budget || (personalUsed != null && personalUsed > 0)) &&
    models.some((m) => m.portion != null);
  const weights = models.reduce((n, m) => n + (m.weighted ?? 0), 0);
  const byWeight = historyTokens == null && !byPortion && weights > 0;
  const key = byPortion ? "portion" : byWeight ? "weighted" : "tokens";
  const total = byPortion
    ? (personalUsed ?? null)
    : byWeight
      ? weights
      : (historyTokens ?? models.reduce((n, m) => n + m.tokens, 0));
  const basis = budget ? "Budget" : "Plan";
  return {
    byPortion,
    label: byPortion ? basis : byWeight ? "Est. usage" : "My activity",
    hint: byPortion
      ? (budget
          ? "Share of your full local budget."
          : "Estimated share of the full subscription for this period.") +
        " In parentheses, the share of your own usage, including linked agents and other devices when counted. A dash means no estimate yet."
      : byWeight
        ? "Estimated share of your usage on this device, based on model rates. Models without a rate are excluded."
        : "Share of all your recorded tokens for this period. Provider quota percentages are unavailable.",
    share: (row: Stat) => ratio(row[key] ?? null, total),
  };
}

export function Breakdown({
  provider = "",
  policy,
  models,
  sessions,
  openThread,
  personalUsed,
  historyTokens,
  budget = false,
  scale = 1,
}: {
  provider?: string;
  policy?: Policy;
  personalUsed?: number | null;
  historyTokens?: number;
  budget?: boolean;
  scale?: number;
  models: Stat[];
  sessions?: Session[];
  openThread?: (id: string) => void;
}) {
  const [bySession, setBySession] = useState(!!sessions);
  const [all, showAll] = useState(false);
  const priced = <T extends Stat>(row: T): T => {
    if (scale !== 1 && row.portion != null) row = { ...row, portion: row.portion * scale };
    const model = displayModel(provider, row.model);
    if (budget || historyTokens != null || model === row.model) return row;
    const weighted = weightedUnits({ ...row, model }, policy?.weights, policy?.modelWeights);
    return { ...row, weighted: weighted ?? undefined };
  };
  models = models.map(priced);
  sessions = sessions?.map(priced);
  const { byPortion, label, hint, share } = usageShares(models, personalUsed, historyTokens, budget);
  const rank = (row: Stat) => (byPortion ? row.portion : share(row)) ?? -1;
  const rows = [...(bySession && sessions ? sessions : models)].sort(
    (a, b) => rank(b) - rank(a) || b.tokens - a.tokens,
  );
  const n = all ? rows.length : 8;
  const localTitle = (row: Session) =>
    row.origin === "desktop"
      ? "Codex outside BB"
      : row.origin === "bb-history"
        ? "BB · before install"
        : row.title || row.threadId;
  return (
    <div className="flow">
      {sessions && (
        <div className="line">
          <h2>
            This device{" "}
            <Info label="Token breakdown">
              {hint} Expand a row to see its token mix. Output excludes the reasoning shown separately.
            </Info>
          </h2>
          <div className="switch">
            <button type="button" aria-pressed={bySession} onClick={() => setBySession(true)}>
              Sessions · {new Set(sessions.map((s) => s.session || s.threadId)).size}
            </button>
            <button type="button" aria-pressed={!bySession} onClick={() => setBySession(false)}>
              Models · {models.length}
            </button>
          </div>
        </div>
      )}
      {rows.length === 0 ? (
        <span className="note">No activity yet.</span>
      ) : (
        <div className={byPortion ? "qs-breakdown qs-dual" : "qs-breakdown"}>
          <div className="cell note">
            <span>{bySession ? "Session and model" : "Model"}</span>
            <span title={hint}>
              {label}
              {byPortion && <span className="qs-relative"> (My usage)</span>}
            </span>
          </div>
          {rows.slice(0, n).map((row) => {
            const session = bySession && sessions ? (row as Session) : null;
            const model =
              !budget && historyTokens == null && !byPortion && row.weighted != null && row.weighted > 0
                ? displayModel(provider, row.model)
                : row.model;
            const display = model === row.model ? model : model + " (assumed)";
            const title = session ? localTitle(session) : display;
            const value = share(row);
            const portion = byPortion && row.portion != null ? portionPercent(row.portion, !budget) : null;
            const relative = percent(value);
            const description = portion ? label + " " + portion + " · My usage " + relative : null;
            return (
              <details key={JSON.stringify([session?.threadId, session?.session, row.model])}>
                <summary className="cell">
                  <span>
                    <span className="clip" title={title}>
                      {title}
                    </span>
                    {session && (
                      <small className="clip">
                        {display} · {dateTime(session.last)}
                      </small>
                    )}
                  </span>
                  {description ? (
                    <span role="group" aria-label={description} title={description}>
                      <strong>{portion}</strong>
                      <span className="qs-relative"> ({relative})</span>
                    </span>
                  ) : (
                    <strong title={value == null ? "No usage estimate yet" : hint}>{relative}</strong>
                  )}
                </summary>
                <div className="qs-expanded">
                  <TokenMix row={row} />
                  {session && !session.origin && openThread && (
                    <button className="link" type="button" onClick={() => openThread(session.threadId)}>
                      Open thread →
                    </button>
                  )}
                </div>
              </details>
            );
          })}
          {rows.length > 8 && (
            <button type="button" className="link" onClick={() => showAll(!all)}>
              {all ? "Collapse" : "Show more · " + (rows.length - n)}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
