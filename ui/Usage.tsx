import { useState } from "react";
import type { Action, Pause, QuotaWindow, Session, Stat } from "../types.js";
import { count, dateTime, percent, ratio } from "./format.js";

export type Act = (action: Action) => Promise<void>;

export function Meter({
  value,
  label,
  blocked = false,
  estimate = false,
}: {
  value: number | null;
  label: string;
  blocked?: boolean;
  estimate?: boolean;
}) {
  if (value === null)
    return (
      <div
        className="track"
        role="img"
        aria-label={label + " · нет данных"}
        style={{ background: "repeating-linear-gradient(120deg,var(--line) 0 3px,transparent 3px 6px)" }}
      />
    );
  const n = Math.min(100, Math.max(value, 0));
  const color = blocked || n === 100 ? "var(--stop)" : n >= 80 ? "var(--alert)" : "var(--brand)";
  return (
    <div className="track" role="img" aria-label={label + " · " + percent(value, estimate)}>
      <span style={{ width: n + "%", background: color }} />
    </div>
  );
}

// With no local calibration, an empty ledger may still carry a positive
// previously synced usage for this member's other devices.
export function personalUsage(w: QuotaWindow) {
  return w.source === "unknown" && !(w.shared && w.personalUsed) ? null : w.personalUsed;
}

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
    queued: "В очереди · сообщений " + pause.count,
    stopping: "Запрошена остановка",
    stopped: "Остановлено",
    pending: pause.count ? "Разрешено · проверка очереди" : "Отправьте следующий ход в течение 5 минут",
    unconfirmed: "Остановка не подтверждена",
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
          <strong>Лимит достигнут</strong>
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
            Продолжить один раз
          </button>
          <small>{pause.state === "stopped" ? "Следующий ход в этом треде" : "Только этот ход"}</small>
        </div>
      )}
    </div>
  );
}

export function Breakdown({
  models,
  sessions,
  openThread,
  portionLabel,
}: {
  portionLabel?: "бюджета" | "лимита";
  models: Stat[];
  sessions?: Session[];
  openThread?: (id: string) => void;
}) {
  const [bySession, setBySession] = useState(!!sessions);
  const [all, showAll] = useState(false);
  const rows = [...(bySession && sessions ? sessions : models)].sort((a, b) => b.tokens - a.tokens);
  const n = all ? rows.length : 8;
  const localTitle = (row: Session) =>
    row.origin === "desktop"
      ? "Codex Desktop"
      : row.origin === "bb-history"
        ? "BB · до установки"
        : row.title || row.threadId;
  return (
    <div className="flow">
      {sessions && (
        <div className="line">
          <h2>На этом компьютере</h2>
          <div className="switch">
            <button type="button" aria-pressed={bySession} onClick={() => setBySession(true)}>
              Сессии · {new Set(sessions.map((s) => s.session || s.threadId)).size}
            </button>
            <button type="button" aria-pressed={!bySession} onClick={() => setBySession(false)}>
              Модели · {models.length}
            </button>
          </div>
        </div>
      )}
      {rows.length === 0 ? (
        <span className="note">В этом периоде ещё нет записей.</span>
      ) : (
        <div className="flow close">
          <div className="cell note">
            <span>{bySession ? "Сессия и модель" : "Модель"}</span>
            <span className="optional">Вход</span>
            <span className="optional">Выход</span>
            <span>Токены</span>
          </div>
          {rows.slice(0, n).map((row, i) => {
            const session = "threadId" in row ? (row as Session) : null;
            return (
              <details
                key={JSON.stringify([session?.threadId, session?.session, row.model, i])}
                style={{ borderTop: "1px solid var(--line)", paddingTop: 6 }}
              >
                <summary className="cell" style={{ cursor: "pointer" }}>
                  <span>
                    <span className="clip" title={session ? localTitle(session) : row.model}>
                      <span aria-hidden="true" className="note">
                        ›　
                      </span>
                      {session ? localTitle(session) : row.model}
                    </span>
                    {session && (
                      <small className="clip">
                        {row.model} · {dateTime(session.last)}
                        {session.session && " · #" + session.session.slice(0, 6)}
                      </small>
                    )}
                  </span>
                  <span className="optional">{count(row.input)}</span>
                  <span className="optional">{count(row.output)}</span>
                  <span>
                    <strong>{count(row.tokens)}</strong>
                    {portionLabel && row.portion != null && (
                      <small style={{ display: "block" }}>
                        {percent(row.portion, portionLabel === "лимита")} {portionLabel}
                      </small>
                    )}
                  </span>
                </summary>
                <div className="flow close" style={{ padding: "8px 0" }}>
                  <div className="row note">
                    <span>Вход {count(row.input)}</span>
                    <span>Выход {count(row.output)}</span>
                    <span>Чтение кеша {count(row.cacheRead)}</span>
                    <span>Запись в кеш {count(row.cacheWrite)}</span>
                    <span>В том числе рассуждения {count(row.reasoning)}</span>
                    {row.weighted != null && (
                      <span>
                        Вес {row.weighted.toLocaleString("ru-RU", { maximumFractionDigits: 5 })} ед.
                      </span>
                    )}
                  </div>
                  {session && !session.origin && openThread && (
                    <button className="link" type="button" onClick={() => openThread(session.threadId)}>
                      Открыть тред →
                    </button>
                  )}
                </div>
              </details>
            );
          })}
          {rows.length > 8 && (
            <button type="button" className="link" onClick={() => showAll(!all)}>
              {all ? "Свернуть" : "Показать ещё " + (rows.length - n)}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
