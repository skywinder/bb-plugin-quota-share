import { Info } from "./Info.js";
import { useState } from "react";
import type { CompactSnapshot, CompactWindow, QuotaWindow } from "../types.js";
import { count, dateTime, percent, ratio, shortCount } from "./format.js";

type Row = CompactWindow | QuotaWindow;
type Group = { id: string; name: string; rows: Row[]; hint?: string };
const providerNames: Record<string, string> = {
  codex: "Codex",
  "claude-code": "Claude Code",
  "antigravity-plus": "Antigravity+",
  "gemini-cli": "Gemini CLI",
  "google-gemini": "Gemini",
};
export function providerName(id: string) {
  return Object.hasOwn(providerNames, id) ? providerNames[id] : id;
}

// Only shorten a recognized duration. Never conflate the provider, quota
// family or account just because two windows end on the same date.
export function periodName(w: Row) {
  const label = w.label.trim();
  const parts = label.match(
    /^(.*?)(?:\s*[·-]\s*|\s+|^)(\d+)\s*(hours?|hrs?|h|days?|d|weeks?|w|ч(?:ас(?:а|ов)?)?|д(?:н(?:ей|я)?)?|нед(?:еля|ель)?)\.?$/i,
  );
  let family = "",
    period = label;
  if (parts) {
    family = parts[1].trim();
    const unit = parts[3].toLowerCase();
    const days = /^[wн]/.test(unit);
    period = String(Number(parts[2]) * (days ? 7 : 1)) + (/^[hч]/.test(unit) ? "h" : "d");
  } else if (/^(weekly( limit)?|неделя)$/i.test(label)) period = "7d";
  else if (/^(daily( limit)?|сутки)$/i.test(label)) period = "24h";
  else if (/^(month(ly)?( limit)?|utc month|месяц( utc)?)$/i.test(label)) period = "1mo";
  else if (/^(five.hour( limit)?|session)$/i.test(label) && w.end && w.end - w.start === 18000000)
    period = "5h";
  if (
    family.toLowerCase() === w.provider.toLowerCase() ||
    family.toLowerCase() === providerName(w.provider).toLowerCase()
  )
    family = "";
  return { family, period };
}
export function grouped(windows: readonly Row[]) {
  const groups = new Map<string, Group>();
  for (const w of windows) {
    let group = groups.get(w.subscription);
    if (!group) {
      const name = providerName(w.provider);
      group = { id: w.subscription, name, rows: [] };
      groups.set(w.subscription, group);
    }
    group.rows.push(w);
  }
  const result = [...groups.values()];
  for (const group of result) {
    const peers = result.filter((g) => g.name.toLowerCase() === group.name.toLowerCase());
    if (peers.length > 1) {
      const w = group.rows[0];
      group.hint =
        "account" in w && w.account ? w.account.slice(0, 6) : "#" + (peers.indexOf(group) + 1);
    }
    const families = new Map<string, Row[]>();
    for (const w of group.rows) {
      const id = periodName(w).family;
      const members = families.get(id) ?? [];
      members.push(w);
      families.set(id, members);
    }
    group.rows = Array.from(families.values()).flat();
  }
  return result;
}
function clock(ms: number) {
  return new Date(ms).toLocaleTimeString("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
  });
}
export function remaining(end: number | null, now: number) {
  if (!end) return "—";
  const minutes = Math.ceil((end - now) / 60000);
  if (minutes <= 0) return "↻";
  if (minutes < 60) return minutes + "m";
  const h = Math.floor(minutes / 60);
  if (h < 24) return h + "h" + (minutes % 60 ? " " + (minutes % 60) + "m" : "");
  return Math.floor(h / 24) + "d" + (h % 24 ? " " + (h % 24) + "h" : "");
}
const expired = (w: Row, now: number) => w.end !== null && w.end <= now;
const old = (w: Row, now: number) => !!w.asOf && (w.stale || now - w.asOf > 180000 || expired(w, now));
// The built-in calendar fallback isn't a provider reset.
const isLocalMonth = (w: Row) => !w.asOf && w.label === "UTC month";
const partial = (w: Row) =>
  "partial" in w ? w.partial : w.incomplete || (!!w.mac && w.mac.status !== "ready");
const low = (w: Row) => ("estimated" in w ? w.estimated : w.estimate?.reliable === false);
const action = (w: Row) => ("action" in w ? w.action : w.policy.action);
const amount = (w: Row) =>
  w.source === "unknown" && !(w.shared && w.personalUsed) ? null : w.personalUsed;
const ownRatio = (w: Row) => ratio(amount(w), w.cap);
const own = (w: Row) => percent(amount(w), w.source !== "budget");
const goal = (w: Row) =>
  w.source === "budget"
    ? ("budgetWeighted" in w ? w.budgetWeighted : w.policy.unit === "weighted")
      ? "weighted budget"
      : "token budget"
    : "plan";
// BB already prefixes the rail tooltip with the panel title. Keep hover
// text small, with the full reading available to screen readers and in Details.
function summary(w: Row, now: number, hint?: string) {
  const { family, period } = periodName(w);
  const name = [family || providerName(w.provider), hint, period].filter(Boolean).join(" ");
  const label = name.length > 25 ? name.slice(0, 24) + "…" : name;
  const state = w.blocked ? (action(w) === "reject" ? "Blocked" : "Paused") : "";
  const parts = [label + (partial(w) ? "*" : ""), state];
  if (expired(w, now) || old(w, now)) parts.push("Stale");
  else {
    if (amount(w) != null)
      parts.push((w.source === "budget" ? "Budget " : "") + own(w) + "/" + percent(w.cap));
    if (w.total != null) parts.push("Plan " + percent(w.total));
    if (amount(w) == null && w.total == null) parts.push(w.tokens ? shortCount(w.tokens) + " tok" : "—");
  }
  return parts.filter(Boolean).join(" · ");
}
function description(w: Row, now: number) {
  return [
    providerName(w.provider) + " · " + w.label,
    w.blocked ? (action(w) === "reject" ? "Blocked" : "Paused") : w.warning ? "Near cap" : "",
    w.total == null ? "No provider reading" : "Plan " + percent(w.total),
    amount(w) != null &&
      "Mine " +
        own(w) +
        " of " +
        percent(w.cap) +
        " " +
        goal(w) +
        " (" +
        percent(ownRatio(w), w.source !== "budget") +
        " of my cap)",
    w.allowance !== w.cap && "Device cap " + percent(w.allowance),
    count(w.tokens) + " tokens",
    w.end ? (isLocalMonth(w) ? "UTC month ends " : "Reset ") + dateTime(w.end) : "Reset —",
    old(w, now) && "Stale",
    partial(w) && "Partial data",
    low(w) && "Low confidence",
    w.asOf && "Checked " + dateTime(w.asOf),
  ]
    .filter(Boolean)
    .join(" · ");
}
export function priority<T extends Row>(windows: readonly T[], now: number): T | undefined {
  const score = (w: Row) =>
    (w.blocked ? 1e5 : 0) +
    (w.warning ? 5000 : 0) +
    (old(w, now) ? -1e4 : 0) +
    Math.min(1000, Math.max(w.total ?? -1, ownRatio(w) ?? -1));
  return windows
    .filter((w) => !expired(w, now))
    .reduce<T | undefined>((a, b) => (!a || score(b) > score(a) ? b : a), undefined);
}
export function badge(data: CompactSnapshot) {
  const w = priority(data.windows, data.now);
  if (!w) return null;
  const known = amount(w) != null;
  const value = known ? amount(w) : w.total;
  if (!value && !w.blocked && !w.warning && !data.paused && !data.attention) return null;
  const critical = !!data.paused || w.blocked;
  const warn = partial(w) || w.warning || old(w, data.now) || data.attention || (w.total ?? 0) >= 90;
  const text =
    old(w, data.now) || value == null
      ? "!"
      : (known && w.source !== "budget" ? "≈" : "") +
        (value >= 999.5 ? "999+" : value > 0 && value < 1 ? "<1" : String(Math.round(value))) +
        "%";
  return {
    text,
    label: summary(w, data.now, grouped(data.windows).find((g) => g.id === w.subscription)?.hint),
    tone: critical ? ("critical" as const) : warn ? ("warning" as const) : ("neutral" as const),
  };
}

// The two scales have different denominators. A provider bar may show
// an allocation on the same scale. A local token budget never belongs on it.
const bounded = (n: number) => Math.max(0, Math.min(100, n));
export function QuotaTrack({
  value,
  mine,
  cap,
  tone,
  strip = false,
  stale = false,
  label,
}: {
  value: number | null;
  mine: boolean;
  cap: number | null;
  tone: string;
  strip?: boolean;
  stale?: boolean;
  label?: string;
}) {
  const known = value != null && Number.isFinite(value) && !stale;
  const end = known ? bounded(value) : 0;
  const marker = !known ? null : mine ? end : cap != null && cap > 0 ? bounded(cap) : null;
  return (
    <span
      className={["aq-track", strip ? "aq-status-track" : "", known ? tone : "aq-missing"]
        .filter(Boolean)
        .join(" ")}
      role={label && known ? "meter" : undefined}
      aria-hidden={label && known ? undefined : true}
      aria-label={label && known ? label + (mine ? " · My quota" : " · Plan") : undefined}
      aria-valuemin={label && known ? 0 : undefined}
      aria-valuemax={label && known ? 100 : undefined}
      aria-valuenow={label && known ? end : undefined}
      aria-valuetext={label && known ? percent(value) : undefined}
    >
      {known && <span style={{ width: end + "%" }} />}
      {marker !== null && (
        <i
          aria-hidden="true"
          className={"aq-mark " + (mine ? "aq-used" : "aq-cap")}
          style={{ left: marker + "%" }}
        />
      )}
    </span>
  );
}

export function useBarScale() {
  const key = "quota-share:mine";
  const [mine, setMine] = useState(() => {
    try {
      return localStorage.getItem(key) === "1";
    } catch {
      return false;
    }
  });
  return [
    mine,
    (next: boolean) => {
      setMine(next);
      try {
        localStorage.setItem(key, next ? "1" : "0");
      } catch {
        /* Session-only in a restricted view. */
      }
    },
  ] as const;
}

type GridProps = {
  windows: readonly Row[];
  now: number;
  chosen?: string;
  onSelect: (id: string) => void;
  mine?: boolean;
  wide?: boolean;
  folded?: boolean;
  expanded?: boolean;
};
export function UsageGrid({
  windows,
  now,
  chosen,
  onSelect,
  mine = false,
  wide = false,
  folded = false,
  expanded,
}: GridProps) {
  const [focus, highlight] = useState<string>();
  const current = windows.find((w) => w.id === chosen) ?? priority(windows, now) ?? windows[0];
  const visible = folded && current ? [current] : windows;
  const nearest = visible
    .filter((w) => w.end && w.end > now && !old(w, now) && !w.approximateStart && !isLocalMonth(w))
    .sort((a, b) => a.end! - b.end!)[0];
  const reset = visible.find((w) => w.id === focus) ?? nearest ?? (folded ? current : undefined);
  if (!windows.length) return <small>No plans</small>;
  return (
    <div
      className={"aq-grid" + (wide ? " aq-wide" : "") + (mine ? " aq-mine" : "")}
      role="group"
      aria-label="Plans and periods"
    >
      {wide && (
        <div className="aq-line aq-heading" aria-hidden="true">
          <span className="aq-name">Provider</span>
          <span>Period</span>
          <span className="aq-barhead">{mine ? "Mine" : "Plan"}</span>
          <span className="aq-personal">Me / cap</span>
          <span className="aq-tokens">Tokens</span>
          <span className="aq-time">Reset</span>
        </div>
      )}
      {grouped(visible).map((g) => {
        const hasFamily = g.rows.some((w) => !!periodName(w).family);
        return (
          <div key={g.id} className="aq-group">
            {hasFamily && (
              <div className="aq-category">
                {g.name}
                {g.hint && " · " + g.hint}
              </div>
            )}
            {g.rows.map((w, i) => {
              const { family, period } = periodName(w);
              const label = family || g.name;
              const same = i > 0 && periodName(g.rows[i - 1]).family === family;
              const stale = old(w, now);
              const value = expired(w, now) || stale ? null : mine ? ownRatio(w) : w.total;
              const tone =
                w.blocked || (value != null && value >= 100)
                  ? "danger"
                  : w.warning || (value != null && value >= 85)
                    ? "warn"
                    : "good";
              const detail = description(w, now);
              const readout =
                value != null && value >= 1000
                  ? "999+%"
                  : percent(
                      value != null && value >= 100 ? Math.round(value) : value,
                      mine && w.source !== "budget",
                    );
              return (
                <button
                  type="button"
                  key={w.id}
                  title={summary(w, now, g.hint)}
                  aria-label={g.hint ? g.hint + " · " + detail : detail}
                  aria-pressed={wide ? w.id === chosen : undefined}
                  aria-expanded={
                    wide && expanded !== undefined ? w.id === chosen && expanded : undefined
                  }
                  className={"aq-line" + (stale ? " aq-old" : "")}
                  onClick={() => onSelect(w.id)}
                  onMouseEnter={() => highlight(w.id)}
                  onMouseLeave={() => highlight(undefined)}
                  onFocus={() => highlight(w.id)}
                  onBlur={() => highlight(undefined)}
                >
                  <span className={"aq-name" + (hasFamily ? " aq-sub" : "")}>
                    {!same && (
                      <span className="clip">
                        {label}
                        {!hasFamily && g.hint && " · " + g.hint}
                      </span>
                    )}
                    {w.blocked ? (
                      <b aria-hidden="true" className="danger">
                        {action(w) === "reject" ? "⊘" : "Ⅱ"}
                      </b>
                    ) : stale ? (
                      <b className="warn" aria-hidden="true">
                        !
                      </b>
                    ) : partial(w) ? (
                      <b className="warn" aria-hidden="true">
                        *
                      </b>
                    ) : null}
                    {w.blocked && (stale || partial(w)) && (
                      <b aria-hidden="true" className="warn">
                        {stale ? "!" : "*"}
                      </b>
                    )}
                  </span>
                  <span className="aq-period clip">{period}</span>
                  <QuotaTrack
                    value={value}
                    mine={mine}
                    cap={w.source === "budget" ? null : w.cap}
                    tone={tone}
                    stale={stale}
                  />
                  <span className={"aq-value " + (tone === "good" ? "" : tone)}>{readout}</span>
                  {wide && (
                    <>
                      <span
                        className={"aq-personal " + (w.blocked ? "danger" : w.warning ? "warn" : "")}
                      >
                        {expired(w, now) || amount(w) == null ? "—" : own(w) + "/" + percent(w.cap)}
                        {w.source === "budget" ? " B" : ""}
                      </span>
                      <span className="aq-tokens">{shortCount(w.tokens)}</span>
                    </>
                  )}
                  <span className="aq-time">
                    {w.approximateStart || isLocalMonth(w) ? "—" : remaining(w.end, now)}
                  </span>
                </button>
              );
            })}
          </div>
        );
      })}
      <div className="aq-reset">
        {reset && reset.end && !reset.approximateStart && !expired(reset, now) ? (
          <span className="clip" title={dateTime(reset.end)}>
            {isLocalMonth(reset) ? "UTC month" : "Reset"} ·{" "}
            {periodName(reset).family || providerName(reset.provider)} {periodName(reset).period} ·{" "}
            {new Date(reset.end).toDateString() === new Date(now).toDateString()
              ? clock(reset.end)
              : dateTime(reset.end)}
          </span>
        ) : (
          <span>{reset && expired(reset, now) ? "Reset ↻" : "Reset —"}</span>
        )}
        <Info label="Reading the meters">
          {mine
            ? "The tick shows how much of your own quota you’ve used. The right edge is 100%."
            : "The fill shows plan usage. The tick marks your personal cap. Select Mine for your own 0–100% scale."}
          <small>≈ Estimate · — No reading · ! Stale · * Partial data</small>
          {windows.some((w) => w.source === "budget") && <small>B Local budget</small>}
        </Info>
      </div>
    </div>
  );
}

const icons = {
  refresh: "M20 5v5h-5M4 19v-5h5M5 9a7.5 7.5 0 0 1 13-2l2 3M4 14l2 3a7.5 7.5 0 0 0 13-2",
  open: "M6 18 18 6M7 6h11v11",
  up: "m6 15 6-6 6 6",
  down: "m6 9 6 6 6-6",
};
export function IconButton({
  icon,
  label,
  run,
  busy,
  expanded,
}: {
  icon: keyof typeof icons;
  label: string;
  run: () => void;
  busy?: boolean;
  expanded?: boolean;
}) {
  return (
    <button
      type="button"
      className={"aq-icon aq-" + icon}
      title={label}
      aria-label={label}
      aria-expanded={expanded}
      disabled={busy}
      onClick={run}
    >
      <svg
        width="15"
        height="15"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d={icons[icon]} />
      </svg>
    </button>
  );
}
type MiniProps = {
  data: CompactSnapshot;
  open: (id?: string) => void;
  refresh: () => void;
  busy: boolean;
  failed?: boolean;
  initialFold?: boolean;
  saveFold?: (folded: boolean) => void;
};
export function Mini({ data, open, refresh, busy, failed, initialFold = false, saveFold }: MiniProps) {
  const [folded, fold] = useState(initialFold);
  const [mine, setMine] = useBarScale();
  const focus = priority(data.windows, data.now);
  return (
    <div className="aq-mini">
      <div className="aq-head">
        <strong title="Quota Share">Quotas</strong>
        {focus?.blocked && (
          <span className="danger">{action(focus) === "reject" ? "Blocked" : "Paused"}</span>
        )}
        <span className="aq-spacer" />
        <div className="aq-mode" role="group" aria-label="Usage view">
          <button type="button" aria-pressed={!mine} onClick={() => setMine(false)} title="Plan usage">
            Total
          </button>
          <button type="button" aria-pressed={mine} onClick={() => setMine(true)} title="My quota">
            Mine
          </button>
        </div>
        <IconButton icon="refresh" label={busy ? "Refreshing…" : "Refresh"} run={refresh} busy={busy} />
        <IconButton icon="open" label="Open" run={() => open(focus?.id)} />
        <IconButton
          icon={folded ? "down" : "up"}
          expanded={!folded}
          label={folded ? "Expand" : "Collapse"}
          run={() => {
            fold(!folded);
            saveFold?.(!folded);
          }}
        />
      </div>
      {(failed || data.attention) && (
        <div role="status" className="warn">
          Refresh needed
        </div>
      )}
      {!data.windows.length && data.hasHidden ? (
        <button type="button" className="link" onClick={() => open()}>
          Manage subscriptions
        </button>
      ) : (
        <UsageGrid windows={data.windows} now={data.now} onSelect={open} mine={mine} folded={folded} />
      )}
      {!folded && focus && amount(focus) != null && (
        <button
          type="button"
          className="aq-brief"
          title={summary(
            focus,
            data.now,
            grouped(data.windows).find((g) => g.id === focus.subscription)?.hint,
          )}
          onClick={() => open(focus.id)}
        >
          <span className="clip">
            {periodName(focus).family || providerName(focus.provider)} {periodName(focus).period}
            {focus.source === "budget" && " · Budget"}
            {partial(focus) ? " *" : ""}
          </span>
          <strong className={focus.blocked ? "danger" : ""}>
            {own(focus)}/{percent(focus.cap)}
          </strong>
        </button>
      )}
    </div>
  );
}
