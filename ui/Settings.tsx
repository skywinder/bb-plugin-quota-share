import { modelWeights } from "../weights.js";
import { useState } from "react";
import type { Dashboard, Policy, QuotaWindow } from "../types.js";
import type { Act } from "./Usage.js";
import { dateTime, percent } from "./format.js";

type Controls = { act: Act; busy: boolean };
type Hub = Dashboard["hub"];

export function Connection({ hub, act, busy }: Controls & { hub: Hub }) {
  const [confirm, setConfirm] = useState(false);
  const [url, setUrl] = useState("");
  const [invite, setInvite] = useState("");
  return (
    <div className="flow box">
      <div className="line">
        <h2>Синхронизация с Hub</h2>
        <span className="note">{hub ? "Каждые 30 с" : "Необязательно"}</span>
      </div>
      {hub ? (
        <>
          <div className="flow close">
            <div className="line">
              <strong>
                {hub.member} · {hub.device}
              </strong>
              <span>{hub.url}</span>
            </div>
            <div className="note">Последняя синхронизация · {dateTime(hub.lastSync)}</div>
            {hub.error && <span className="warn">{hub.error}</span>}
          </div>
          {confirm ? (
            <div className="row">
              <span>Отключить устройство от Hub? Уже переданные итоги останутся на сервере.</span>
              <button disabled={busy} type="button" onClick={() => setConfirm(false)}>
                Отмена
              </button>
              <button
                disabled={busy}
                className="danger"
                type="button"
                onClick={() => {
                  setConfirm(false);
                  void act({ type: "disconnect" });
                }}
              >
                Да, отключить
              </button>
            </div>
          ) : (
            <div>
              <button type="button" disabled={busy} onClick={() => setConfirm(true)}>
                Отключить устройство
              </button>
            </div>
          )}
        </>
      ) : (
        <form
          className="flow"
          onSubmit={(e) => {
            e.preventDefault();
            if (busy || !invite.trim()) return;
            setInvite("");
            void act({ type: "join", url: url.trim(), invite: invite.trim() });
          }}
        >
          <div className="columns">
            <label>
              Адрес Hub
              <input
                type="url"
                autoComplete="off"
                required
                pattern="https://.+"
                placeholder="https://quota.example.org"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
              />
            </label>
            <label>
              Одноразовое приглашение
              <input
                type="password"
                autoComplete="off"
                required
                value={invite}
                onChange={(e) => setInvite(e.target.value)}
              />
            </label>
          </div>
          <div>
            <button type="submit" className="primary" disabled={busy || !invite.trim()}>
              Подключить Hub
            </button>
          </div>
        </form>
      )}
      <small>
        Совместный учёт включается отдельно для каждой подписки. Hub получает модели, счётчики и период.
        Названия тредов, сообщения и ключи провайдеров остаются здесь.
      </small>
    </div>
  );
}

const weightLabels = [
  ["input", "Вход без кеша"],
  ["output", "Выход"],
  ["cacheRead", "Чтение кеша"],
  ["cacheWrite", "Запись в кеш"],
] as const;

// Preserve overrides for periods temporarily absent from a provider response.
export function periodBudgets(saved: Policy["budgets"], edits: Record<string, string>) {
  const result = { ...saved };
  for (const [key, draft] of Object.entries(edits)) {
    if (draft === "") delete result[key];
    else result[key] = +draft;
  }
  return result;
}

// A consent belongs to one pool. Removing it must never switch off local accounting.
export function desktopPolicy(
  saved: Policy,
  includeDesktop: boolean,
  pool: string,
  approvedPool: string,
) {
  if (saved.pool && includeDesktop !== !!saved.includeDesktop) return null;
  const shareDesktop = includeDesktop && !!pool.trim();
  if (shareDesktop && pool.trim() !== approvedPool) return null;
  return { includeDesktop, shareDesktop };
}

export function PolicyForm({
  w,
  windows,
  act,
  busy,
  hub,
}: Controls & { w: QuotaWindow; windows: QuotaWindow[]; hub: Hub }) {
  const [personal, setPersonal] = useState(String(w.policy.personal));
  const [device, setDevice] = useState(String(w.policy.device));
  const [budget, setBudget] = useState(String(w.policy.budget ?? ""));
  const [unit, setUnit] = useState(w.policy.unit ?? "tokens");
  const unitChanged = unit !== (w.policy.unit ?? "tokens");
  const [action, setAction] = useState(w.policy.action ?? "wait");
  const [modelRates, setModelRates] = useState(w.policy.modelWeights ?? {});
  const ratesChanged = JSON.stringify(modelRates) !== JSON.stringify(w.policy.modelWeights ?? {});
  const models = [
    ...new Set([
      ...windows.flatMap((x) => x.models.map((m) => m.model.trim().toLowerCase())),
      ...Object.keys(modelRates),
    ]),
  ].filter(
    (x) =>
      /^[a-z0-9][a-z0-9._:/-]{0,95}$/.test(x) &&
      !["constructor", "prototype", "unknown", "auto", "default"].includes(x),
  );
  const [edits, setEdits] = useState<Record<string, string>>({});
  const periods = new Map(
    windows.flatMap((item) => (item.budgetKey ? [[item.budgetKey, item.label] as const] : [])),
  );
  const budgets = periodBudgets(w.policy.budgets, edits);
  const budgetsChanged = Object.keys(edits).some((key) => budgets[key] !== w.policy.budgets?.[key]);
  const [weights, setWeights] = useState(() => ({
    input: String(w.policy.weights?.input ?? 1),
    output: String(w.policy.weights?.output ?? 1),
    cacheRead: String(w.policy.weights?.cacheRead ?? 1),
    cacheWrite: String(w.policy.weights?.cacheWrite ?? 1),
  }));
  const [restoreWeights, setRestoreWeights] = useState(false);
  const weightsChanged =
    restoreWeights || weightLabels.some(([key]) => +weights[key] !== (w.policy.weights?.[key] ?? 1));
  const [pool, setPool] = useState(w.policy.pool);
  const [includeDesktop, setDesktop] = useState(w.policy.includeDesktop ?? false);
  const [approvedPool, approvePool] = useState(
    w.policy.includeDesktop && w.policy.shareDesktop ? w.policy.pool : "",
  );
  const codex = w.provider === "codex";
  const mac = codex && includeDesktop;
  const sharing = !!pool.trim();
  const desktop = codex ? desktopPolicy(w.policy, mac, pool, approvedPool) : {};
  const consent = mac && sharing && pool.trim() === approvedPool;
  const [enabled, setEnabled] = useState(w.policy.enabled);
  const [automatic, setAutomatic] = useState(w.policy.automatic ?? true);
  const [autoPause, setAutoPause] = useState(w.policy.autoPause ?? "observed");
  const [warnAt, setWarnAt] = useState(String(w.policy.warnAt ?? 80));
  const [stopGrace, setStopGrace] = useState(String(w.policy.stopGrace ?? 0));
  const [allowCompact, setAllowCompact] = useState(w.policy.allowCompact ?? true);
  const [stopActive, setStopActive] = useState(w.policy.stopActive ?? true);
  const weighted = unit === "weighted";
  const hasSavedBudget = !!w.policy.budget || Object.keys(w.policy.budgets ?? {}).length > 0;
  const changed =
    unitChanged ||
    ratesChanged ||
    action !== (w.policy.action ?? "wait") ||
    +personal !== w.policy.personal ||
    +device !== w.policy.device ||
    (budget === "" ? null : +budget) !== w.policy.budget ||
    budgetsChanged ||
    weightsChanged ||
    pool.trim() !== w.policy.pool ||
    mac !== !!w.policy.includeDesktop ||
    consent !== !!w.policy.shareDesktop ||
    enabled !== w.policy.enabled ||
    automatic !== (w.policy.automatic ?? true) ||
    autoPause !== (w.policy.autoPause ?? "observed") ||
    +warnAt !== (w.policy.warnAt ?? 80) ||
    +stopGrace !== (w.policy.stopGrace ?? 0) ||
    allowCompact !== (w.policy.allowCompact ?? true) ||
    stopActive !== (w.policy.stopActive ?? true);
  return (
    <form
      className="flow box"
      onSubmit={(e) => {
        e.preventDefault();
        if (busy || !changed || !desktop) return;
        const { weights: savedWeights, ...existing } = w.policy;
        void act({
          type: "save",
          subscription: w.subscription,
          policy: {
            ...existing,
            ...(!restoreWeights && savedWeights && { weights: savedWeights }),
            unit,
            action,
            ...(ratesChanged && { modelWeights: modelRates }),
            enabled,
            automatic,
            autoPause,
            warnAt: +warnAt,
            stopActive,
            stopGrace: +stopGrace,
            allowCompact,
            personal: +personal,
            device: +device,
            budget: budget === "" ? null : +budget,
            ...(budgetsChanged && { budgets }),
            ...(weightsChanged &&
              !restoreWeights && {
                weights: {
                  input: +weights.input,
                  output: +weights.output,
                  cacheRead: +weights.cacheRead,
                  cacheWrite: +weights.cacheWrite,
                },
              }),
            pool: pool.trim(),
            ...desktop,
          },
        });
      }}
    >
      <div className="line">
        <h2>Все периоды · {w.provider}</h2>
        <label className="row">
          <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
          Автостоп
        </label>
      </div>
      {codex && (
        <div className="flow close">
          <label className="row">
            <input
              type="checkbox"
              checked={includeDesktop}
              disabled={!!w.policy.pool}
              onChange={(e) => {
                setDesktop(e.target.checked);
                approvePool("");
              }}
            />
            Учитывать Codex Desktop на этом Mac
          </label>
          {mac && (
            <small>
              Раз в минуту плагин сверяет Codex Desktop и BB. Автостоп учитывает сумму на Mac и действует
              только в BB. Ручной замер отключён.
            </small>
          )}
          {w.policy.pool && (
            <small>
              Чтобы изменить источники, сначала очистите код пула и сохраните настройки. Уже переданные
              итоги останутся на Hub.
            </small>
          )}
          {w.policy.includeDesktop && !mac && (
            <small className="warn">После сохранения локальный снимок Desktop будет удалён.</small>
          )}
        </div>
      )}
      <div className="columns">
        <label>
          Моя локальная квота, % лимита
          <input
            type="number"
            step="0.01"
            min="1"
            max="100"
            required
            value={personal}
            onChange={(e) => setPersonal(e.target.value)}
          />
        </label>
        <label>
          Этот компьютер, % локальной квоты
          <input
            type="number"
            step="0.01"
            min="1"
            max="100"
            required
            value={device}
            onChange={(e) => setDevice(e.target.value)}
          />
        </label>
        <label>
          {weighted ? "Бюджет по умолчанию, взв. ед." : "Бюджет токенов по умолчанию"}
          <input
            type="number"
            min="1"
            max="1000000000000"
            step="1"
            placeholder="Без заданного бюджета"
            value={budget}
            onChange={(e) => setBudget(e.target.value)}
          />
        </label>
      </div>
      <small>
        При локальном учёте этому устройству доступно {percent((+personal * +device) / 100)} общего
        лимита. Заданный бюджет имеет приоритет над личным замером и автооценкой.
      </small>
      <div className="flow close divide">
        <div className="line">
          <h2>Оценка расхода и предупреждения</h2>
          <label className="row">
            <input
              type="checkbox"
              checked={automatic}
              onChange={(e) => setAutomatic(e.target.checked)}
            />
            Автооценка
          </label>
        </div>
        <div className="columns">
          <label>
            При достижении квоты
            <select value={action} onChange={(e) => setAction(e.target.value as typeof action)}>
              <option value="wait">Пауза с продолжением</option>
              <option value="reject">Отклонить отправку</option>
              <option value="notify">Только предупредить в панели</option>
            </select>
          </label>
          <label>
            Предупредить в BB, % своей квоты
            <input
              type="number"
              min="1"
              max="100"
              step="1"
              required
              value={warnAt}
              onChange={(e) => setWarnAt(e.target.value)}
            />
          </label>
          <label>
            Когда применять автостоп
            <select
              disabled={!enabled || !automatic || action === "notify"}
              value={autoPause}
              onChange={(e) => setAutoPause(e.target.value as typeof autoPause)}
            >
              <option value="observed">После согласованных замеров</option>
              <option value="never">Только предупреждать</option>
              <option value="always">Даже при низкой точности</option>
            </select>
          </label>
        </div>
        {action === "reject" && enabled && (
          <small className="warn">
            BB отклонит сообщение без очереди. После сброса нужно отправить его снова.
          </small>
        )}
        {action === "notify" && (
          <small>Предупреждение видно в панели. Новые и активные запросы продолжаются.</small>
        )}
        {sharing ? (
          <small>
            В пуле автооценка (≈) доступна для участника с одним устройством. Общий расход не уточняет
            личную оценку. Автостоп по оценке касается только новых отправок в BB.
          </small>
        ) : (
          <small>
            Для паузы по наблюдениям нужны минимум три согласованных замера с суммарным ростом от 3 п. п.
            Автооценка применяется только к новым отправкам. Запущенный запрос продолжит работу.
          </small>
        )}
        {enabled && action === "wait" && automatic && autoPause === "always" && (
          <small className="warn">
            Приблизительная оценка может вызвать лишнюю паузу. Можно продолжить один раз.
          </small>
        )}
        <label className="row">
          <input
            type="checkbox"
            checked={stopActive}
            disabled={!enabled || action === "notify"}
            onChange={(e) => setStopActive(e.target.checked)}
          />
          {mac
            ? "Останавливать активный ход BB по бюджету"
            : "Останавливать активный ход по бюджету или ручной калибровке"}
        </label>
        {enabled && action !== "notify" && stopActive && (
          <label>
            Допуск для активного хода, п. п. от общего лимита
            <input
              type="number"
              min="0"
              max="100"
              step="0.01"
              required
              value={stopGrace}
              onChange={(e) => setStopGrace(e.target.value)}
            />
          </label>
        )}
        <label className="row">
          <input
            type="checkbox"
            disabled={!enabled}
            checked={allowCompact}
            onChange={(e) => setAllowCompact(e.target.checked)}
          />
          Разрешать /compact во время паузы
        </label>
      </div>
      <div className="columns">
        <label>
          Единицы бюджета и ручного замера
          <select
            value={unit}
            disabled={hasSavedBudget}
            onChange={(e) => setUnit(e.target.value as typeof unit)}
          >
            <option value="tokens">Токены</option>
            <option value="weighted">Взвешенные единицы</option>
          </select>
        </label>
        <small>
          {hasSavedBudget
            ? "Для смены единиц сначала очистите и сохраните бюджеты."
            : weighted
              ? "Вес учитывает модель, вход, выход и кеш. Задайте бюджет в тех же единицах, что в разделе «Расход»."
              : "В бюджете каждый токен имеет одинаковый вес."}
        </small>
      </div>
      {hasSavedBudget && (
        <button
          type="button"
          onClick={() => {
            setBudget("");
            setEdits(
              Object.fromEntries(Object.keys({ ...w.policy.budgets, ...edits }).map((key) => [key, ""])),
            );
          }}
        >
          Очистить все бюджеты перед сохранением
        </button>
      )}
      {periods.size > 0 && (
        <details>
          <summary style={{ cursor: "pointer" }}>
            Бюджеты по периодам
            {Object.keys(budgets).length > 0 && " · " + Object.keys(budgets).length}
          </summary>
          <div className="flow close" style={{ marginTop: 8 }}>
            <div className="columns">
              {[...periods].map(([key, label]) => (
                <label key={key}>
                  {label} · {weighted ? "взв. ед." : "токены"}
                  <input
                    type="number"
                    min="1"
                    max="1000000000000"
                    step="1"
                    placeholder={budget || (mac ? "Без бюджета" : "По калибровке")}
                    value={edits[key] ?? String(w.policy.budgets?.[key] ?? "")}
                    onChange={(e) => setEdits({ ...edits, [key]: e.target.value })}
                  />
                </label>
              ))}
            </div>
            <small>Пустое поле использует бюджет по умолчанию.</small>
          </div>
        </details>
      )}
      <details>
        <summary style={{ cursor: "pointer" }}>
          Веса токенов для калибровки
          {!restoreWeights && (w.policy.weights || weightsChanged) && " · свои значения"}
        </summary>
        <div className="flow close" style={{ marginTop: 8 }}>
          <div className="columns">
            {weightLabels.map(([key, label]) => (
              <label key={key}>
                {label}
                <input
                  type="number"
                  min="0.001"
                  max="1000"
                  step="any"
                  required
                  value={weights[key]}
                  onChange={(e) => {
                    setRestoreWeights(false);
                    setWeights({ ...weights, [key]: e.target.value });
                  }}
                />
              </label>
            ))}
          </div>
          <small>
            По умолчанию автооценка и взвешенный режим используют ставки модели. Эти множители заменяют
            соотношение категорий у всех моделей без своих ставок. В обычном режиме они применяются к
            ручному замеру. Бюджет в токенах не меняется.
          </small>
          {w.policy.weights && !restoreWeights && (
            <button
              type="button"
              onClick={() => {
                setWeights({ input: "1", output: "1", cacheRead: "1", cacheWrite: "1" });
                setRestoreWeights(true);
              }}
            >
              Восстановить стандартные веса категорий
            </button>
          )}
        </div>
      </details>
      {models.length > 0 && (
        <details>
          <summary style={{ cursor: "pointer" }}>Веса по моделям · за миллион токенов</summary>
          <div className="flow" style={{ marginTop: 8 }}>
            <small>
              Собственные значения модели имеют приоритет над общими весами в автооценке и взвешенном
              режиме. Вход не включает чтение кеша.
            </small>
            {models.map((model) => {
              const custom = Object.hasOwn(modelRates, model) ? modelRates[model] : null;
              const base = modelWeights(model);
              return (
                <div key={model} className="divide flow close">
                  <div className="line">
                    <strong>{model}</strong>
                    <button
                      type="button"
                      className="compact"
                      disabled={!custom && Object.keys(modelRates).length >= 64}
                      onClick={() => {
                        const next = { ...modelRates };
                        if (custom) delete next[model];
                        else next[model] = base ?? { input: 1, output: 1, cacheRead: 1, cacheWrite: 1 };
                        setModelRates(next);
                      }}
                    >
                      {custom ? "Вернуть стандартные" : "Задать веса"}
                    </button>
                  </div>
                  {custom ? (
                    <div className="columns">
                      {weightLabels.map(([key, label]) => (
                        <label key={key}>
                          {label}
                          <input
                            type="number"
                            required
                            min={key === "input" || key === "output" ? 0.001 : 0}
                            max="1000"
                            step="any"
                            defaultValue={custom[key]}
                            onChange={(e) =>
                              setModelRates({
                                ...modelRates,
                                [model]: { ...custom, [key]: e.target.valueAsNumber },
                              })
                            }
                          />
                        </label>
                      ))}
                    </div>
                  ) : (
                    <small>
                      {mac && model === "codex-auto-review"
                        ? "Автооценка исключает автопроверки до задания веса."
                        : base
                          ? weightLabels.map(([key, label]) => label + " " + base[key]).join(" · ")
                          : "Нет стандартного веса"}
                    </small>
                  )}
                </div>
              );
            })}
          </div>
        </details>
      )}
      {(weightsChanged || unitChanged || ratesChanged) && (
        <small className="warn">Смена весов сбросит калибровку всех периодов этой подписки.</small>
      )}
      {(hub || pool) && (
        <div className="flow close divide">
          <label>
            Код общей подписки на Hub
            <input
              type="text"
              value={pool}
              onChange={(e) => {
                setPool(e.target.value);
                approvePool("");
              }}
              pattern={"[A-Za-z0-9][A-Za-z0-9._\\-]{0,63}"}
              maxLength={64}
              placeholder="Пусто для локального учёта"
              autoComplete="off"
              spellCheck={false}
            />
          </label>
          {mac && sharing && (
            <>
              <label className="row">
                <input
                  type="checkbox"
                  required
                  checked={consent}
                  onChange={(e) => {
                    approvePool(e.target.checked ? pool.trim() : "");
                    if (!e.target.checked && w.policy.shareDesktop && pool.trim() === w.policy.pool)
                      setPool("");
                  }}
                />
                Разрешаю передавать на Hub суммарный расход BB и Codex Desktop
              </label>
              <small>
                Участники увидят токены по моделям и доступные проценты с начала текущего периода,
                включая уже потраченные токены. Тексты, названия тредов и разбивка по приложениям
                останутся на Mac.
              </small>
              {!consent && (
                <small className="warn" role="status">
                  Для сохранения подтвердите передачу или очистите код пула. Учёт Desktop сохранится.
                </small>
              )}
            </>
          )}
          {w.shared && (
            <small>
              Сейчас на Hub выделено {percent(w.cap)} участнику и {percent(w.deviceShare)} от его остатка
              этому устройству.
            </small>
          )}
          <small>
            Для одной подписки используйте одинаковый код и бюджет. Доли задаются на Hub. Чтобы отключить
            синхронизацию, очистите поле и сохраните настройки.
          </small>
        </div>
      )}
      <div className="row">
        <button type="submit" disabled={busy || !changed || !desktop} className="primary">
          Сохранить
        </button>
        {changed && <small>Есть несохранённые изменения</small>}
        {sharing && pool.trim() !== w.policy.pool && !mac && (
          <small>После сохранения на Hub будут отправлены итоги BB за текущий период.</small>
        )}
        {!sharing && w.policy.pool && (
          <small>
            После сохранения синхронизация подписки прекратится. Прежние итоги останутся на Hub.
          </small>
        )}
      </div>
    </form>
  );
}

export function Calibration({ w, act, busy }: Controls & { w: QuotaWindow }) {
  const [confirmed, setConfirmed] = useState(false);
  const mode = w.calibrating ? "finish" : "start";
  const disabled =
    !!(w.budget ?? w.policy.budget) || busy || !confirmed || w.stale || w.total === null || !w.end;
  return (
    <div className="flow box">
      <div className="line">
        <h2>Калибровка · {w.label}</h2>
        {w.calibrating && <span className="tag warn">Идёт замер</span>}
      </div>
      {(w.budget ?? w.policy.budget) && (
        <small className="warn">
          Пока задан бюджет, автостоп и личная квота рассчитываются по нему. Для замера очистите бюджет
          этого периода.
        </small>
      )}
      <small>
        {w.calibrating
          ? "После работы в одной модели обновите данные провайдера. Если подпиской пользовался кто-то ещё, отмените замер."
          : "Начните замер, поработайте в одной модели до изменения общего процента и завершите замер. При одновременной работе оценка будет неточной."}
      </small>
      <label className="row">
        <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
        {w.calibrating
          ? "Только я использовал подписку в одной модели"
          : "Работаю один и на одной модели"}
      </label>
      <div className="row">
        <button
          type="button"
          disabled={disabled}
          onClick={() => {
            setConfirmed(false);
            void act({ type: "calibrate", id: w.id, mode });
          }}
        >
          {w.calibrating ? "Завершить замер" : "Начать замер"}
        </button>
        {w.calibrating && (
          <button
            type="button"
            disabled={busy}
            onClick={() => void act({ type: "calibrate", id: w.id, mode: "cancel" })}
          >
            Отменить замер
          </button>
        )}
        {(w.stale || w.total === null || !w.end) && (
          <small>Нужны свежие показания и время сброса.</small>
        )}
      </div>
    </div>
  );
}
