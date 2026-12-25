import type { Dashboard, QuotaWindow } from "../types.js";
import { count, percent, shortCount } from "./format.js";

type Props = { w: QuotaWindow; now: number; hub: Dashboard["hub"] };
const unassigned =
  "Расход без привязки к человеку. Сюда может входить работа вне Hub, в том числе ваша.";

// A clipped local estimate does not prove everyone else spent zero.
export function clippedEstimate(w: QuotaWindow) {
  return !!(
    w.estimate?.unitsPerPoint &&
    w.total !== null &&
    w.weighted != null &&
    w.weighted / w.estimate.unitsPerPoint > w.total + 1e-9
  );
}

// Values here are percentage points of the whole subscription, never shares
// of tokens, a personal allocation, or a combination of two reset windows.
export function distribution({ w, now, hub }: Props) {
  const { total, asOf, end, mac, personalUsed } = w;
  const own = w.shared && hub ? w.members.find((m) => m.member === hub.member) : undefined;
  const peers =
    w.shared && hub ? w.members.filter((m) => m.member !== hub.member && m.lastSeen !== null) : [];
  const localTokens =
    w.deviceShare !== 100 && own?.lastSeen != null ? Math.max(w.tokens, own.tokens) : w.tokens;
  const tokens = peers.reduce((n, m) => n + m.tokens, 0);
  const missing = (note: string, me: number | null = null) => ({
    localTokens,
    peers,
    tokens,
    me,
    friend: null,
    others: null,
    note,
  });
  if (w.source === "budget" || (w.budget ?? w.policy.budget))
    return missing("Бюджет не показывает доли расхода подписки.");
  if (
    w.stale ||
    !asOf ||
    asOf > now ||
    asOf < w.start ||
    now - asOf > 180_000 ||
    !end ||
    end <= now ||
    w.approximateStart ||
    w.sessions.some((s) => s.last > asOf)
  )
    return missing("Нужны свежие показания за один период.");
  if (
    total === null ||
    !Number.isFinite(total) ||
    total <= 0 ||
    total > 100 ||
    w.source === "unknown" ||
    w.incomplete ||
    personalUsed === null ||
    !Number.isFinite(personalUsed) ||
    personalUsed < 0 ||
    (w.used !== null && w.used > personalUsed)
  )
    return missing("Недостаточно данных для распределения.");
  if (
    mac &&
    (!mac.checkedAt ||
      mac.checkedAt > now ||
      now - mac.checkedAt > 180_000 ||
      (mac.status !== "ready" && mac.status !== "partial"))
  )
    return missing("Ожидается сверка расхода Mac.");
  if (clippedEstimate(w) || personalUsed > total)
    return missing("Оценка превышает показание провайдера.");
  if (w.shared && !hub) return missing("Не удалось сопоставить участников Hub.");
  // lastSeen is the receipt of a cumulative snapshot, not the time of a
  // request. A heartbeat from our own device is not another source of spend.
  if (
    peers.length &&
    (hub?.error ||
      peers.some(
        (p) =>
          p.lastSeen === null ||
          !Number.isFinite(p.lastSeen) ||
          p.lastSeen < w.start ||
          p.lastSeen > now ||
          now - p.lastSeen > 120_000 ||
          Math.abs(p.lastSeen - asOf) > 120_000,
      ))
  )
    return missing("Нужны свежие данные участника.", personalUsed);
  if (peers.some((p) => p.used === null || !Number.isFinite(p.used) || p.used < 0))
    return missing("Доля участника пока неизвестна.", personalUsed);
  const friend = peers.reduce((n, p) => n + p.used!, 0);
  const rest = total - personalUsed - friend;
  if (rest < -1e-9) return missing("Сумма оценок превышает показание провайдера.");
  return {
    localTokens,
    peers,
    tokens,
    me: personalUsed,
    friend,
    others: Math.abs(rest) < 1e-9 ? 0 : rest,
    note: "",
  };
}

export function Distribution(props: Props) {
  const { w } = props;
  const d = distribution(props);
  const partial = w.mac?.status === "partial";
  const parts = [
    { name: "Я", value: d.me, color: "var(--brand)", tokens: d.localTokens, hint: "" },
    ...(d.peers.length
      ? [
          {
            name: d.peers.length > 1 ? "Друзья" : "Друг",
            value: d.friend,
            color: "color-mix(in oklch,#7784ef 78%,var(--ink))",
            tokens: d.tokens,
            hint: d.peers.map((m) => m.member).join(", "),
          },
        ]
      : []),
    { name: "Другие", value: d.others, color: "var(--soft)", tokens: null, hint: unassigned },
  ];
  return (
    <section
      className="flow close"
      aria-label="Распределение расхода подписки"
      style={{ padding: "0 4px" }}
    >
      <div className="row" style={{ fontSize: 12, columnGap: 14, rowGap: 3 }}>
        <span className="note">Подписка {percent(w.total)}</span>
        {parts.map(({ name, value, color, tokens, hint }) => (
          <span
            key={name}
            title={[hint, tokens === null ? "" : count(tokens) + " ток."].filter(Boolean).join(" · ")}
          >
            <span
              aria-hidden
              style={{
                display: "inline-block",
                background: color,
                width: 7,
                height: 7,
                borderRadius: "50%",
                marginRight: 5,
              }}
            />
            {name} <strong>{percent(value, true)}</strong>
            {d.others === null && tokens !== null && (
              <small>{" · " + shortCount(tokens) + " ток."}</small>
            )}
          </span>
        ))}
      </div>
      {d.others !== null && (
        <div className="track" aria-hidden style={{ height: 5 }}>
          {parts.map(
            ({ name, value, color }) =>
              value !== null &&
              value > 0 && <span key={name} style={{ width: value + "%", background: color }} />,
          )}
        </div>
      )}
      {(d.note || partial) && (
        <small className="warn">
          {partial &&
            (d.others === null
              ? "Неполный учёт Mac. "
              : "Неполный учёт Mac. Пропуски могут входить в «Другие». ")}
          {d.note}
        </small>
      )}
    </section>
  );
}
