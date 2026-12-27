import { weightedUnits } from "../weights.js";
import { createRoot } from "react-dom/client";
import { useState } from "react";
import { filterHistory } from "../ui/History.tsx";
import { DashboardView } from "../ui/Dashboard.tsx";
import { quotaAfter } from "../ui/Settings.tsx";

const now = Date.now();
const caps = { alex: 50, max: 25, ann: 15, leo: 10 };
function example(id, provider, label, start, end, total, used, personalUsed, peers, pool, models) {
  const sessions = models.map(([model, tokens], i) => ({
    model,
    tokens,
    input: Math.floor(tokens * 0.2),
    cacheRead: Math.floor(tokens * 0.7),
    cacheWrite: 0,
    output: Math.ceil(tokens * 0.1),
    reasoning: Math.floor(tokens * 0.04),
    threadId: id + "-thread-" + i,
    title: ["Quota calculations", "Weekly summary", "Usage tracking", "Mobile layout"][i],
    last: now - (i + 1) * 600000,
  }));
  const tokens = sessions.reduce((n, m) => n + m.tokens, 0);
  return {
    id,
    subscription: provider,
    budgetKey: id,
    provider,
    host: "MacBook Air",
    account: "abcd2042ecac3248277d",
    label,
    start,
    end,
    asOf: now - 9000,
    stale: false,
    policy: { pool, personal: 50, device: 100, enabled: true, budget: null },
    total,
    used,
    personalUsed,
    cap: 50,
    deviceShare: 100,
    allowance: 50,
    members: pool
      ? [
          {
            member: "alex",
            cap: 50,
            tokens,
            used: personalUsed,
            models: sessions,
            lastSeen: now - 12000,
          },
          ...["max", "ann", "leo"].map((member, i) => ({
            member,
            cap: caps[member],
            tokens: 21000 * peers[i],
            used: peers[i],
            models: [{ model: models[0][0], tokens: 21000 * peers[i] }],
            lastSeen: now - 45000,
          })),
        ]
      : [],
    source: used == null ? "unknown" : "automatic",
    tokens,
    blocked: false,
    models: sessions.map(({ model, input, output, cacheRead, cacheWrite, reasoning, tokens }) => ({
      model,
      input,
      output,
      cacheRead,
      cacheWrite,
      reasoning,
      tokens,
    })),
    sessions,
    calibrating: false,
    shared: !!pool,
  };
}
const hub = {
  url: "https://quota.example.org",
  member: "alex",
  device: "MacBook Air",
  lastSync: now - 12000,
  error: null,
  admin: true,
  checkedAt: now - 12000,
  receipt: { accepted: 5, expired: 0, excluded: 0, outdated: 0 },
  roster: [
    {
      pool: "codex",
      members: Object.entries(caps).map(([member, cap]) => ({ member, cap, lastSeen: now - 45000 })),
    },
  ],
  inviteTargets: ["max", "ann", "leo"].map((member) => ({
    member,
    device: "bb",
    paired: true,
    pendingUntil: null,
  })),
  quotas: [{ pool: "codex", caps }],
  people: [
    { member: "max", name: "Max", color: 0 },
    { member: "ann", name: "Ann · design", color: 1 },
    { member: "leo", name: "Leo", color: 2 },
  ],
};
const day = 86400000,
  hour = 3600000;
const mac = example("mac", "codex", "7d", now - 4 * day, now + 3 * day, 72, null, null, null, "", [
  ["gpt-6.2-sol", 14500890],
  ["gpt-6.1-terra", 6500300],
  ["gpt-6.2-sol", 45002600],
  ["codex-auto-review", 1581130],
]);
mac.account = "eea030b9";
mac.policy = { ...mac.policy, includeDesktop: true, autoPause: "always", device: 100 };
mac.sessions[1].origin = "bb-history";
mac.sessions[2].origin = mac.sessions[3].origin = "desktop";

function macWindow(policy) {
  const raw = mac.sessions.filter((s) => policy.includeDesktop || !s.origin);
  const budget = policy.budgets?.mac ?? policy.budget;
  const auto = !budget && policy.automatic !== false;
  const sessions = raw.map((r) => {
    const weight =
      auto && r.model === "codex-auto-review" && !policy.modelWeights?.[r.model]
        ? 0
        : weightedUnits(r, policy.weights, policy.modelWeights);
    const portion = budget
      ? ((policy.unit === "weighted" ? weight : r.tokens) * 100) / budget
      : auto
        ? weight / 4
        : undefined;
    return { ...r, weighted: weight, portion };
  });
  const { models, tokens } = filterHistory(sessions, "");
  const weighted = models.reduce((sum, m) => sum + m.weighted, 0);
  const used = auto
    ? Math.min(mac.total, weighted / 4)
    : budget
      ? ((policy.unit === "weighted" ? weighted : tokens) * 100) / budget
      : null;
  if (auto && weighted / 4 > mac.total)
    for (const r of [...models, ...sessions]) r.portion *= (mac.total * 4) / weighted;
  const cap = policy.personal;
  const allowance = (cap * policy.device) / 100;
  const bbTokens = raw[0].tokens + (raw[1]?.tokens ?? 0);
  const bbUsed = used === null ? null : sessions[0].portion + (sessions[1]?.portion ?? 0);
  return {
    ...mac,
    policy,
    budget,
    sessions,
    models,
    tokens,
    weighted,
    cap,
    allowance,
    deviceShare: policy.device,
    used,
    personalUsed: used,
    source: budget ? "budget" : auto ? "automatic" : "unknown",
    estimate: auto
      ? { method: "plan", samples: 0, points: 0, unitsPerPoint: 4, reliable: false }
      : undefined,
    blocked:
      policy.enabled &&
      policy.action !== "notify" &&
      used >= allowance &&
      (!auto || policy.autoPause === "always"),
    mac: policy.includeDesktop
      ? {
          bbTokens,
          bbUsed,
          desktopTokens: tokens - bbTokens,
          desktopUsed: used === null ? null : used - bbUsed,
          matchedTokens: raw[0].tokens,
          beforeInstall: raw[1].tokens,
          reviewTokens: raw[3].tokens,
          checkedAt: mac.asOf,
          status: "ready",
          skipped: 0,
          duplicates: 11,
        }
      : undefined,
  };
}
const scenario = {
  windows: [
    example("a", "Codex", "7d", now - 4 * day, now + 3 * day, 60, 24, 24, [18, 9, 4], "codex", [
      ["gpt-5.4", 320120],
      ["gpt-5.4-mini", 121400],
      ["gpt-5.3-codex", 43550],
    ]),
    example("b", "Codex", "5h", now - 3 * hour, now + 2 * hour, 82, 41, 41, [17, 13, 6], "codex", [
      ["gpt-5.4", 181250],
      ["gpt-5.3-codex", 32890],
    ]),
    example("c", "Claude Code", "7d", now - day, now + 6 * day, 53, null, null, null, "", [
      ["claude-opus-4-6", 152250],
      ["claude-sonnet-4-6", 77300],
    ]),
  ],
  hub,
  paused: [],
  unassigned: 0,
  now,
  error: null,
};
const local = scenario.windows[2];
Object.assign(local, {
  source: "automatic",
  used: 8,
  personalUsed: 8,
  estimate: { method: "plan", reliable: false, samples: 1, points: 1 },
  forecast: { perHour: 53 / 24, projected: 371, exhaustion: now + (47 * day) / 53 },
});
for (const w of scenario.windows) {
  for (const r of [...w.models, ...w.sessions]) r.weighted = weightedUnits(r);
  w.weighted = w.models.reduce((n, m) => n + m.weighted, 0);
}
local.estimate.unitsPerPoint = local.weighted / 8;
for (const r of [...local.models, ...local.sessions]) r.portion = (8 * r.weighted) / local.weighted;

scenario.windows.unshift(macWindow(mac.policy));

async function loadHistory(subscription, period) {
  const n = period === "7d" ? 7 : 30;
  const window = scenario.windows.find((w) => w.subscription === subscription);
  const today = new Date(now);
  const days = Array.from({ length: n }, (_, i) => ({
    start: +new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1 - n + i),
    tokens: 0,
  }));
  const sessions = window.sessions
    .filter((r) => !r.origin)
    .map((r, i) => {
      const d = days[n - 1 - i * 2];
      d.tokens += r.tokens;
      return { ...r, last: Math.min(now, d.start + 3600_000) };
    });
  return {
    start: days[0].start,
    end: now,
    since: days[0].start,
    days,
    ...filterHistory(sessions, ""),
    incomplete: false,
  };
}
const pause = {
  title: "Quota calculations",
  threadId: "a-thread-0",
  reason: "Codex · 7d · 50% of 50%",
  state: "queued",
  count: 1,
};
function Preview() {
  const [data, setData] = useState(scenario);
  const [settings, showSettings] = useState(location.hash === "#settings");
  document.getElementById("switchView").onclick = () =>
    setData((d) => ({
      ...d,
      paused: [pause],
      windows: d.windows.map((w) =>
        w.id === "a"
          ? {
              ...w,
              used: 40,
              personalUsed: 46,
              blocked: true,
              total: 82,
              members: w.members.map((m, i) => (i ? m : { ...m, used: 46 })),
            }
          : w,
      ),
    }));
  return (
    <DashboardView
      data={data}
      issueInvite={async () => ({ code: "Demo".repeat(10) + "abc", expiresAt: Date.now() + 900_000 })}
      settings={settings}
      openSettings={() => showSettings(true)}
      placement={<button type="button" onClick={() => showSettings(false)}>Back to usage</button>}
      loadHistory={loadHistory}
      openThread={(id) => window.alert("Preview thread " + id)}
      act={async (a) => {
        if (a.type === "checkHub")
          return setData((d) => ({ ...d, hub: { ...d.hub, probe: { at: d.now, error: null } } }));
        if (a.type === "disconnect" || a.type === "join")
          throw Error("Hub connections are disabled in the preview.");
        if (a.type === "rename" || a.type === "removePerson" || a.type === "addPerson") {
          setData((d) => {
            const { people, inviteTargets, quotas } = d.hub;
            if (a.type === "rename")
              return {
                ...d,
                hub: {
                  ...d.hub,
                  people: people.map((p) =>
                    p.member === a.member ? { ...p, name: a.name || a.member } : p,
                  ),
                },
              };
            const member = a.type === "addPerson" ? "person-" + people.length : a.member;
            const keep = (x) => x.member !== member;
            const added = a.type === "addPerson";
            return {
              ...d,
              windows: d.windows.map((w) => ({ ...w, members: w.members.filter(keep) })),
              hub: {
                ...d.hub,
                people: [
                  ...people.filter(keep),
                  ...(added ? [{ member, name: a.name, color: people.length }] : []),
                ],
                inviteTargets: [
                  ...inviteTargets.filter(keep),
                  ...(added ? [{ member, device: "bb", paired: false, pendingUntil: null }] : []),
                ],
                quotas: quotas.map((q) => {
                  const { [member]: _, ...rest } = q.caps;
                  return {
                    ...q,
                    caps: added
                      ? { ...rest, alex: quotaAfter(rest, "alex", a.cap), [member]: a.cap }
                      : rest,
                  };
                }),
              },
            };
          });
          return;
        }
        if (a.type === "visibility" || a.type === "sharedOnly") {
          setData((d) => {
            const display = d.display ?? { sharedOnly: false, hidden: [] };
            const hidden = new Set(display.hidden);
            if (a.type === "visibility") {
              if (a.visible) hidden.delete(a.subscription);
              else hidden.add(a.subscription);
            }
            return {
              ...d,
              display: {
                sharedOnly: a.type === "sharedOnly" ? a.enabled : display.sharedOnly,
                hidden: [...hidden],
              },
            };
          });
          return;
        }
        setData((d) => ({
          ...d,
          now: Date.now(),
          hub: { ...d.hub, lastSync: Date.now() },
          paused: a.type === "continue" ? [] : d.paused,
          windows: d.windows.map((w) => {
            if (a.type === "calibrate" && a.id === w.id)
              return { ...w, calibrating: a.mode === "start" };
            if (a.type === "save" && w.subscription === a.subscription) {
              if (w.id === "mac") return macWindow(a.policy);
              const cap = a.policy.personal,
                deviceShare = a.policy.device,
                allowance = (cap * deviceShare) / 100;
              const budget = a.policy.budgets?.[w.budgetKey] ?? a.policy.budget;
              const base = scenario.windows.find((item) => item.id === w.id);
              const reweight = (r) => ({
                ...r,
                weighted: weightedUnits(r, a.policy.weights, a.policy.modelWeights),
              });
              const weighted = w.models.reduce((n, m) => n + reweight(m).weighted, 0);
              const share = (r) => (a.policy.unit === "weighted" ? reweight(r).weighted : r.tokens);
              const used = budget
                ? (100 * (a.policy.unit === "weighted" ? weighted : w.tokens)) / budget
                : base.used;
              const adjust = (r) => ({
                ...reweight(r),
                portion: budget
                  ? (100 * share(r)) / budget
                  : (base.used * reweight(r).weighted) / weighted,
              });
              const personalUsed = used;
              return {
                ...w,
                used,
                weighted,
                models: w.models.map(adjust),
                sessions: w.sessions.map(adjust),
                personalUsed,
                budget,
                source: budget ? "budget" : base.source,
                estimate: budget ? undefined : base.estimate,
                policy: a.policy,
                cap,
                deviceShare,
                allowance,
                blocked:
                  a.policy.enabled &&
                  a.policy.action !== "notify" &&
                  (personalUsed >= cap || used >= allowance),
                shared: false,
                members: [],
              };
            }
            return { ...w, asOf: Date.now() };
          }),
        }));
      }}
    />
  );
}
createRoot(document.getElementById("root")).render(<Preview />);
