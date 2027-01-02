import { useState } from "react";
import type { AppShares, CompactSnapshot, CompactWindow, Person, QuotaWindow } from "../types.js";
import { matchesApps, overMeterNotice, planComponents, separateHermes } from "../distribution.js";
export { planComponents, separateHermes } from "../distribution.js";
import { dateTime, percent, portionPercent, ratio } from "./format.js";
import { agentStatus } from "./presence.js";

type Row = CompactWindow | QuotaWindow;
type Group<T> = { id: string; name: string; rows: T[]; hint?: string };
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
export function grouped<T extends Row>(windows: readonly T[]) {
  const groups = new Map<string, Group<T>>();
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
    const families = new Map<string, T[]>();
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
const savedTime = (w: CompactWindow, now: number) => (!expired(w, now) ? w.savedAt : undefined);
export const planTotal = (w: Row) => w.latestTotal ?? w.total;
export function readingStatus(w: Row, now: number, missing: boolean, lastChecked?: number) {
  if (expired(w, now)) return "Waiting for reset";
  if (old(w, now)) return "Provider reading out of date · " + dateTime(w.asOf);
  if (w.source === "budget" || w.total === 0) return;
  const checked = w.asOf && w.asOf !== lastChecked ? " · Checked " + clock(w.asOf) : "";
  if (w.activityEstimate) {
    const { observed, proxy } = w.activityEstimate;
    return (observed > 0 ? "Activity + meter changes" : "Activity estimate") +
      (proxy ? " · model average" : "") + checked;
  }
  if (w.modelEstimate) {
    if ("others" in w && w.others == null) return;
    return "Local model estimates" + checked;
  }
  if (w.partialLocal) return "Local estimate" + checked;
  if (!missing) return;
  if (w.split === "incompatible") return "Check plan settings";
  if (w.total == null) return "No provider reading";
  if (w.incomplete) return "Gaps in local usage" + checked;
  if (w.split === "waiting") {
    const hasReports =
      "peers" in w
        ? w.peers?.some((p) => p.reported)
        : "members" in w && w.members.some((m) => m.lastSeen != null);
    if (hasReports) return;
    return "No matching usage reports" + checked;
  }
  return "Usage split unavailable" + checked;
}
const delayedLabel = "Reports delayed";
function syncLabel(w: CompactWindow, now: number) {
  if (expired(w, now)) return "Waiting for reset";
  if (savedTime(w, now) || w.normalized) return;
  if (w.tokenReportState === "delayed" && !old(w, now)) return delayedLabel;
  if (!w.activityEstimate && w.shared && !old(w, now) && w.me != null && w.peers?.some((p) => p.used != null)) return;
  return readingStatus(w, now, w.shared && w.me == null);
}
export const savedTitle = (at: number) => "Saved · " + dateTime(at);
function savedAge(at: number, now: number) {
  const minutes = Math.floor((now - at) / 60000);
  if (minutes < 1) return "<1m ago";
  if (minutes < 60) return minutes + "m ago";
  return minutes < 1440 ? Math.floor(minutes / 60) + "h ago" : Math.floor(minutes / 1440) + "d ago";
}
export function SavedMark({ at, value }: { at: number; value?: string }) {
  const label = value ? savedTitle(at) + " · " + value : savedTitle(at);
  return (
    <span className="aq-saved" role="img" title={label} aria-label={label}>
      <Glyph icon="clock" />
    </span>
  );
}
const amount = (w: Row) =>
  "me" in w && w.shared && w.source !== "budget"
    ? w.me
    : (w.localEstimate ?? (w.source === "unknown" && !(w.shared && w.personalUsed) ? null : w.personalUsed));
const ownRatio = (w: Row) => ratio(amount(w), w.cap);
const own = (w: Row) => percent(amount(w), w.source !== "budget");
const goal = (w: CompactWindow) =>
  w.source === "budget"
    ? w.budgetWeighted
      ? "weighted budget"
      : "token budget"
    : "plan";
// BB already prefixes the rail tooltip with the panel title. Keep hover
// text small, with the full reading available to screen readers and in Details.
function summary(w: CompactWindow, now: number, hint?: string) {
  const { family, period } = periodName(w);
  const name = [family || providerName(w.provider), hint, period].filter(Boolean).join(" ");
  const label = name.length > 25 ? name.slice(0, 24) + "…" : name;
  const state = w.blocked ? (w.action === "reject" ? "Blocked" : "Paused") : "";
  const parts = [label, state];
  if (expired(w, now) || old(w, now)) parts.push("Stale");
  else {
    if (amount(w) != null)
      parts.push(
        (w.source === "budget" ? "Budget " : w.apps?.hermes != null ? "Incl. Hermes " : "Mine ") + own(w),
      );
    if (w.total != null) parts.push("Plan " + percent(planTotal(w)));
  }
  const at = savedTime(w, now);
  if (at) parts.push(savedTitle(at));
  return parts.filter(Boolean).join(" · ");
}
function description(w: CompactWindow, now: number, reset: string, status?: string) {
  const at = savedTime(w, now);
  const showUsage = !old(w, now) || !!at;
  return [
    providerName(w.provider) + " · " + w.label,
    w.blocked ? (w.action === "reject" ? "Blocked" : "Paused") : w.warning ? "Near cap" : "",
    w.total == null ? "No provider reading" : showUsage && "Plan " + percent(planTotal(w)),
    showUsage && amount(w) != null && "Mine " + own(w) + " of " + goal(w),
    reset,
    at ? savedTitle(at) : status,
    old(w, now) && "Stale",
    (w.localEstimate != null || w.estimated || w.partial) && "Estimated usage",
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
function badgeNumber(value: number) {
  if (value >= 999.5) return "999+";
  if (value > 0 && value < 1) return "<1";
  if (value >= 99.5 && value < 100) return "<100";
  return String(Math.round(value));
}

export function badge(data: CompactSnapshot) {
  const w = priority(data.windows, data.now);
  if (!w) return null;
  const mine = amount(w);
  const known = mine != null;
  const value = mine ?? planTotal(w);
  if (!value && !w.blocked && !w.warning && !data.paused && !data.attention) return null;
  const critical = !!data.paused || w.blocked;
  const warn = !!(
    w.savedAt || w.partial || w.warning ||
    old(w, data.now) || data.attention || (planTotal(w) ?? 0) >= 90
  );
  const text =
    old(w, data.now) || value == null
      ? "!"
      : (known && w.source !== "budget" ? "≈" : "") + badgeNumber(value) + "%";
  const hint = grouped(data.windows).find((g) => g.id === w.subscription)?.hint;
  const label = summary(w, data.now, hint);
  return {
    text,
    label,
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
export type Part = {
  value: number | null;
  app?: string;
  person?: Pick<Person, "name" | "color">;
};
export const guestColor = (hue: number) => "hsl(" + hue + " 78% 57%)";
const appRows = (apps: AppShares) => [
  { app: "BB", value: apps.bb },
  { app: "App / CLI", value: apps.desktop },
  ...(apps.hermes == null ? [] : [{ app: "Hermes", value: apps.hermes }]),
];

export function AppList({ me, apps, compact }: { me: number | null; apps?: AppShares; compact?: boolean }) {
  if (!apps || me == null || !matchesApps(me, apps)) return null;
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
            <b>{percent(value, !compact)}</b>
          </span>
        ))}
      </span>
    </span>
  );
}

const meterTolerance = (total: number) => (total > 0 && Number.isInteger(total) ? 0.5 : 1e-6);

// All surfaces use the same plan percentages. Activity counters never
// replace member prices, even if a sync arrives between provider polls.
function barParts({ me, apps, hermesEstimate, peers = [] }:
  Pick<CompactWindow, "me" | "apps" | "hermesEstimate" | "peers">): Part[] {
  const { local, hermes } = planComponents(me, apps, hermesEstimate);
  const mine = hermes != null
    ? [{ value: local }, { app: "Hermes", value: hermes }]
    : [{ value: me }];
  return [...mine, ...peers.map((p) => ({ value: p.used, person: p }))];
}

// The legend and the bar must use the same visible shares, including when
// we keep a saved breakdown but the provider has since reported more usage.
export function planBar({
  total,
  latestTotal,
  parts = [],
  selfName = "Me",
  attributed = false,
  precise = false,
}: {
  total: number | null;
  latestTotal?: number;
  parts?: Part[];
  selfName?: string;
  attributed?: boolean;
  precise?: boolean;
}) {
  const known = total !== null && Number.isFinite(total);
  const end = known ? bounded(total) : 0;
  const current = known && latestTotal != null && latestTotal > end ? bounded(latestTotal) : end;
  const share = (value: number) => (precise ? portionPercent : percent)(value, true);
  const shares = parts.flatMap((p) => {
    if (p.value == null || !Number.isFinite(p.value) || p.value <= 0) return [];
    return [{
      color: p.person?.color ?? (p.app === "Hermes" ? "aq-source-2" : "aq-me"),
      title: (p.app ?? p.person?.name ?? selfName) + " " + share(p.value),
      width: p.value,
    }];
  });
  const sum = shares.reduce((n, p) => n + p.width, 0);
  const fits = sum <= end + meterTolerance(end);
  const scale = sum > end ? end / sum : 1;
  const left = fits ? Math.max(0, end - sum) : end;
  const others = attributed && fits ? left : 0;
  const unassigned = left - others + (current - end);
  return {
    current: known ? current : null,
    shares: fits ? shares : [],
    scale,
    others: others > 1e-6 ? others : 0,
    unassigned: unassigned > 1e-6 ? unassigned : 0,
    share,
  };
}

// Both surfaces use the same total, allocation and rounding for a reading.
export function readingBar(
  reading: Pick<CompactWindow,
    "source" | "modelEstimate" | "me" | "apps" | "hermesEstimate" | "peers" |
    "total" | "latestTotal" | "selfName" | "others" | "normalized">,
  hidden: boolean,
) {
  const parts = reading.source === "budget" ? [] : barParts(reading);
  return planBar({
    total: hidden ? null : reading.total,
    latestTotal: reading.latestTotal,
    selfName: reading.selfName,
    parts,
    attributed: reading.others != null,
    precise: !reading.normalized && (reading.modelEstimate || parts.some((p) => p.app === "Hermes")),
  });
}

export function UsageBar({
  bar,
  cap,
  tone = "good",
  label,
}: {
  bar: ReturnType<typeof planBar>;
  cap: number | null;
  tone?: string;
  label?: string;
}) {
  const { current, shares, scale, others, unassigned, share } = bar;
  const known = current != null;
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
      aria-valuetext={meter ? percent(current) : undefined}
    >
      {known && (
        <span className="aq-fill">
          {shares.map((p, i) => (
            <i
              key={i}
              className={typeof p.color === "number" ? personClass(p.color) : p.color}
              title={p.title}
              style={{
                width: p.width * scale + "%",
                background: typeof p.color === "number" ? extraColor(p.color) : undefined,
              }}
            />
          ))}
          {others > 0 && (
            <i
              className="aq-rest"
              style={{ width: +others.toFixed(6) + "%" }}
              title={"Others " + share(others)}
            />
          )}
          {unassigned > 0 && (
            <i
              className="aq-unknown"
              style={{ width: +unassigned.toFixed(6) + "%" }}
              title={"Unassigned " + share(unassigned)}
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

const waiting = (cap?: number) => (cap == null ? "Waiting" : "Waiting · cap " + percent(cap));

export function HermesPreview({ value, at, byPlan, conflict }: {
  value: number; at?: number; byPlan?: boolean; conflict?: boolean;
}) {
  return (
    <span className="aq-stamp" title="Excluded from the bar and quota controls.">
      Hermes <strong>{portionPercent(value, true)}</strong> · separate estimate
      {at != null && <> · as of {clock(at)} <SavedMark at={at} /></>}
      {byPlan && " · assumed plan rate"}
      {conflict && <strong className="warn"> · Estimates exceed plan usage</strong>}
    </span>
  );
}

function planLegend(w: CompactWindow, now: number, bar: ReturnType<typeof planBar>) {
  const { local, hermes } = planComponents(w.me, w.apps, w.hermesEstimate);
  const { previous } = w;
  const self = w.selfName ?? "Me";
  const { share, unassigned } = bar;
  const item = (
    color: string | number,
    name: string,
    used: number | null,
    previousUsed?: number,
    status?: string,
    seat?: { cap?: number; previousAt?: number; hint?: string },
  ) => {
    const savedAt = used == null && previousUsed != null ? seat?.previousAt ?? previous?.at : undefined;
    const value = used != null
      ? share(used)
      : savedAt && previousUsed != null
        ? share(previousUsed) + (status ? " · " + status : "")
        : status ?? (seat && (seat.cap == null ? "—" : "— · cap " + percent(seat.cap)));
    return value ? [{ color, name, value, savedAt, hint: seat?.hint }] : [];
  };
  // A missing meter prevents attribution, but not an in-period dated
  // label for a seat whose previous percentage is still usable.
  const datedOnly = !savedTime(w, now) && (w.total == null || old(w, now));
  const own = { cap: w.invitedCap ?? w.cap, hint: w.selfHint };
  const peers = (w.peers ?? []).flatMap((p) =>
    item(
      p.color,
      p.name,
      datedOnly || p.newActivity ? null : p.used,
      p.newActivity ? undefined : p.previousUsed,
      p.newActivity
        ? "New activity" + (p.cap == null ? "" : " · cap " + percent(p.cap))
        : p.reported ? undefined : waiting(p.cap),
      p,
    ),
  );
  if (datedOnly) {
    return [
      ...item("aq-me", self, null, previous?.me, undefined, own),
      ...item("aq-source-2", "Hermes", null, previous?.hermes),
      ...peers,
    ];
  }
  const plan = w.source !== "budget" && w.total != null;
  return [
    ...(plan ? item("aq-me", self,
      local, previous?.me, undefined, own) : []),
    ...item("aq-source-2", "Hermes", hermes, previous?.hermes),
    ...peers,
    ...(plan && w.others != null ? item("aq-rest", "Others", w.others) : []),
    ...(unassigned > 0 ? item("aq-unknown", "Unassigned", unassigned) : []),
  ];
}

type GridProps = {
  windows: readonly CompactWindow[];
  now: number;
  onSelect: (id: string) => void;
};
export function UsageGrid({ windows, now, onSelect }: GridProps) {
  if (!windows.length) return <small>No plans</small>;
  return (
    <div className="aq-grid" role="group" aria-label="Plans and periods">
      {grouped(windows).map((g) => {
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
              const savedAt = savedTime(w, now);
              const stale = old(w, now) && !savedAt;
              const status = syncLabel(w, now);
              const value = expired(w, now) || stale ? null : planTotal(w);
              const tone =
                w.blocked || (value != null && value >= 100)
                  ? "danger"
                  : w.warning || (value != null && value >= 85)
                    ? "warn"
                    : "good";
              const plan = w.source !== "budget" && value != null;
              const shared = w.shared && !expired(w, now) &&
                (w.source !== "budget" || !!w.previous || (!stale && !!w.peers?.length));
              const reset = isLocalMonth(w) ? "UTC month ends " + dateTime(w.end)
                : w.end && w.end > now && !w.approximateStart ? "Reset · " + dateTime(w.end) : "";
              const detail = description(w, now, reset, status);
              const normalized = w.normalized;
              const bar = readingBar(w, value == null);
              // A stale meter hides usage, but a missing report and the
              // member's assigned cap are independent of the meter.
              const legend = shared
                ? planLegend(w, now, bar)
                : w.shared && !expired(w, now)
                  ? (w.peers ?? [])
                      .filter((p) => !p.reported && p.used == null && !p.newActivity)
                      .map((p) => ({ color: p.color, name: p.name, value: waiting(p.cap), savedAt: undefined, hint: p.hint }))
                  : [];
              const firstAt = legend[0]?.savedAt;
              const commonAt = savedAt ?? (firstAt && legend.every(p => p.savedAt === firstAt || p.color === "aq-unknown")
                ? firstAt : undefined);
              const preview = shared && !stale && !savedAt ? w.partialHermes : undefined;
              const shares = legend.map((p) =>
                p.name + (p.savedAt ? " · " + savedTitle(p.savedAt) + " · " : " ") + p.value,
              );
              const previewAt = shared ? w.partialHermesAt : undefined;
              const previewHint = preview == null ? undefined : [
                "Hermes " + portionPercent(preview, true),
                "separate estimate outside the bar",
                previewAt != null && savedTitle(previewAt),
                w.hermesByPlan && "assumed plan rate",
                w.hermesConflict && "Estimates exceed plan usage",
              ].filter(Boolean).join(" · ");
              if (previewHint) shares.push(previewHint);
              return (
                <button
                  type="button"
                  key={w.id}
                  title={summary(w, now, g.hint) + (shared && !stale && w.overMeter ? " · " + overMeterNotice : "")}
                  aria-label={[...(g.hint ? [g.hint] : []), detail, ...shares].join(" · ")}
                  className={"aq-line" + (stale ? " aq-old" : shared ? " aq-shared" : "")}
                  onClick={() => onSelect(w.id)}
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
                        {w.action === "reject" ? "⊘" : "Ⅱ"}
                      </b>
                    )}
                    {(stale || status === delayedLabel || w.split === "incompatible") && (
                      <b className="warn" aria-hidden="true" title={status}>
                        !
                      </b>
                    )}
                  </span>
                  <span className="aq-period clip">
                    {period}
                    {savedAt && <SavedMark at={savedAt} />}
                  </span>
                  <UsageBar
                    bar={bar}
                    cap={w.source === "budget" ? null : (w.invitedCap ?? w.cap)}
                    tone={tone}
                  />
                  <span className={"aq-value " + (tone === "good" ? "" : tone)}>{percent(value)}</span>
                  <span className="aq-time" title={reset || undefined}>
                    {w.approximateStart || isLocalMonth(w) ? "—" : remaining(w.end, now)}
                  </span>
                  {(legend.length > 0 || preview != null) && (
                    <span className="aq-people">
                      {legend.map(({ color, name, value, savedAt, hint }, i) => (
                        <span key={i} className={value.startsWith("—") ? "qs-no-estimate" : undefined}
                          title={[savedAt && savedTitle(savedAt), hint ?? (value.startsWith("—")
                            ? "No current usage estimate" : savedAt ? undefined : name + " " + value)]
                            .filter(Boolean).join(" · ") || undefined}>
                          <ColorDot color={color} />
                          <span className="clip">{name}</span>
                          <strong>
                            {/* Keep the estimate marker in accessible labels and hover text. */}
                            {(!savedAt || !normalized) && value.replace(/^≈/, "")}
                            {savedAt && <SavedMark at={savedAt} value={normalized ? value : undefined} />}
                            {savedAt && !normalized && !commonAt && <span> {savedAge(savedAt, now)}</span>}
                          </strong>
                        </span>
                      ))}
                      {commonAt && <small title={savedTitle(commonAt)}>{savedAge(commonAt, now)}</small>}
                      {preview != null && (
                        <span className="qs-no-estimate" title={previewHint}>
                          <ColorDot color="aq-source-2" />
                          Hermes
                          <strong>{portionPercent(preview, false)}{previewAt != null && <SavedMark at={previewAt} />}</strong>
                          {w.hermesConflict && <b className="warn" aria-hidden="true">!</b>}
                        </span>
                      )}
                      {shared && plan && !separateHermes(w.me, w.apps) && (
                        <AppList apps={w.apps} me={w.me} compact />
                      )}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        );
      })}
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
}: {
  icon: keyof typeof icons;
  label: string;
  run: () => void;
  busy?: boolean;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      className={"aq-icon aq-" + icon}
      title={label}
      aria-label={label}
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
  openSettings?: () => void;
  refresh?: () => Promise<void>;
  failed?: boolean;
};
export function Mini({
  data,
  open,
  openSettings,
  refresh,
  failed,
}: MiniProps) {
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
        <strong title="Quota Share">Quotas</strong>
        {focus?.blocked && (
          <span className="danger">{focus.action === "reject" ? "Blocked" : "Paused"}</span>
        )}
        <span className="aq-spacer" />

        {refresh && <IconButton icon="refresh" label="Refresh" busy={updating} run={reload} />}
        <IconButton icon="open" label="Open" run={() => open(focus?.id)} />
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
        <UsageGrid windows={data.windows} now={data.now} onSelect={open} />
      )}
      {!!data.guests?.length && (
        <div className="aq-guests">
          <small>Hermes · 7d</small>
          {data.guests.map((g, i) => {
            const status = agentStatus(
              data.now,
              !!data.guestsCurrent && !failed,
              g.lastSeen,
              g.requests,
              true,
            );
            const label = g.name + " · " + status.label;
            return (
              <button
                type="button"
                className="aq-brief"
                key={i}
                onClick={() => open()}
                title={label}
                aria-label={label}
              >
                <span className="clip">
                  <i className="qs-dot" style={{ background: guestColor(g.hue) }} />
                  {g.name}
                </span>
                <small>{status.brief}</small>
              </button>
            );
          })}
        </div>
      )}
      {focus &&
        (!focus.shared || focus.source === "budget" || focus.total == null) &&
        amount(focus) != null &&
        !old(focus, data.now) && (
          <button type="button" className="aq-brief" onClick={() => open(focus.id)}>
            <span className="clip">
              My {periodName(focus).family || providerName(focus.provider)} {periodName(focus).period}
              {focus.source === "budget" && " budget"}
            </span>
            <strong className={focus.blocked ? "danger" : ""}>{percent(amount(focus))}</strong>
          </button>
        )}
    </div>
  );
}
