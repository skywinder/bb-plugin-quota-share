import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DashboardView } from "../ui/Dashboard.js";
import { periodBudgets } from "../ui/Settings.js";
import type { Dashboard, QuotaWindow, Pause, Session } from "../types.js";

const now = Date.UTC(2026, 11, 1);
const session: Session = {
  threadId: "thread-123",
  title: "<script>alert(1)</script>",
  last: now - 1000,
  model: "gemini",
  tokens: 10000,
  cacheRead: 30,
  cacheWrite: 40,
  reasoning: 80,
  input: 3000,
  output: 6930,
};
const sample: QuotaWindow = {
  id: "a",
  subscription: "bb",
  host: "local",
  account: "x",
  provider: "codex",
  label: "7d",
  start: now - 60000,
  end: now + 1000000,
  asOf: now,
  stale: false,
  policy: { pool: "", personal: 50, device: 80, enabled: true, budget: null },
  total: 60,
  used: 18,
  personalUsed: 24,
  cap: 50,
  deviceShare: 80,
  allowance: 40,
  members: [],
  source: "calibrated",
  tokens: 10000,
  blocked: false,
  sessions: [session],
  models: [session],
  calibrating: false,
  shared: false,
};
function render(overrides: Partial<Dashboard> = {}, startSettings = false) {
  const data: Dashboard = {
    now,
    error: null,
    hub: null,
    paused: [],
    unassigned: 0,
    windows: [sample],
    ...overrides,
  };
  return renderToStaticMarkup(
    <DashboardView
      detailId="a"
      issueInvite={async () => {
        throw new Error("No invites during render");
      }}
      data={data}
      startSettings={startSettings}
      act={async () => {}}
      openThread={() => {}}
    />,
  );
}
describe("Quota Share dashboard", () => {
  it("shows the tighter provider balance for aligned automatic estimates only", () => {
    const w = {
      ...sample,
      source: "automatic" as const,
      estimate: { method: "plan" as const, samples: 0, points: 0, reliable: false },
      total: 96,
      used: 10.49,
      personalUsed: 10.49,
    };
    const text = render({ windows: [w] }).replace(/<!--.*?-->/g, "");
    expect(text).toContain("Only 4% left for everyone");
    expect(text).toContain("Low confidence");
    expect(text).toContain("Tracking only");
    expect(render({ windows: [{ ...w, stale: true }] })).not.toContain("left for everyone");
    expect(render({ windows: [{ ...sample, total: 96, source: "budget" }] })).not.toContain(
      "left for everyone",
    );
  });
  it("keeps percentages of consumed usage, personal quota and device allowance distinct", () => {
    const html = render();
    expect(html).toContain("My share of usage · ≈40%");
    expect(html).toContain("≈48%");
    expect(html).toContain("Device limit · ≈45%");
    expect(html).toContain("&lt;script&gt;");
    expect(html).not.toContain("<script>");
  });
  it("withholds the personal fraction until the provider reading covers local usage", () => {
    const window = { ...sample, total: 31, personalUsed: 11, used: 11 };
    const fraction = "My share of usage";
    expect(render({ windows: [window] })).toContain(fraction + " · ≈35.5%");
    for (const override of [
      { stale: true },
      { asOf: null },
      { asOf: session.last - 1 },
      { asOf: now + 1 },
      { end: now },
      { incomplete: true },
      { approximateStart: true },
      { total: 10 },
      { total: 0 },
      { total: null },
      { used: 12 },
    ]) {
      const html = render({ windows: [{ ...window, ...override }] });
      expect(html).not.toContain(fraction);
      expect(html).toContain("Share unknown");
    }
  });
  it("flags an estimated window start and incomplete attribution", () => {
    const html = render({
      windows: [{ ...sample, end: null, approximateStart: true, incomplete: true }],
    });
    expect(html).toContain("Start ≈");
    expect(html).toContain("Incomplete data");
    expect(html).toContain("remaining quota may be overstated");
  });
  it("keeps separate period budgets, excludes other subscriptions and shows the effective raw limit", () => {
    const policy = {
      ...sample.policy,
      budget: 3000,
      budgets: { week: 2222, hours: 4444 },
      weights: { input: 1, output: 5, cacheRead: 0.125, cacheWrite: 1.25 },
    };
    const week = { ...sample, policy, source: "budget" as const, budget: 2222, budgetKey: "week" };
    const windows = [
      week,
      { ...week, id: "b", label: "5h", budget: 4444, budgetKey: "hours" },
      { ...week, id: "c", label: "Other", subscription: "other", budgetKey: "other" },
    ];
    const view = render({ windows });
    expect(view.replace(/\s/g, "")).toContain("100%budget=2,222tokens");
    const settings = render({ windows }, true);
    expect(settings).toContain("7d · tokens");
    expect(settings).toContain("5h · tokens");
    expect(settings).not.toContain("Other · tokens");
    expect(settings).toContain("Token weights");
    expect(settings).not.toContain("Unsaved changes");
    for (const x of [3000, 2222, 4444, 0.125, 1.25, 5]) expect(settings).toContain('value="' + x + '"');
    expect(periodBudgets(policy.budgets, { week: "", monthly: "9000" })).toEqual({
      hours: 4444,
      monthly: 9000,
    });
    expect(policy.budgets.week).toBe(2222);
  });
  it("separates a member's share of recorded tokens from their share of provider use", () => {
    const member = { member: "alice", cap: 50, tokens: 10_000, used: 24, models: [], lastSeen: now };
    const peer = { ...member, member: "bob", tokens: 20_000, used: 36 };
    const html = render({ windows: [{ ...sample, shared: true, members: [member, peer] }] });
    expect(html).toContain("33.3% of group tokens");
    expect(html).toContain("66.7% of group tokens");
    expect(html).toContain("My share of usage · ≈40%");
  });

  it("marks peer estimates, separates missing figures from zero and labels fixed budgets", () => {
    const peer = { member: "alex", cap: 50, tokens: 1000, used: 12, models: [], lastSeen: now };
    const unknown = {
      ...sample,
      shared: true,
      source: "unknown" as const,
      personalUsed: 0,
      used: 0,
      members: [peer],
    };
    const html = render({ windows: [unknown] });
    expect(html).toContain("≈12% of 50% · left ≈38%");
    expect(html).toContain("Quota · alex · ≈24%");
    expect(html).toContain("My quota · no data");
    expect(html).toContain("Device limit · no data");
    const unavailable = render({ windows: [{ ...unknown, members: [{ ...peer, used: null }] }] });
    expect(unavailable).toContain("Quota · alex · no data");
    expect(unavailable).not.toContain("left ≈50%");
    const fixed = render({
      windows: [
        {
          ...sample,
          shared: true,
          members: [peer],
          source: "budget",
          policy: { ...sample.policy, budget: 100000 },
        },
      ],
    });
    expect(fixed).toContain("Members · token budget");
    expect(fixed).toContain("100% budget = 100,000 tokens");
    expect(fixed).toContain("12% of 50% · left 38%");
    expect(fixed).not.toContain("≈12%");
  });

  it("keeps unknown and token-based usage separate from provider charges", () => {
    expect(render({ windows: [] })).toContain("No subscription data");
    expect(render({ windows: [{ ...sample, total: 0 }] })).not.toMatch(/Infinity|NaN/);
    const html = render({
      windows: [{ ...sample, source: "budget", policy: { ...sample.policy, budget: 100000 } }],
    });
    expect(html).toContain('aria-label="Budget details"');
    expect(html).not.toContain("My share of usage");
    expect(render({ windows: [{ ...sample, stale: true }] })).toContain("Stale");
  });
  it("offers an explicit one-turn override only for queued or confirmed stops", () => {
    const pause = (state: Pause["state"]) =>
      render({ paused: [{ threadId: "abc", title: "A", reason: "Limit", state, count: 1 }] });
    for (const state of ["queued", "stopped"] as const) expect(pause(state)).toContain("Continue once");
    for (const state of ["stopping", "pending", "unconfirmed"] as const)
      expect(pause(state)).not.toContain("Continue once");
  });
  it("offers invites only for Hub-authorized seats in settings", () => {
    const hub = {
      member: "owner",
      device: "mac",
      url: "https://example.org",
      lastSync: now,
      error: null,
    };
    const seat = { member: "friend", device: "bb", pendingUntil: null, paired: false };
    const owner = { ...hub, inviteTargets: [seat] };
    expect(render({ hub }, true)).not.toMatch(/Invite friend|No open invite slots/);
    expect(render({ hub: owner })).not.toContain("Invite friend");
    expect(render({ hub: { ...hub, inviteTargets: [] } }, true)).toContain("No open invite slots");
    const active = render({ hub: owner }, true);
    expect(active).toContain("Invite friend");
    expect(active).toContain('title="friend · bb"');
    expect(active).not.toMatch(/Invite code|Copy code|Invite target/);
    const multiple = render(
      { hub: { ...hub, inviteTargets: [seat, { ...seat, device: "other" }] } },
      true,
    );
    expect(multiple).toContain('aria-label="Invite target"');
    expect(multiple).toContain("friend · other");
    const paired = render({ hub: { ...hub, inviteTargets: [{ ...seat, paired: true }] } }, true);
    expect(paired).toContain("Reinvite friend");
    expect(paired).toContain(">friend · bb</small>");
    expect(paired).not.toMatch(/Invite code|Copy code|Create replacement|>Invite friend</);
  });

  it("keeps a usable local dashboard and opt-in, masked Hub pairing", () => {
    const html = render({}, true);
    expect(html).toContain("One-time invite");
    expect(html).toContain('type="password"');
    expect(html).toContain("Local cap · 40%");
    expect(html).not.toContain("Hub pool ID");
    const connected = render(
      {
        hub: { member: "alice", device: "mac", url: "https://example.org", lastSync: now, error: null },
      },
      true,
    );
    expect(connected).toContain(">Share</label>");
    expect(connected).not.toContain("Hub pool ID");
    expect(connected).toContain("Disconnect device");
    expect(connected).not.toContain("One-time invite");
  });
});

it("filters Usage and falls back to a visible selection while keeping all settings reachable", () => {
  const linked = {
    ...sample,
    id: "s",
    subscription: "team",
    provider: "gemini-cli",
    policy: { ...sample.policy, pool: "pair" },
    shared: false,
  };
  const windows = [sample, linked, { ...linked, id: "s2", label: "5h" }];
  const display = { sharedOnly: true, hidden: [] };
  const usage = render({ windows, display });
  expect(usage).toContain("Gemini CLI");
  expect(usage).not.toContain("Codex");
  expect(usage.match(/class="qs-sub"/g)).toHaveLength(1);
  expect(usage).toContain('aria-label="Period · Gemini CLI"');
  expect(usage).toContain('value="s2"');
  const allHidden = { ...display, hidden: ["team"] };
  expect(render({ windows, display: allHidden })).toContain("Manage subscriptions");
  const settings = render({ windows, display: allHidden }, true);
  expect(settings.match(/aria-label="Show Gemini CLI"/g)).toHaveLength(1);
  expect(settings).toContain('aria-label="Show Codex"');
  expect(settings).toContain("Pending");
});

it("shows one meter and one breakdown per account, preferring the most urgent period", () => {
  const second = { ...sample, id: "other", account: "y", subscription: "other-account", total: 45 };
  const data: Dashboard = {
    now,
    hub: null,
    error: null,
    paused: [],
    unassigned: 0,
    windows: [sample, { ...sample, id: "urgent", label: "Fast 5h", total: 91, warning: true }, second],
  };
  const page = renderToStaticMarkup(
    <DashboardView data={data} act={async () => {}} openThread={() => {}} />,
  );
  expect(page.match(/class="qs-sub"/g)).toHaveLength(2);
  expect(page.match(/class="aq-track /g)).toHaveLength(2);
  expect(page.match(/aria-label="Subscription usage by member"/g)).toHaveLength(2);
  expect(page).toContain('aria-label="Codex · x · Fast 5h · Plan"');
  expect(page).toContain('aria-label="Codex · y · 7d · Plan"');
  expect(page).toContain('aria-valuenow="91"');
  expect(page).not.toContain('aria-valuenow="60"');
  expect(page).not.toContain('class="track"');
  expect(page).not.toContain("Advanced · Charts");
  expect(render(data)).toContain(
    '<details class="qs-advanced"><summary>Advanced · Charts &amp; devices</summary>',
  );
});
