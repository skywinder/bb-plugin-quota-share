import { waitingForUsage } from "../types.js";
import { useState, useEffect } from "react";
import { filterHistory, HistoryPanel } from "./History.js";
import type { History } from "../history.js";
type Period = "7d" | "30d";
type ReadHistory = (subscription: string, period: Period) => Promise<History>;
import type { Dashboard, QuotaWindow, EarlierUsage } from "../types.js";
import { count, dateTime, percent, ratio, shortCount } from "./format.js";
import { UsageGrid, priority, periodName, providerName, IconButton } from "./Compact.js";
import { Distribution, clippedEstimate } from "./Distribution.js";
import { Styles } from "./Styles.js";
import { Calibration, Connection, PolicyForm } from "./Settings.js";
import { Breakdown, Meter, PauseCard, personalUsage, type Act } from "./Usage.js";

type Props = {
  loadHistory?: ReadHistory;
  preview?: (subscription: string, windowId: string) => Promise<EarlierUsage>;
  startSettings?: boolean;
  detailId?: string;
  data: Dashboard;
  act: Act;
  openThread: (id: string) => void;
};

// Personal usage updates on each event, but the denominator only on a provider poll.
function providerShare(w: QuotaWindow, now: number, member?: string) {
  const { asOf, total, end, personalUsed } = w;
  if (
    (w.source !== "calibrated" && w.source !== "automatic") ||
    w.stale ||
    (w.mac && w.mac.status !== "ready") ||
    w.incomplete ||
    w.approximateStart ||
    asOf === null ||
    asOf < w.start ||
    asOf > now ||
    now - asOf > 180_000 ||
    end === null ||
    end <= now ||
    total === null ||
    total <= 0 ||
    total > 100 ||
    personalUsed === null ||
    personalUsed < 0 ||
    personalUsed > total ||
    (w.used !== null && w.used > personalUsed) ||
    w.sessions.some((s) => s.last > asOf) ||
    w.members.some(
      (m) =>
        (m.member !== member || w.deviceShare !== 100) &&
        m.tokens > 0 &&
        m.lastSeen !== null &&
        m.lastSeen > asOf,
    )
  )
    return null;
  return ratio(personalUsed, total);
}

function Earlier({ w, read }: { w: QuotaWindow; read: NonNullable<Props["preview"]> }) {
  const [result, setResult] = useState<EarlierUsage>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  return (
    <div className="flow box close">
      <div className="line">
        <strong>
          До установки плагина · {w.provider} · {w.label}
        </strong>
        <button
          type="button"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            setFailed(false);
            try {
              setResult(await read(w.subscription, w.id));
            } catch {
              setFailed(true);
            } finally {
              setBusy(false);
            }
          }}
        >
          {busy ? "Чтение…" : "Проверить историю BB"}
        </button>
      </div>
      <small>
        Сохранённые шаги BB за выбранный период, до 8 дней назад. Аккаунт до установки не подтверждён.
        {w.mac
          ? "Для сверки. Подтверждённые шаги уже входят в расход Mac, повторно прибавлять их не нужно."
          : "Отдельно от квоты и автостопа."}
      </small>
      {failed ? (
        <small className="warn">Не удалось прочитать события BB</small>
      ) : (
        result && (
          <>
            <div className="line">
              <strong>{count(result.tokens)} ток.</strong>
              <small>
                {result.start < result.end
                  ? dateTime(result.start) + " — " + dateTime(result.end)
                  : "Нет пересечения с доступной историей до установки"}
              </small>
            </div>
            <small>
              Тредов · {result.threads} · шагов · {result.events}
              {result.truncated ? " · история может быть неполной" : ""}
            </small>
            {result.models.map((m) => (
              <div className="line" key={m.model}>
                <span>{m.model}</span>
                <span>{count(m.tokens)}</span>
              </div>
            ))}
          </>
        )
      )}
    </div>
  );
}

function HistoryView({
  subscription,
  period,
  load,
  openThread,
  now,
}: {
  subscription: string;
  period: Period;
  load: ReadHistory;
  openThread: Props["openThread"];
  now: number;
}) {
  const [data, setData] = useState<History>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let current = true;
    load(subscription, period).then(
      (value) => {
        if (current) {
          setData(value);
          setFailed(false);
        }
      },
      () => {
        if (current) setFailed(true);
      },
    );
    return () => {
      current = false;
    };
  }, [subscription, period, load, now]);
  if (failed)
    return (
      <div role="alert" className="notice">
        История недоступна. Нажмите «Обновить».
      </div>
    );
  return data ? (
    <HistoryPanel data={data} openThread={openThread} />
  ) : (
    <small role="status">Загрузка истории…</small>
  );
}

function MacUsage({ w, willPause }: { w: QuotaWindow; willPause: boolean }) {
  const mac = w.mac;
  if (!mac) return null;
  const approximate = w.source !== "budget";
  const snapshot = mac.checkedAt !== null && (mac.status === "ready" || mac.status === "partial");
  const row = (label: string, tokens: number | null, value: number | null) => (
    <tr>
      <th scope="row">{label}</th>
      <td>{tokens === null ? "—" : count(tokens)}</td>
      <td>{percent(value, approximate)}</td>
    </tr>
  );
  return (
    <div className="flow close divide">
      <div className="line">
        <h2>Расход на этом Mac</h2>
        {mac.checkedAt !== null && <small>Журнал Codex · {dateTime(mac.checkedAt)}</small>}
      </div>
      {mac.status !== "ready" && (
        <small role="status" className="warn">
          {mac.status === "pending"
            ? "Проверяем локальный журнал Codex. Пока виден только BB."
            : mac.status === "unavailable"
              ? "Данные Codex для этой подписки недоступны. Учтён только BB."
              : "Журнал Codex неполный. Показан известный минимум расхода."}
        </small>
      )}
      <table className="sources" aria-label="Расход по приложениям">
        <thead className="note">
          <tr>
            <th scope="col">Источник</th>
            <th scope="col">Токены</th>
            <th scope="col">{approximate ? "% подписки" : "% бюджета"}</th>
          </tr>
        </thead>
        <tbody>
          {row("BB", mac.bbTokens, mac.bbUsed)}
          {row("Codex Desktop", snapshot ? mac.desktopTokens : null, snapshot ? mac.desktopUsed : null)}
        </tbody>
        <tfoot>
          {row(
            "Всего на Mac",
            snapshot ? w.tokens : null,
            snapshot && w.source !== "unknown" ? w.used : null,
          )}
        </tfoot>
      </table>
      <small>
        {willPause || w.blocked
          ? "Автостоп действует только в BB. Codex Desktop может продолжить работу."
          : "Пока действует только учёт, без автостопа."}
      </small>
      {w.policy.pool && w.policy.shareDesktop && (
        <small>
          Для Hub включена передача суммы BB и Desktop с начала периода по моделям. Разбивка по
          приложениям видна только на этом Mac.
        </small>
      )}
      {snapshot && (
        <details>
          <summary style={{ cursor: "pointer" }}>
            Сверка журналов{mac.skipped > 0 ? " · исключено шагов " + count(mac.skipped) : ""}
          </summary>
          <div className="flow close note" style={{ marginTop: 6 }}>
            <span>Совпало с BB · {count(mac.matchedTokens)} ток. Учтены один раз в BB.</span>
            {mac.duplicates > 0 && <span>Повторных записей пропущено · {count(mac.duplicates)}</span>}
            {mac.beforeInstall > 0 && (
              <span>В итоге уже есть {count(mac.beforeInstall)} ток. до установки плагина.</span>
            )}
            {mac.reviewTokens > 0 && (
              <span>В Codex Desktop включены автопроверки · {count(mac.reviewTokens)} ток.</span>
            )}
            {mac.reviewTokens > 0 &&
              w.source === "automatic" &&
              !w.policy.modelWeights?.["codex-auto-review"] && (
                <span>
                  Автопроверки входят в число токенов. В расчёт процента они войдут, если задать вес
                  codex-auto-review.
                </span>
              )}
            {!!mac.counterGaps && (
              <span>
                Скачков счётчика · {count(mac.counterGaps)}. Учтён только последний подтверждённый шаг
                каждого скачка.
              </span>
            )}
            {mac.skipped > 0 && (
              <span>
                Исключены шаги без подтверждения
                {mac.skippedTokens ? " · " + count(mac.skippedTokens) + " ток." : "."} Фактический расход
                может быть выше.
              </span>
            )}
          </div>
        </details>
      )}
    </div>
  );
}

function WindowBreakdown({ w, openThread }: { w: QuotaWindow; openThread: Props["openThread"] }) {
  const [selected, select] = useState("Все");
  const showSources = w.mac && w.mac.checkedAt !== null;
  const source = showSources ? selected : "Все";
  const sessions =
    source === "Все"
      ? w.sessions
      : w.sessions.filter((row) =>
          source === "BB" ? row.origin !== "desktop" : row.origin === "desktop",
        );
  const models = source === "Все" ? w.models : filterHistory(sessions, "").models;
  return (
    <div className="box flow">
      {showSources && (
        <div className="line">
          <strong>Источник</strong>
          <div className="switch" role="group" aria-label="Источник расхода">
            {["Все", "BB", "Codex Desktop"].map((name) => (
              <button
                type="button"
                key={name}
                aria-pressed={source === name}
                onClick={() => select(name)}
              >
                {name}
              </button>
            ))}
          </div>
        </div>
      )}
      <Breakdown
        portionLabel={w.source === "budget" ? "бюджета" : "лимита"}
        sessions={sessions}
        models={models}
        openThread={openThread}
      />
    </div>
  );
}

function Overview({ w, now, member }: { w: QuotaWindow; now: number; member?: string }) {
  const approximate = w.source !== "budget";
  const personal = personalUsage(w);
  const deviceUsed = w.source === "unknown" ? null : w.used;
  const groupTokens = w.members.reduce((total, m) => total + m.tokens, 0);
  const left = personal === null ? null : Math.max(0, w.cap - personal);
  const deviceLeft = deviceUsed === null ? null : Math.max(0, w.allowance - deviceUsed);
  const denominator = w.source === "budget" ? "бюджета" : "подписки";
  const scope = w.mac ? (w.mac.checkedAt === null ? "Только BB" : "Этот Mac") : "Мой BB";
  const clipped = clippedEstimate(w);
  const share = clipped ? null : providerShare(w, now, member);
  const budget = w.budget ?? w.policy.budget;
  const auto = w.estimate;
  const willPause =
    w.policy.enabled &&
    w.policy.action !== "notify" &&
    (w.source !== "unknown" || w.blocked) &&
    (!auto || w.policy.autoPause === "always" || (w.policy.autoPause !== "never" && auto.reliable));
  const pace = !w.stale && w.end && w.end > now ? w.forecast : undefined;
  const risk = pace?.exhaustion != null;
  const localPace = !w.stale && w.end && w.end > now ? w.personalForecast : undefined;
  const weightedBudget = w.policy.unit === "weighted";
  const reject = w.policy.action === "reject";
  const cacheRead = w.models.reduce((n, m) => n + m.cacheRead, 0);
  const units = (v: number) =>
    Number(v.toFixed(4)).toLocaleString("ru-RU", { maximumFractionDigits: 4 });
  // Provider balance and local limits are comparable only in the same unit
  // and with time-aligned readings. Never cap a raw-token target this way.
  const sharedLeft =
    (share !== null || (w.mac && clipped && !w.stale)) && w.total !== null
      ? Math.max(0, 100 - w.total)
      : null;
  const tighter =
    sharedLeft !== null &&
    left !== null &&
    deviceLeft !== null &&
    sharedLeft < Math.min(left, deviceLeft);
  return (
    <div className="box flow">
      <div className="line">
        <div className="row">
          {w.shared && <span className="tag">Hub · {w.policy.pool}</span>}
          <span className={"tag " + (w.blocked ? "danger" : "")}>
            {w.blocked
              ? reject
                ? "Отправка закрыта"
                : "Пауза"
              : willPause
                ? reject
                  ? "Отклонять"
                  : "Автостоп"
                : "Только наблюдение"}
          </span>
          {w.calibrating && <span className="tag warn">Идёт замер</span>}
        </div>
        <small>
          {w.approximateStart && "Начало периода ≈ "}
          {dateTime(w.start)} — {w.end ? dateTime(w.end) : "сброс неизвестен"}
        </small>
      </div>
      <div className="line note">
        <span title={w.account || undefined}>
          {w.account ? "Аккаунт · " + w.account.slice(0, 8) : "Без привязки к аккаунту"} · {w.host}
        </span>
        <span className={w.stale ? "warn" : ""}>
          {!w.asOf ? "Нет показаний" : (w.stale ? "Устарело" : "Проверка") + " · " + dateTime(w.asOf)} ·
          раз в минуту
        </span>
      </div>
      {w.warning && !w.blocked && (
        <div className="warn" role="status">
          Достигнут порог предупреждения · {w.policy.warnAt ?? 80}% личной квоты или доли устройства
        </div>
      )}
      {w.incomplete && (
        <small className="warn">
          Часть расхода не удалось распределить. Остаток может быть завышен.
        </small>
      )}
      <div className="columns">
        <div className="flow close">
          <small>Всего по подписке</small>
          <div className="num">{percent(w.total)}</div>
          <Meter value={w.total} label="Расход подписки" />
          <small>
            {w.total === null
              ? "Провайдер не передал расход"
              : "Свободно " + percent(Math.max(0, 100 - w.total))}
          </small>
        </div>
        <div className="flow close">
          <small>
            {w.shared && w.deviceShare !== 100
              ? "Мои устройства · доля " + denominator
              : w.mac || auto
                ? scope + " · доля " + denominator
                : "Мой расход от " + denominator}
          </small>
          <div>
            <span className="num">{percent(personal, approximate)}</span> из {percent(w.cap)}
          </div>
          <Meter value={ratio(personal, w.cap)} estimate={approximate} label="Моя квота" />
          <small>
            {left === null
              ? "Недостаточно данных"
              : "Осталось " + percent(left, approximate) + " " + denominator}
          </small>
        </div>
        {(!w.mac || w.deviceShare !== 100) && (
          <div className="flow close">
            <small>{w.mac ? "Лимит компьютера" : "Этот BB · " + count(w.tokens) + " ток."}</small>
            <div>
              <span className="num">{percent(deviceUsed, approximate)}</span> из {percent(w.allowance)}
            </div>
            <Meter
              value={ratio(deviceUsed, w.allowance)}
              estimate={approximate}
              label="Лимит компьютера"
            />
            <small>
              {deviceLeft === null
                ? percent(w.deviceShare) + " личной квоты"
                : "Осталось " + percent(deviceLeft, approximate) + " " + denominator}
            </small>
          </div>
        )}
      </div>
      {w.mac && <MacUsage w={w} willPause={willPause} />}
      {w.mac && clipped && (
        <small className="warn">
          Оценка Mac превысила показание провайдера. Доли приложений уменьшены пропорционально.
        </small>
      )}
      {tighter && (
        <div className="warn" role="status">
          Общий остаток меньше личной квоты. До сброса доступно не более {percent(sharedLeft)} лимита на
          всех.
        </div>
      )}
      <div className="line divide note">
        {w.source === "budget" ? (
          <span>
            100% бюджета = {budget == null ? "—" : count(budget)}{" "}
            {weightedBudget ? "взв. ед." : "токенов"}. Доля в расходе провайдера неизвестна.
          </span>
        ) : w.source === "calibrated" || auto ? (
          <>
            <span>
              {share === null
                ? "Доля в общем расходе неизвестна"
                : "Моя доля в уже потраченном · " + percent(share, true)}
            </span>
            <span>
              {auto
                ? auto.method === "plan"
                  ? "≈ Модель и тариф"
                  : "≈ По наблюдениям"
                : "≈ Оценка по калибровке"}
            </span>
          </>
        ) : (
          <span>
            {w.mac
              ? "Личный процент пока неизвестен. Можно задать бюджет в разделе «Квоты и Hub»."
              : "Для расчёта личного процента задайте бюджет или выполните калибровку в разделе «Квоты и Hub»."}
          </span>
        )}
      </div>
      {auto && (
        <div className="flow close">
          <div className="line">
            <span className={"tag " + (auto.reliable ? "good" : "warn")}>
              {auto.reliable ? "Согласованные замеры" : "Низкая точность"}
            </span>
            <span className="note">
              Замеров · {auto.samples} · рост на {Number(auto.points.toFixed(2))} п. п.
            </span>
          </div>
          <small>
            {auto.method === "plan"
              ? "Размер лимита принят для расчёта. Провайдер его в таких единицах не сообщает."
              : "По изменениям счётчиков. Для автостопа по замерам нужны согласованные наблюдения с покрытием всех моделей. Другие клиенты могут влиять на результат."}{" "}
            {w.policy.pool && "Общий расход группы не используется для уточнения оценки. "}
            {!w.mac && "Учитывается только этот BB. "}
            {willPause
              ? reject
                ? "При превышении новая отправка будет отклонена."
                : w.blocked
                  ? "Лимит достигнут. Следующая отправка в BB потребует подтверждения."
                  : "При превышении запрос подождёт подтверждения."
              : "Эта оценка не блокирует отправку."}
          </small>
        </div>
      )}
      {w.tokens > 0 && w.weighted != null && (
        <details className="divide">
          <summary style={{ cursor: "pointer" }}>
            Как рассчитано · {units(w.weighted)} взв. ед. · кеш {percent(ratio(cacheRead, w.tokens))}
          </summary>
          <div className="flow close" style={{ marginTop: 8 }}>
            {w.models.map((m) => (
              <div className="line" key={m.model}>
                <span>{m.model}</span>
                <span>
                  {count(m.tokens)} ток. · {m.weighted == null ? "—" : units(m.weighted) + " ед."}
                </span>
              </div>
            ))}
            {auto?.unitsPerPoint && (
              <strong>
                {units(w.weighted)} ед. / {units(100 * auto.unitsPerPoint)} ед.{" "}
                {auto.method === "plan" ? "ориентира" : "по замерам"} · {percent(w.used, true)}
              </strong>
            )}
            {!w.mac && clipped && (
              <small className="warn">Оценка ограничена общим расходом подписки.</small>
            )}
            <small>
              Вес зависит от модели, входа, чтения и записи кеша, выхода. Рассуждения входят в выход. Это
              относительные единицы для сравнения нагрузки.
            </small>
            {w.provider.toLowerCase() === "codex" && (
              <small>
                {!w.mac && "Расход Codex Desktop и других приложений сюда не входит. "}
                Для известных моделей учтены соотношения ставок Standard. Фактическая скорость и списание
                по подписке могут отличаться.
              </small>
            )}
          </div>
        </details>
      )}
      {localPace && (
        <div className="line divide">
          <strong>Прогноз личной квоты {w.mac ? "Mac" : "BB"}</strong>
          <span className={localPace.exhaustion ? "warn" : ""}>
            {localPace.exhaustion
              ? "До порога · " + dateTime(localPace.exhaustion)
              : percent(ratio(localPace.projected, Math.min(w.cap, w.allowance)), true) +
                " своей доли к сбросу"}
          </span>
          <small>
            При среднем темпе {units(localPace.perHour)} п. п./ч за время учёта в этом периоде
          </small>
        </div>
      )}
      {pace && (
        <div className="line divide">
          <div className="flow close">
            <strong>Прогноз по всей подписке</strong>
            <small>
              Средний темп · {Number(pace.perHour.toFixed(2)).toLocaleString("ru-RU")} п. п./ч с начала
              периода
            </small>
          </div>
          <div className="flow close">
            <strong className={risk ? "warn" : "good"}>
              {w.total === 100
                ? "Лимит исчерпан"
                : pace.exhaustion !== null
                  ? "До 100% · " + dateTime(pace.exhaustion)
                  : percent(pace.projected, true) + " к сбросу"}
            </strong>
            <small>
              {risk ? "При том же темпе лимит закончится до сброса" : "При сохранении темпа"}
            </small>
          </div>
        </div>
      )}
      {w.policy.pool && !w.shared && (
        <span className="warn">
          {waitingForUsage(w)
            ? "Hub ждёт первого расхода и фиксированного времени сброса."
            : w.end
              ? "Доли Hub ещё не подтверждены для этой подписки."
              : "Синхронизация периода начнётся, когда станет известно время сброса."}
        </span>
      )}
      {w.members.length > 0 && (
        <div className="flow divide">
          <h2>
            Участники ·{" "}
            {w.source === "budget"
              ? weightedBudget
                ? "взвешенный бюджет"
                : "бюджет токенов"
              : "оценка расхода по данным Hub"}
          </h2>
          {w.members.map((m) => (
            <div className="flow close" key={m.member}>
              <div className="line">
                <strong>{m.member === member ? "Я · " + m.member : m.member}</strong>
                <span>
                  {percent(m.used, approximate)} из {percent(m.cap)}
                  {m.used !== null && " · осталось " + percent(Math.max(0, m.cap - m.used), approximate)}
                </span>
              </div>
              <Meter value={ratio(m.used, m.cap)} estimate={approximate} label={"Квота · " + m.member} />
              <div className="line note">
                <span>
                  {count(m.tokens)} ток.
                  {groupTokens > 0 &&
                    " · " + percent(ratio(m.tokens, groupTokens)) + " токенов группы"}{" "}
                  · {dateTime(m.lastSeen)}
                </span>
                <span>{m.models.map((x) => x.model + " " + count(x.tokens)).join(" · ")}</span>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function DashboardView({
  data,
  act,
  openThread,
  loadHistory,
  preview,
  startSettings = false,
  detailId,
}: Props) {
  const [chosen, setChosen] = useState<string | null>(
    () => detailId ?? priority(data.windows, data.now)?.id ?? null,
  );
  const [expanded, expand] = useState(!!detailId);
  const [view, setView] = useState<"current" | "history" | "settings">(
    startSettings ? "settings" : "current",
  );
  const settings = view === "settings";
  const [period, setPeriod] = useState<Period>("7d");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const w =
    data.windows.find((it) => it.id === chosen) ?? priority(data.windows, data.now) ?? data.windows[0];
  const hub = data.hub;
  const execute: Act = async (action) => {
    if (busy) return;
    setFailure("");
    setBusy(true);
    try {
      await act(action);
    } catch (e) {
      setFailure(
        action.type === "join"
          ? "Подключиться не удалось. Проверьте HTTPS-адрес и одноразовое приглашение."
          : e instanceof Error
            ? e.message
            : "Операция не выполнена",
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <div
      className="aqs aq-main"
      lang="ru"
      style={{ height: "100%", minHeight: 0, flex: 1, overflowY: "auto" }}
    >
      <Styles />
      <div className="pad flow">
        <div className="line">
          <div className="switch">
            <button type="button" aria-pressed={view === "current"} onClick={() => setView("current")}>
              Расход
            </button>
            {loadHistory && (
              <button type="button" aria-pressed={view === "history"} onClick={() => setView("history")}>
                История
              </button>
            )}
            <button type="button" aria-pressed={settings} onClick={() => setView("settings")}>
              Квоты и Hub
            </button>
          </div>
          <div className="row">
            {hub && (
              <span className={"tag " + (hub.error ? "warn" : "good")}>
                {hub.error ? "Проверьте Hub" : hub.member}
              </span>
            )}
            <small title="Последняя проверка провайдера">
              {w?.asOf
                ? new Date(w.asOf).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" })
                : ""}
            </small>
            <IconButton
              icon="refresh"
              label={busy ? "Обработка…" : "Обновить"}
              busy={busy}
              run={() => void execute({ type: "refresh" })}
            />
          </div>
        </div>
        {hub && (
          <div className="line note">
            <span>{hub.device} · синхронизация каждые 30 с</span>
            <span className={hub.error ? "warn" : ""}>Последняя связь · {dateTime(hub.lastSync)}</span>
          </div>
        )}
        {hub?.error && !settings && (
          <small className="warn" role="status">
            {hub.error}
          </small>
        )}
        {(failure || data.error) && (
          <div className="notice" role="alert">
            {failure || data.error}
          </div>
        )}
        {data.unassigned > 0 && (
          <span className="warn">
            {count(data.unassigned)} ток. без однозначной привязки к подписке или модели
          </span>
        )}
        {data.paused.map((p) => (
          <PauseCard key={p.threadId} pause={p} busy={busy} act={execute} openThread={openThread} />
        ))}
        {w && view === "history" && loadHistory ? (
          <>
            <div className="line">
              <label>
                Подписка
                <select
                  aria-label="Подписка для истории"
                  value={w.subscription}
                  onChange={(e) =>
                    setChosen(data.windows.find((x) => x.subscription === e.target.value)?.id ?? null)
                  }
                >
                  {[...new Map(data.windows.map((x) => [x.subscription, x])).values()].map((x) => (
                    <option key={x.subscription} value={x.subscription}>
                      {x.provider} · {x.account?.slice(0, 8) ?? "без ID"} · {x.host}
                    </option>
                  ))}
                </select>
              </label>
              <div className="switch">
                {(["7d", "30d"] as const).map((value) => (
                  <button
                    type="button"
                    key={value}
                    aria-pressed={period === value}
                    onClick={() => setPeriod(value)}
                  >
                    {value === "7d" ? "7 дней" : "30 дней"}
                  </button>
                ))}
              </div>
            </div>
            <small>
              Календарная история содержит только журнал BB с установки плагина. Расход за текущий период
              подписки — на вкладке «Расход».
            </small>
            <HistoryView
              key={w.subscription + period}
              subscription={w.subscription}
              period={period}
              openThread={openThread}
              load={loadHistory}
              now={data.now}
            />
            {preview && <Earlier key={w.id} w={w} read={preview} />}
          </>
        ) : w ? (
          <>
            <UsageGrid
              wide
              now={data.now}
              windows={data.windows}
              chosen={w.id}
              expanded={settings ? undefined : expanded}
              onSelect={(id) => {
                setChosen(id);
                if (!settings) expand(w.id !== id || !expanded);
              }}
            />
            {!settings && (
              <div className="aq-key">
                <div className="aq-split">
                  <strong>
                    {providerName(w.provider)} ·{" "}
                    {[periodName(w).family, periodName(w).period].filter(Boolean).join(" ")}
                  </strong>
                  {!expanded && w.blocked && (
                    <b className="danger">{w.policy.action === "reject" ? "Стоп" : "Пауза"}</b>
                  )}
                  {!expanded && w.mac?.checkedAt ? (
                    <>
                      <span title={count(w.mac.bbTokens) + " ток."}>
                        BB <strong>{shortCount(w.mac.bbTokens)}</strong>
                      </span>
                      <span title={count(w.mac.desktopTokens) + " ток."}>
                        Desktop <strong>{shortCount(w.mac.desktopTokens)}</strong>
                      </span>
                      <span title={count(w.tokens) + " ток."}>
                        Mac <strong>{shortCount(w.tokens)}</strong>
                      </span>
                    </>
                  ) : (
                    !expanded && <span>{shortCount(w.tokens)} ток.</span>
                  )}
                  {!expanded && personalUsage(w) !== null && (
                    <span className={w.blocked ? "danger" : ""}>
                      {w.source === "budget" ? "Бюджет" : "Моё"}{" "}
                      {percent(personalUsage(w), w.source !== "budget")} из {percent(w.cap)}
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  className="link"
                  aria-expanded={expanded}
                  onClick={() => expand(!expanded)}
                >
                  {expanded ? "Свернуть ↑" : "Подробнее ↓"}
                </button>
              </div>
            )}
            {!settings && <Distribution w={w} now={data.now} hub={hub} />}
            {settings ? (
              <>
                <PolicyForm
                  key={JSON.stringify([w.subscription, w.policy, hub?.url, hub?.member, hub?.device])}
                  w={w}
                  windows={data.windows.filter((item) => item.subscription === w.subscription)}
                  hub={hub}
                  busy={busy}
                  act={execute}
                />
                {!w.policy.includeDesktop && <Calibration key={w.id} w={w} busy={busy} act={execute} />}
              </>
            ) : expanded ? (
              <div className="aq-detail flow">
                <Overview w={w} now={data.now} member={hub?.member} />
                {!w.mac && data.since && data.since > w.start && (
                  <small>Личный учёт с {dateTime(data.since)}. Расход до установки исключён.</small>
                )}
                {!w.mac && preview && data.since != null && data.since > w.start && (
                  <Earlier key={w.id} w={w} read={preview} />
                )}
                <WindowBreakdown key={w.id} w={w} openThread={openThread} />
                <div className="line divide">
                  <small>{w.end ? "Сброс · " + dateTime(w.end) : "Сброс неизвестен"}</small>
                  <button type="button" className="link" onClick={() => expand(false)}>
                    Свернуть ↑
                  </button>
                </div>
              </div>
            ) : null}
          </>
        ) : (
          <div className="box flow close">
            <h2>Пока нет данных о подписках</h2>
            <small>
              Подключите провайдера в BB и отправьте первое сообщение в треде. Проверка выполняется раз в
              минуту.
            </small>
          </div>
        )}
        {settings && <Connection hub={hub} busy={busy} act={execute} />}
      </div>
    </div>
  );
}
