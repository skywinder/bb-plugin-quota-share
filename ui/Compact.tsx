import { Info } from "./Info.js";
import { useState } from "react";
import type { AppShares, CompactSnapshot, CompactWindow, Person, QuotaWindow } from "../types.js";
import { estimateConflictLabel, recordedActivityShares } from "../distribution.js";
import { dateTime, percent, portionPercent, ratio } from "./format.js";
import { agentStatus } from "./presence.js";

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
    if (hasCounts && "me" in w) return;
    return (hasCounts ? "Plan breakdown pending" : "No matching usage reports") + checked;
  }
  return "Usage split unavailable" + checked;
}
function syncLabel(w: Row, now: number) {
  if (expired(w, now)) return "Waiting for reset";
  const at = savedTime(w, now);
  if (at) {
    const time = new Date(now).toDateString() === new Date(at).toDateString() ? clock(at) : dateTime(at);
    return (
      "Last reading · " +
      time +
      ("latestTotal" in w && w.latestTotal != null ? " · Now " + percent(w.latestTotal) : "")
    );
  }
  if (hasEstimateConflict(w, now)) return estimateConflictLabel;
  if ("tokenReportState" in w && w.tokenReportState === "delayed" && !old(w, now)) return "Reports delayed";
  return readingStatus(w, now, w.shared && "me" in w && w.me == null);
}
const hasEstimateConflict = (w: Row, now: number) =>
  "estimateConflict" in w && w.estimateConflict && !old(w, now) && !expired(w, now);
const partial = (w: Row) =>
  "partial" in w ? w.partial : w.partialLocal || w.incomplete || (!!w.mac && w.mac.status !== "ready");
const low = (w: Row) =>
  w.localEstimate != null || ("estimated" in w ? w.estimated : w.estimate?.reliable === false);
const action = (w: Row) => ("action" in w ? w.action : w.policy.action);
const amount = (w: Row) =>
  "me" in w && w.shared && w.source !== "budget"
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
function summary(w: Row, now: number, hint?: string, byActivity = false) {
  const { family, period } = periodName(w);
  const name = [family || providerName(w.provider), hint, period].filter(Boolean).join(" ");
  const label = name.length > 25 ? name.slice(0, 24) + "…" : name;
  const state = w.blocked ? (action(w) === "reject" ? "Blocked" : "Paused") : "";
  const parts = [label, state];
  if (expired(w, now) || old(w, now)) parts.push("Stale");
  else {
    if (!byActivity && amount(w) != null)
      parts.push(
        (w.source === "budget" ? "Budget " : w.apps?.hermes != null ? "Incl. Hermes " : "Mine ") + own(w),
      );
    if (w.total != null) parts.push("Plan " + percent(planTotal(w)));
  }
  if (savedTime(w, now) || hasEstimateConflict(w, now)) parts.push(syncLabel(w, now)!);
  return parts.filter(Boolean).join(" · ");
}
function description(w: Row, now: number, byActivity: boolean) {
  const showUsage = !old(w, now) || !!savedTime(w, now);
  return [
    providerName(w.provider) + " · " + w.label,
    w.blocked ? (action(w) === "reject" ? "Blocked" : "Paused") : w.warning ? "Near cap" : "",
    w.total == null ? "No provider reading" : showUsage && "Plan " + percent(planTotal(w)),
    showUsage && !byActivity && amount(w) != null && "Mine " + own(w) + " of " + goal(w),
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
function badgeNumber(value: number) {
  if (value >= 999.5) return "999+";
  if (value > 0 && value < 1) return "<1";
  if (value >= 99.5 && value < 100) return "<100";
  return String(Math.round(value));
}

export function badge(data: CompactSnapshot) {
  const w = priority(data.windows, data.now);
  if (!w) return null;
  const activity = !w.previous && !w.separateEstimates && barBreakdown(w, data.now, w).activity;
  const mine = activity ? activity.find((part) => part.color === "aq-me")?.planPoints : amount(w);
  const known = mine != null;
  const value = mine ?? planTotal(w);
  if (!value && !w.blocked && !w.warning && !data.paused && !data.attention) return null;
  const critical = !!data.paused || w.blocked;
  const warn = !!(
    w.savedAt || partial(w) || hasEstimateConflict(w, data.now) || w.warning ||
    old(w, data.now) || data.attention || (planTotal(w) ?? 0) >= 90
  );
  const text =
    old(w, data.now) || value == null
      ? "!"
      : (known && w.source !== "budget" ? "≈" : "") + badgeNumber(value) + "%";
  const hint = grouped(data.windows).find((g) => g.id === w.subscription)?.hint;
  const label = summary(w, data.now, hint, !!activity);
  return {
    text,
    label: activity && known ? label + " · Mine " + percent(mine, true) + " by activity" : label,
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

const meterTolerance = (total: number) => (total > 0 && Number.isInteger(total) ? 0.5 : 1e-6);

export function planComponents(me: number | null, apps?: AppShares, hermesEstimate?: number) {
  const linked = separateHermes(me, apps);
  if (linked) return linked;
  // The member price may be newer than both parts of a cached app split.
  if (me != null && apps && myParts(me, apps).length === 1) return { local: me, hermes: null };
  // A separately calibrated agent already counts toward its member's total.
  if (hermesEstimate != null && (me == null || me >= hermesEstimate))
    return { local: me == null ? null : me - hermesEstimate, hermes: hermesEstimate };
  return { local: me, hermes: null };
}

type ActivityPart = { name: string; color: string | number; share: number; planPoints: number };
const activityLabel = "Recorded activity";
const planByActivity = "Plan by activity";
const activityHint =
  "Estimated share of the full plan based on recorded activity. Model and cache costs vary.";

export function ActivityLegend({ activity }: { activity: ActivityPart[] }) {
  return (
    <>
      <small className="aq-stamp">{activityLabel}</small>
      <span className="qs-stats qs-activity" role="group" aria-label={activityLabel}>
        {activity.map(({ name, color, share }, i) => (
          <span key={i}>
            <ColorDot color={color} />
            <span className="clip">{name}</span> <strong>{percent(share)}</strong>
          </span>
        ))}
      </span>
    </>
  );
}

type BarReading = Pick<
  CompactWindow,
  | "me"
  | "selfName"
  | "peers"
  | "apps"
  | "savedAt"
  | "memberTokens"
  | "hermesTokens"
  | "hermesEstimate"
  | "tokenReportState"
  | "estimateConflict"
>;
export function barBreakdown(
  w: Row,
  now: number,
  reading: BarReading,
): {
  parts: Part[];
  activity?: ActivityPart[];
  attributionUnavailable?: boolean;
} {
  const { me, peers = [], apps, savedAt, memberTokens: local = w.tokens, hermesTokens: hermes } = reading;
  const plan = planComponents(me, apps, reading.hermesEstimate);
  const mine =
    plan.hermes != null && !apps
      ? [{ value: plan.local }, { app: "Hermes", value: plan.hermes }]
      : myParts(me, apps);
  const parts = w.source === "budget" ? [] : [...mine, ...peers.map((p) => ({ value: p.used, person: p }))];
  const fallback = reading.estimateConflict ? { parts: [], attributionUnavailable: true } : { parts };
  if (
    !w.shared ||
    reading.tokenReportState != null ||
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
    w.total == null ||
    w.total <= 0 ||
    w.total > 100
  )
    return fallback;

  // Activity determines the segments within the provider's total.
  // The caller labels these either as activity shares or as plan estimates.
  const sum = parts.reduce((n, p) => n + (p.value ?? 0), 0);
  const missing =
    (local > 0 && plan.local == null) ||
    (hermes && plan.hermes == null && (me == null || !apps)) ||
    peers.some((p) => p.tokens && p.used == null);
  if (!reading.estimateConflict && !missing && sum <= w.total + meterTolerance(w.total)) return { parts };
  const shares = recordedActivityShares([local, hermes ?? 0, ...peers.map((p) => p.tokens ?? 0)]);
  if (!shares) return fallback;
  const people = [
    { name: reading.selfName ?? "Me", color: "aq-me" },
    { name: "Hermes", color: "aq-source-2" },
    ...peers,
  ];
  const total = w.total;
  const activity = shares.flatMap((share, i) =>
    share == null
      ? []
      : [{ name: people[i].name, color: people[i].color, share, planPoints: total * (share / 100) }],
  );
  return { parts, activity };
}

export function UsageBar({
  total,
  latestTotal,
  parts = [],
  activity,
  activityUnit = "activity",
  attributionUnavailable = false,
  selfName = "Me",
  attributed = false,
  cap,
  tone = "good",
  label,
}: {
  total: number | null;
  latestTotal?: number;
  parts?: Part[];
  activity?: ActivityPart[];
  activityUnit?: "plan" | "activity";
  attributionUnavailable?: boolean;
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
  const shares = activity
    ? activity.map(({ name, color, share, planPoints }) => ({
        color,
        title:
          name +
          " " +
          (activityUnit === "plan"
            ? percent(planPoints, true) + " of plan by activity"
            : percent(share) + " of recorded activity"),
        width: planPoints,
      }))
    : parts.flatMap((p) =>
        p.value != null && Number.isFinite(p.value) && p.value > 0
          ? [
              {
                color: p.person?.color ?? (p.app === "Hermes" ? "aq-source-2" : "aq-me"),
                title: (p.app ?? p.person?.name ?? selfName) + " " + percent(p.value, true),
                width: p.value,
              },
            ]
          : [],
      );
  const sum = shares.reduce((n, p) => n + p.width, 0);
  const fits = sum <= end + meterTolerance(end);
  const scale = sum > end ? end / sum : 1;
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
      aria-valuetext={meter
        ? percent(current) + (activity
            ? " · Colors by recorded activity"
            : attributionUnavailable ? " · Usage attribution unavailable" : "")
        : undefined}
    >
      {known && (
        <span className="aq-fill">
          {fits &&
            shares.map((p, i) => (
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
          {left > 1e-6 && (
            <i
              className={attributionUnavailable ? "aq-unavailable" : fits && attributed ? "aq-rest" : "aq-unknown"}
              title={attributionUnavailable ? "Usage attribution unavailable" : undefined}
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

const waiting = (cap?: number) => (cap == null ? "Waiting" : "Waiting · cap " + percent(cap));

function planLegend(w: CompactWindow, now: number, activity?: ActivityPart[]) {
  // A single breakdown per compact row. This projection is for display
  // only and never replaces the member readings used by quota controls.
  const { local, hermes } = planComponents(w.me, w.apps, w.hermesEstimate);
  const { previous } = w;
  const previousTime = previous && (new Date(previous.at).toDateString() === new Date(now).toDateString()
    ? clock(previous.at)
    : dateTime(previous.at));
  const self = w.selfName ?? "Me";
  const share = (value: number) =>
    w.modelEstimate || hermes != null ? portionPercent(value, true) : percent(value, true);
  const item = (
    color: string | number,
    name: string,
    used: number | null,
    previousUsed?: number,
    status?: string,
  ) => {
    const value = used != null
      ? share(used)
      : previousTime && previousUsed != null
        ? share(previousUsed) + " · Last reading " + previousTime + (status ? " · " + status : "")
        : status;
    return value ? [{ color, name, value }] : [];
  };
  // A missing meter prevents attribution, but not an in-period dated
  // label for a seat whose previous percentage is still usable.
  if (previous && (w.total == null || old(w, now))) {
    return [
      ...item("aq-me", self, null, previous.me),
      ...item("aq-source-2", "Hermes", null, previous.hermes),
      ...(w.peers ?? []).flatMap((p) => item(
        p.color, p.name, null, p.newActivity ? undefined : p.previousUsed,
        p.newActivity ? "New activity" : p.tokens == null ? waiting(p.cap) : undefined,
      )),
    ];
  }
  if (activity) {
    // Zero counters have no segment. Only an explicit zero is a price.
    return [
      ...((w.memberTokens ?? w.tokens) === 0 ? item("aq-me", self, local === 0 ? 0 : null, previous?.me) : []),
      ...activity.map(({ name, color, planPoints }) => ({ name, color, value: percent(planPoints, true) })),
      ...(!w.hermesTokens ? item("aq-source-2", "Hermes", hermes === 0 ? 0 : null, previous?.hermes) : []),
      ...(w.peers ?? []).flatMap((p) =>
        p.tokens ? [] : item(
          p.color, p.name, p.used === 0 ? 0 : null, p.previousUsed,
          p.tokens == null ? waiting(p.cap) : undefined,
        ),
      ),
    ];
  }
  const plan = w.source !== "budget" && w.total != null;
  return [
    ...(plan
      ? item(
          "aq-me",
          self +
            (w.assumedAstra
              ? " · Astra assumed"
              : w.ownPartialEstimate
                ? " (partial)"
                : w.localEstimate != null
                  ? " (local)"
                  : ""),
          local,
          previous?.me,
        )
      : []),
    ...item("aq-source-2", "Hermes", hermes, previous?.hermes),
    ...(w.peers ?? []).flatMap((p) =>
      item(
        p.color,
        p.name + (p.assumedAstra ? " · Astra assumed" : p.partialEstimate ? " (partial)" : ""),
        p.newActivity ? null : p.used,
        p.newActivity ? undefined : p.previousUsed,
        p.newActivity ? "New activity" : p.tokens == null ? waiting(p.cap) : undefined,
      ),
    ),
    ...(plan && w.others != null ? item("aq-rest", "Others", w.others) : []),
  ];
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
              const conflict = hasEstimateConflict(w, now);
              const value = expired(w, now) || stale ? null : planTotal(w);
              const tone =
                w.blocked || (value != null && value >= 100)
                  ? "danger"
                  : w.warning || (value != null && value >= 85)
                    ? "warn"
                    : "good";
              const plan = w.source !== "budget" && value != null;
              const shared = "me" in w && w.shared && !expired(w, now) &&
                (!!w.previous || (!stale && (plan || (!folded && !!w.peers?.length))));
              const bar = barBreakdown(w, now, "me" in w ? w : { me: amount(w), apps: w.apps });
              const separate = ("separateEstimates" in w && w.separateEstimates) || ("previous" in w && !!w.previous);
              const recorded = separate ? bar.activity : undefined;
              const projected = separate ? undefined : bar.activity;
              const detail = description(w, now, !!projected);
              const selfName = "selfName" in w ? w.selfName : undefined;
              // A stale meter hides usage, but a missing report and the
              // member's assigned cap are independent of the meter.
              const legend = shared
                ? planLegend(w, now, projected)
                : "me" in w && w.shared && !expired(w, now)
                  ? (w.peers ?? [])
                      .filter((p) => p.tokens == null && p.used == null && !p.newActivity)
                      .map((p) => ({ color: p.color, name: p.name, value: waiting(p.cap) }))
                  : [];
              const shares = [
                ...(projected ? [planByActivity] : []),
                ...(recorded
                  ? [activityLabel, ...recorded.map((p) => p.name + " " + percent(p.share)), "Plan estimates"]
                  : []),
                ...legend.map((p) => p.name + " " + p.value),
              ];
              return (
                <button
                  type="button"
                  key={w.id}
                  title={summary(w, now, g.hint, !!projected)}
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
                    activityUnit={separate ? "activity" : "plan"}
                    attributed={!bar.activity && "others" in w && w.others !== null}
                    cap={w.source === "budget" ? null : (w.invitedCap ?? w.cap)}
                    tone={tone}
                  />
                  <span className={"aq-value " + (tone === "good" ? "" : tone)}>{percent(value)}</span>
                  <span className="aq-time">
                    {w.approximateStart || isLocalMonth(w) ? "—" : remaining(w.end, now)}
                  </span>
                  {conflict && <span className="aq-stamp warn">{status}</span>}
                  {recorded && <ActivityLegend activity={recorded} />}
                  {legend.length > 0 && (
                    <>
                      {recorded && <small className="aq-stamp">Plan estimates</small>}
                      {projected && (
                        <small className="aq-stamp" title={activityHint}>
                          {planByActivity}
                        </small>
                      )}
                      <span
                        className={"aq-people" + (folded ? " aq-folded" : "")}
                        title={projected ? activityHint : undefined}
                      >
                        {legend.map(({ color, name, value }, i) => (
                          <span key={i}>
                            <ColorDot color={color} />
                            <span className="clip">{name}</span>
                            <strong>{value}</strong>
                          </span>
                        ))}
                        {!bar.activity && !folded && shared && plan && !separateHermes(w.me, w.apps) && (
                          <AppList apps={w.apps} me={w.me} />
                        )}
                      </span>
                    </>
                  )}
                  {status && !conflict && <span className="aq-stamp">{status}</span>}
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
          and the tick is my quota. Lime green shows usage without a breakdown. Plan by activity divides the
          provider's total in proportion to recorded activity. Each percentage uses the full plan. Costs vary
          by model and cache use. Recorded activity colors show shares of reported activity. A neutral bar
          shows the provider total when conflicting estimates cannot be separated using activity.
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
            <strong className={focus.blocked ? "danger" : ""}>{own(focus)}</strong>
          </button>
        )}
    </div>
  );
}
