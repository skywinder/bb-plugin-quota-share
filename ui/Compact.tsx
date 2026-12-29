import { Info } from "./Info.js";
import { useState } from "react";
import type { AppShares, CompactSnapshot, CompactWindow, Person, QuotaWindow } from "../types.js";
import { count, dateTime, percent, portionPercent, ratio, shortCount } from "./format.js";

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
      group.hint = "account" in w && w.account ? w.account.slice(0, 6) : "#" + (peers.indexOf(group) + 1);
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
const savedTime = (w: Row, now: number) => ("savedAt" in w && !expired(w, now) ? w.savedAt : undefined);
export const planTotal = (w: Row) => ("latestTotal" in w ? w.latestTotal : undefined) ?? w.total;
export function readingStatus(w: Row, now: number, missing: boolean, lastChecked?: number) {
  if (expired(w, now)) return "Reset pending";
  if (old(w, now)) return "Provider reading out of date · " + dateTime(w.asOf);
  if (w.source === "budget" || w.total === 0) return;
  const checked = w.asOf && w.asOf !== lastChecked ? " · Checked " + clock(w.asOf) : "";
  if (w.modelEstimate) {
    if ("others" in w && w.others == null) return "Separate estimates · Check details" + checked;
    return "Local model estimates" + checked;
  }
  if (w.partialLocal) return "Partial local estimate · No recent peer report" + checked;
  if (!missing) return;
  if (w.split === "incompatible") return "Check plan settings";
  if (w.total == null) return "No provider reading";
  if (w.incomplete) return "Gaps in local usage" + checked;
  if (w.split === "waiting") {
    const hasCounts =
      "peers" in w
        ? w.peers?.some((p) => p.tokens != null)
        : "members" in w && w.members.some((m) => m.lastSeen != null);
    return (hasCounts ? "Plan breakdown pending" : "No matching usage reports") + checked;
  }
  return "Usage split unavailable" + checked;
}
function syncLabel(w: Row, now: number) {
  const at = savedTime(w, now);
  if (at) {
    const time = new Date(now).toDateString() === new Date(at).toDateString() ? clock(at) : dateTime(at);
    return (
      "Last reading · " +
      time +
      ("latestTotal" in w && w.latestTotal != null ? " · Now " + percent(w.latestTotal) : "")
    );
  }
  return readingStatus(w, now, w.shared && "me" in w && w.me == null);
}
const partial = (w: Row) =>
  "partial" in w ? w.partial : w.partialLocal || w.incomplete || (!!w.mac && w.mac.status !== "ready");
const low = (w: Row) =>
  w.localEstimate != null || ("estimated" in w ? w.estimated : w.estimate?.reliable === false);
const action = (w: Row) => ("action" in w ? w.action : w.policy.action);
const amount = (w: Row) =>
  "me" in w && (w.savedAt || w.modelEstimate || (w.split === "waiting" && w.me != null))
    ? w.me
    : (w.localEstimate ?? (w.source === "unknown" && !(w.shared && w.personalUsed) ? null : w.personalUsed));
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
  const parts = [label, state];
  if (expired(w, now) || old(w, now)) parts.push("Stale");
  else {
    if (amount(w) != null)
      parts.push(
        (w.source === "budget" ? "Budget " : w.apps?.hermes != null ? "Incl. Hermes " : "") +
          own(w) +
          "/" +
          percent(w.cap),
      );
    if (w.total != null) parts.push("Plan " + percent(planTotal(w)));
    if (amount(w) == null && w.total == null) parts.push(w.tokens ? shortCount(w.tokens) + " tok" : "—");
  }
  if (savedTime(w, now)) parts.push(syncLabel(w, now)!);
  return parts.filter(Boolean).join(" · ");
}
function description(w: Row, now: number) {
  return [
    providerName(w.provider) + " · " + w.label,
    w.blocked ? (action(w) === "reject" ? "Blocked" : "Paused") : w.warning ? "Near cap" : "",
    w.total == null ? "No provider reading" : "Plan " + percent(planTotal(w)),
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
    syncLabel(w, now),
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
    Math.min(1000, Math.max(planTotal(w) ?? -1, ownRatio(w) ?? -1));
  return windows
    .filter((w) => !expired(w, now))
    .reduce<T | undefined>((a, b) => (!a || score(b) > score(a) ? b : a), undefined);
}
export function badge(data: CompactSnapshot) {
  const w = priority(data.windows, data.now);
  if (!w) return null;
  const known = amount(w) != null;
  const value = known ? amount(w) : planTotal(w);
  if (!value && !w.blocked && !w.warning && !data.paused && !data.attention) return null;
  const critical = !!data.paused || w.blocked;
  const warn =
    !!w.savedAt || partial(w) || w.warning || old(w, data.now) || data.attention || (planTotal(w) ?? 0) >= 90;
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

const bounded = (n: number) => Math.max(0, Math.min(100, n));
// Keep the original palette. Space additional hues by the golden angle.
const personClass = (color: number) => "aq-p" + color;
const extraColor = (slot?: number) =>
  slot != null && slot > 5 ? guestColor((285 + (slot - 6) * 137.508) % 360) : undefined;
export function ColorDot({ color }: { color: string | number }) {
  const member = typeof color === "number";
  return (
    <i
      aria-hidden="true"
      className={"qs-dot " + (member ? personClass(color) : color)}
      style={member ? { background: extraColor(color) } : undefined}
    />
  );
}
export type Part = { value: number | null; app?: string; person?: Pick<Person, "name" | "color"> };
export const guestColor = (hue: number) => "hsl(" + hue + " 78% 57%)";
const appRows = (apps: AppShares) => [
  { app: "BB", value: apps.bb },
  { app: "App / CLI", value: apps.desktop },
  ...(apps.hermes == null ? [] : [{ app: "Hermes", value: apps.hermes }]),
];

export function myParts(me: number | null, apps?: AppShares): Part[] {
  if (me != null && apps && Math.abs(apps.bb + apps.desktop + (apps.hermes ?? 0) - me) < 1e-8)
    return appRows(apps);
  return [{ value: me }];
}

export function separateHermes(me: number | null, apps?: AppShares) {
  if (apps?.hermes != null && myParts(me, apps).length === 3)
    return { local: apps.bb + apps.desktop, hermes: apps.hermes };
}

export function AppList({ me, apps }: { me: number | null; apps?: AppShares }) {
  if (!apps || me == null || myParts(me, apps).length < 2) return null;
  const rows = appRows(apps);
  return (
    <span className="aq-apps" aria-label="My usage by app">
      <span className="aq-app-track" aria-hidden="true">
        {rows.map(({ app, value }, i) => (
          <i
            key={app}
            className={"aq-source-" + i}
            title={app + " · " + percent(value, true) + " of plan"}
            style={{ width: (me ? (100 * value) / me : 0) + "%" }}
          />
        ))}
      </span>
      <span className="aq-legend">
        {rows.map(({ app, value }, i) => (
          <span key={app} title={app + " · " + percent(value, true) + " of plan"}>
            <span>
              <i className={"qs-dot aq-source-" + i} />
              {app}
            </span>
            <b>{percent(value, true)}</b>
          </span>
        ))}
      </span>
    </span>
  );
}

type TokenPart = Pick<Part, "person" | "app"> & { tokens: number };
const tokenLabel = "Colors by reported tokens";

// Keep the plan meter and its tick on their original scale. When percentages
// cannot describe the fill, only the relative colors use the recorded counts.
type BarReading = Pick<
  CompactWindow,
  "me" | "peers" | "apps" | "savedAt" | "memberTokens" | "hermesTokens" | "tokenReportState"
>;
export function barBreakdown(w: Row, now: number, reading: BarReading) {
  const { me, peers = [], apps, savedAt, memberTokens: local = w.tokens, hermesTokens: hermes } = reading;
  const parts =
    w.source === "budget" ? [] : [...myParts(me, apps), ...peers.map((p) => ({ value: p.used, person: p }))];
  if (
    !w.shared ||
    reading.tokenReportState === "invalid" ||
    savedAt != null ||
    w.source === "budget" ||
    w.split === "incompatible" ||
    w.stale ||
    w.approximateStart ||
    !w.end ||
    w.end <= now ||
    !w.asOf ||
    w.asOf < w.start ||
    w.asOf > now ||
    now - w.asOf > 180000 ||
    !w.total ||
    w.total < 0 ||
    w.total > 100
  )
    return { parts };

  const sum = parts.reduce((n, p) => n + (p.value ?? 0), 0);
  const pending =
    w.split != null &&
    ((local > 0 && !me) ||
      peers.some((p) => p.tokens && !p.used) ||
      (hermes && !separateHermes(me, apps)?.hermes && !peers.some((p) => p.used)));
  if (!pending && sum > 0 && sum <= w.total + 1e-6) return { parts };
  // Local counts exclude the linked agent. Standalone guests and seats with
  // no report for this period never enter this list.
  const tokenParts: TokenPart[] = [
    { tokens: local },
    { app: "Hermes", tokens: hermes ?? 0 },
    ...peers.map((p) => ({ person: p, tokens: p.tokens ?? 0 })),
  ].filter((p) => Number.isSafeInteger(p.tokens) && p.tokens > 0);
  if (tokenParts.length < 2) return { parts };
  const caption = tokenLabel + (reading.tokenReportState === "delayed" ? " · Reports delayed" : "");
  return { parts, tokenParts, caption };
}

export function UsageBar({
  total,
  latestTotal,
  parts = [],
  tokenParts,
  caption,
  selfName = "Me",
  attributed = false,
  cap,
  tone = "good",
  label,
}: {
  total: number | null;
  latestTotal?: number;
  parts?: Part[];
  tokenParts?: TokenPart[];
  caption?: string;
  selfName?: string;
  attributed?: boolean;
  cap: number | null;
  tone?: string;
  label?: string;
}) {
  const known = total !== null && Number.isFinite(total);
  const end = known ? bounded(total) : 0;
  // Keep the full dated split intact and draw only the increase in lime green.
  // Never assign new usage to members from an earlier reading.
  const current = latestTotal != null && latestTotal > end ? bounded(latestTotal) : end;
  const tokens = tokenParts?.reduce((n, p) => n + p.tokens, 0);
  const shares: (Part & { tokens?: number })[] =
    tokens && tokenParts
      ? tokenParts.map((p) => ({ ...p, value: end * (p.tokens / tokens) }))
      : parts.filter((p) => p.value !== null && Number.isFinite(p.value) && p.value > 0);
  const sum = shares.reduce((n, p) => n + p.value!, 0);
  const fits = sum <= end + 1e-6;
  const left = fits ? Math.max(0, end - sum) : end;
  const meter = !!label && known;
  return (
    <span
      className={"aq-track " + (known ? tone : "aq-missing")}
      role={meter ? "meter" : undefined}
      aria-hidden={meter ? undefined : true}
      aria-label={meter ? label : undefined}
      aria-valuemin={meter ? 0 : undefined}
      aria-valuemax={meter ? 100 : undefined}
      aria-valuenow={meter ? current : undefined}
      aria-valuetext={meter ? percent(current) + (caption ? " · " + caption : "") : undefined}
    >
      {known && (
        <span className="aq-fill">
          {fits &&
            shares.map((p, i) => (
              <i
                key={i}
                className={
                  p.person ? personClass(p.person.color) : p.app === "Hermes" ? "aq-source-2" : "aq-me"
                }
                title={
                  (p.app ?? p.person?.name ?? selfName) +
                  (p.tokens != null ? " · " + count(p.tokens) + " tokens" : " " + percent(p.value, true))
                }
                style={{ width: p.value + "%", background: extraColor(p.person?.color) }}
              />
            ))}
          {left > 1e-6 && (
            <i
              className={fits && attributed ? "aq-rest" : "aq-unknown"}
              style={{ width: +left.toFixed(6) + "%" }}
            />
          )}
          {current > end && (
            <i
              className="aq-unknown"
              style={{ width: current - end + "%" }}
              title="Since the last shared reading"
            />
          )}
        </span>
      )}
      {known && cap != null && cap > 0 && cap < 100 && (
        <i aria-hidden="true" className="aq-mark" style={{ left: bounded(cap) + "%" }} />
      )}
    </span>
  );
}

function SharedUsage({ w, folded, byTokens }: { w: CompactWindow; folded: boolean; byTokens: boolean }) {
  const plan = w.source !== "budget" && w.total != null;
  const separate = (plan && separateHermes(w.me, w.apps)) || undefined;
  const item = (
    key: string,
    color: string | number,
    name: string,
    used: number | null,
    cap?: number,
    tokens?: number,
  ) => (
    <span key={key} title={tokens == null ? undefined : count(tokens) + " tokens"}>
      <ColorDot color={color} />
      <span className="clip">{name}</span>
      <strong>
        {(used == null || byTokens) && tokens != null
          ? shortCount(tokens) + " tok"
          : w.modelEstimate || separate || key === "hermes"
            ? portionPercent(used, true)
            : percent(used, true)}
        {byTokens && tokens != null && !folded && used != null && (
          <span> · {portionPercent(used, true)}</span>
        )}
        {!folded && cap != null && (
          <span>
            {used == null && tokens != null ? " · cap " : " of "}
            {percent(cap)}
          </span>
        )}
      </strong>
    </span>
  );
  return (
    <span className={"aq-people" + (folded ? " aq-folded" : "")}>
      {plan &&
        item(
          "me",
          "aq-me",
          (w.selfName ?? "Me") +
            (byTokens && folded
              ? ""
              : w.assumedAstra
                ? " · Astra assumed"
                : w.localEstimate != null && !w.savedAt
                  ? " (local)"
                  : ""),
          separate?.local ?? w.me,
          separate ? undefined : w.cap,
          w.memberTokens ?? w.tokens,
        )}
      {!folded && plan && !separate && <AppList apps={w.apps} me={w.me} />}
      {(separate || (w.hermesTokens != null && (byTokens || (!folded && w.apps?.hermes == null)))) &&
        item(
          "hermes",
          "aq-source-2",
          "Hermes",
          separate?.hermes ?? w.hermesEstimate ?? null,
          undefined,
          w.hermesTokens,
        )}
      {(!folded || separate || w.modelEstimate || byTokens) &&
        w.peers?.map((p, i) =>
          item(
            "peer" + i,
            p.color,
            p.name + (p.assumedAstra && (!byTokens || !folded) ? " · Astra assumed" : ""),
            p.used,
            separate ? undefined : p.cap,
            p.tokens,
          ),
        )}
      {plan && !byTokens && w.others != null && item("rest", "aq-rest", "Others", w.others)}
    </span>
  );
}

type GridProps = {
  windows: readonly Row[];
  now: number;
  onSelect: (id: string) => void;
  folded?: boolean;
};
export function UsageGrid({ windows, now, onSelect, folded = false }: GridProps) {
  const [focus, highlight] = useState<string>();
  const current = priority(windows, now) ?? windows[0];
  const visible = folded && current ? [current] : windows;
  const nearest = visible
    .filter((w) => w.end && w.end > now && !old(w, now) && !w.approximateStart && !isLocalMonth(w))
    .sort((a, b) => a.end! - b.end!)[0];
  const reset = visible.find((w) => w.id === focus) ?? nearest ?? (folded ? current : undefined);
  if (!windows.length) return <small>No plans</small>;
  return (
    <div className="aq-grid" role="group" aria-label="Plans and periods">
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
              const same = i > 0 && periodName(g.rows[i - 1]).family === family;
              const stale = old(w, now) && !savedTime(w, now);
              const status = syncLabel(w, now);
              const value = expired(w, now) || stale ? null : planTotal(w);
              const tone =
                w.blocked || (value != null && value >= 100)
                  ? "danger"
                  : w.warning || (value != null && value >= 85)
                    ? "warn"
                    : "good";
              const detail = description(w, now);
              const plan = w.source !== "budget" && value != null;
              const shared = "me" in w && w.shared && !stale && (plan || (!folded && !!w.peers?.length));
              const bar = barBreakdown(w, now, "me" in w ? w : { me: amount(w), apps: w.apps });
              const selfName = "selfName" in w ? w.selfName : undefined;
              const byTokens = !!bar.tokenParts;
              const shares = bar.tokenParts
                ? [
                    bar.caption,
                    ...bar.tokenParts.map(
                      (p) =>
                        (p.person?.name ?? p.app ?? selfName ?? "Me") + " " + count(p.tokens) + " tokens",
                    ),
                  ]
                : shared
                  ? [
                      ...(!folded && w.apps && plan
                        ? myParts(w.me, w.apps).flatMap((r) =>
                            r.app ? [r.app + " " + percent(r.value, true)] : [],
                          )
                        : []),
                      ...(folded ? [] : (w.peers ?? [])).map(
                        (p) =>
                          p.name +
                          " " +
                          (p.used == null && p.tokens != null
                            ? count(p.tokens) + " tokens"
                            : percent(p.used, true)),
                      ),
                      ...(!folded && w.hermesTokens != null && w.apps?.hermes == null
                        ? [
                            "Hermes " +
                              (w.hermesEstimate != null
                                ? portionPercent(w.hermesEstimate, true) + " · "
                                : "") +
                              count(w.hermesTokens) +
                              " tokens",
                          ]
                        : []),
                      ...(plan ? ["Others " + percent(w.others, true)] : []),
                    ]
                  : [];
              return (
                <button
                  type="button"
                  key={w.id}
                  title={summary(w, now, g.hint)}
                  aria-label={[...(g.hint ? [g.hint] : []), detail, ...shares].join(" · ")}
                  className={"aq-line" + (stale ? " aq-old" : shared ? " aq-shared" : "")}
                  onClick={() => onSelect(w.id)}
                  onMouseEnter={() => highlight(w.id)}
                  onMouseLeave={() => highlight(undefined)}
                  onFocus={() => highlight(w.id)}
                  onBlur={() => highlight(undefined)}
                >
                  <span className={"aq-name" + (hasFamily ? " aq-sub" : "")}>
                    {(!same || shared) && (
                      <span className="clip">
                        {family || g.name}
                        {!hasFamily && g.hint && " · " + g.hint}
                      </span>
                    )}
                    {w.blocked && (
                      <b aria-hidden="true" className="danger">
                        {action(w) === "reject" ? "⊘" : "Ⅱ"}
                      </b>
                    )}
                    {stale && (
                      <b className="warn" aria-hidden="true">
                        !
                      </b>
                    )}
                  </span>
                  <span className="aq-period clip">{period}</span>
                  <UsageBar
                    selfName={selfName}
                    total={value == null ? null : w.total}
                    latestTotal={"latestTotal" in w ? w.latestTotal : undefined}
                    {...bar}
                    attributed={"others" in w && w.others !== null}
                    cap={w.source === "budget" ? null : (w.invitedCap ?? w.cap)}
                    tone={tone}
                  />
                  <span className={"aq-value " + (tone === "good" ? "" : tone)}>{percent(value)}</span>
                  <span className="aq-time">
                    {w.approximateStart || isLocalMonth(w) ? "—" : remaining(w.end, now)}
                  </span>
                  {byTokens && (
                    <span className="aq-stamp">
                      {bar.caption}
                      {!folded && partial(w) && " · Partial"}
                    </span>
                  )}
                  {shared && <SharedUsage w={w} folded={folded} byTokens={byTokens} />}
                  {!byTokens && !folded && w.tokens > 0 && (!shared || w.me != null) && (
                    <span className="aq-stamp">
                      {shortCount(w.tokens)} tokens
                      {w.invitedCap != null && " · Hub cap " + percent(w.invitedCap)}
                      {partial(w) && " · Partial"}
                    </span>
                  )}
                  {status && <span className="aq-stamp">{status}</span>}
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
            <span className={visible.length === 1 ? "aq-repeat" : ""}>
              {periodName(reset).family || providerName(reset.provider)} {periodName(reset).period} ·{" "}
            </span>
            {new Date(reset.end).toDateString() === new Date(now).toDateString()
              ? clock(reset.end)
              : dateTime(reset.end)}
          </span>
        ) : (
          <span>{reset && expired(reset, now) ? "Reset ↻" : "Reset —"}</span>
        )}
        <Info label="Reading the bars">
          The whole bar is the subscription. Green is me, each person has their own color, grey is the rest
          and the tick is my quota. Lime green shows usage without a breakdown. When marked “Colors by
          reported tokens”, colors show the mix of recorded tokens. Their cost can vary by model.
          <small>≈ Estimate · — No reading · ! Stale</small>
        </Info>
      </div>
    </div>
  );
}

const icons = {
  refresh: "M20 4v6h-6M4 20v-6h6M5 9a8 8 0 0 1 14-2l1 3M4 14l1 3a8 8 0 0 0 14-2",
  open: "M6 18 18 6M7 6h11v11",
  up: "m6 15 6-6 6 6",
  down: "m6 9 6 6 6-6",
  usage: "M4 19V9m6 10V4m6 15v-7m5 7H2",
  settings: "M3 7h4m4 0h10M3 17h10m4 0h4M7 5h4v4H7zM13 15h4v4h-4z",
  hub: "M5 17a4.5 4.5 0 0 1 0-9 7 7 0 0 1 13.5 1 4 4 0 1 1 .5 8H5Z",
  quotas: "M3 17a10 10 0 1 1 18 0H3Zm9-4 4-5m-4 6v-1",
  people:
    "M15 20v-1a5 5 0 0 0-5-5H7a5 5 0 0 0-5 5v1M12 7a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0Zm4-3a3.5 3.5 0 0 1 0 7m2 3a5 5 0 0 1 4 5v1",
  agent: "M5 6h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2Zm7 0V3m-4 8v3m8-3v3",
  display: "M4 4h16a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1Zm8 13v3m-4 0h8M9 4v13",
  clock: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM12 7v5l3 2",
  plus: "M5 12h14M12 5v14",
};
export function IconButton({
  icon,
  label,
  run,
  busy,
  disabled,
  expanded,
}: {
  icon: keyof typeof icons;
  label: string;
  run: () => void;
  busy?: boolean;
  disabled?: boolean;
  expanded?: boolean;
}) {
  return (
    <button
      type="button"
      className={"aq-icon aq-" + icon}
      title={label}
      aria-label={label}
      aria-expanded={expanded}
      aria-busy={busy}
      disabled={busy || disabled}
      onClick={run}
    >
      <Glyph icon={icon} />
    </button>
  );
}

export function Glyph({ icon }: { icon: keyof typeof icons }) {
  return (
    <svg
      className="qs-glyph"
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
  );
}
type MiniProps = {
  data: CompactSnapshot;
  open: (id?: string) => void;
  title?: string;
  openSettings?: () => void;
  refresh?: () => Promise<void>;
  failed?: boolean;
  initialFold?: boolean;
  saveFold?: (folded: boolean) => void;
};
export function Mini({
  data,
  open,
  title = "Quotas",
  openSettings,
  refresh,
  failed,
  initialFold = false,
  saveFold,
}: MiniProps) {
  const [folded, fold] = useState(initialFold);
  const focus = priority(data.windows, data.now);
  const [updating, update] = useState(false);
  const [retryAt, setRetryAt] = useState<number>();
  const retry = retryAt === data.now;
  async function reload() {
    if (updating || !refresh) return;
    update(true);
    setRetryAt(undefined);
    try {
      await refresh();
    } catch {
      setRetryAt(data.now);
    } finally {
      update(false);
    }
  }
  return (
    <div className="aq-mini">
      <div className="aq-head">
        <Glyph icon="quotas" />
        <strong title="Quota Share">{title}</strong>
        {focus?.blocked && (
          <span className="danger">{action(focus) === "reject" ? "Blocked" : "Paused"}</span>
        )}
        <span className="aq-spacer" />

        {refresh && <IconButton icon="refresh" label="Refresh" busy={updating} run={reload} />}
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
      {retry && (
        <small className="warn" role="alert">
          Refresh failed
        </small>
      )}
      {!failed && data.hubIssue ? (
        <button
          type="button"
          className="link"
          onClick={data.hubIssue === "view" && openSettings ? openSettings : () => open()}
        >
          {data.hubIssue === "view"
            ? "View only · Manage sharing"
            : data.hubIssue === "offline"
              ? "Hub unavailable · Check"
              : "Hub sync issue · Check"}
        </button>
      ) : (
        (failed || data.attention) && (
          <div role="status" className="warn">
            Waiting for sync
          </div>
        )
      )}
      {!data.windows.length && data.hasHidden ? (
        <button type="button" className="link" onClick={openSettings ?? (() => open())}>
          Manage subscriptions
        </button>
      ) : (
        <UsageGrid windows={data.windows} now={data.now} onSelect={open} folded={folded} />
      )}
      {!folded && !!data.guests?.length && (
        <div className="aq-guests">
          <small>Hermes · 7d · Separate</small>
          {data.guests.map((g, i) => (
            <button
              type="button"
              className="aq-brief"
              key={i}
              onClick={() => open()}
              title={g.name + " · " + count(g.tokens) + " tokens"}
            >
              <span className="clip">
                <i className="qs-dot" style={{ background: guestColor(g.hue) }} />
                {g.name}
              </span>
              <small>{g.requests ? shortCount(g.tokens) + " tok" : "Waiting"}</small>
            </button>
          ))}
        </div>
      )}
      {!folded &&
        focus &&
        (!focus.shared || focus.source === "budget" || focus.total == null) &&
        amount(focus) != null &&
        !old(focus, data.now) && (
          <button type="button" className="aq-brief" onClick={() => open(focus.id)}>
            <span className="clip">
              My {periodName(focus).family || providerName(focus.provider)} {periodName(focus).period}
              {focus.source === "budget" && " budget"}
            </span>
            <strong className={focus.blocked ? "danger" : ""}>
              {own(focus)} of {percent(focus.cap)}
            </strong>
          </button>
        )}
    </div>
  );
}
