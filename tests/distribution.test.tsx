import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Dashboard, Member, QuotaWindow } from "../types.js";
import { Distribution, distribution } from "../ui/Distribution.js";

const now = Date.UTC(2026, 11, 25);
const hub = { member: "owner", device: "mac", url: "https://example.org", lastSync: now, error: null };
const me: Member = { member: "owner", cap: 50, tokens: 3500, used: 18, lastSeen: now, models: [] };
const peer: Member = { ...me, member: "guest", tokens: 8000, used: 11 };
const window: QuotaWindow = {
  id: "week",
  subscription: "account",
  host: "mac",
  account: null,
  provider: "codex",
  label: "7d",
  start: now - 86400000,
  end: now + 6 * 86400000,
  asOf: now - 1000,
  stale: false,
  policy: {
    pool: "test",
    personal: 50,
    device: 100,
    enabled: true,
    budget: null,
    includeDesktop: true,
    shareDesktop: true,
  },
  source: "automatic",
  total: 67,
  used: 23,
  personalUsed: 23,
  cap: 50,
  deviceShare: 100,
  allowance: 50,
  tokens: 4000,
  blocked: false,
  calibrating: false,
  shared: true,
  members: [peer, me],
  models: [],
  sessions: [],
  mac: {
    bbTokens: 500,
    desktopTokens: 3500,
    bbUsed: 7,
    desktopUsed: 16,
    beforeInstall: 0,
    matchedTokens: 100,
    reviewTokens: 0,
    skipped: 0,
    duplicates: 0,
    checkedAt: now - 1000,
    status: "ready",
  },
};
const props = (override: Partial<QuotaWindow> = {}) => ({ w: { ...window, ...override }, now, hub });
const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
const render = (override: Partial<QuotaWindow> = {}) =>
  text(renderToStaticMarkup(<Distribution {...props(override)} />));

describe("provider usage distribution", () => {
  it("attributes current personal usage once, ignoring the owner's earlier Hub amount and token shares", () => {
    expect(render()).toBe("Me ≈23% Friend ≈11% Others ≈33%");
    expect(renderToStaticMarkup(<Distribution {...props()} />)).toContain('aria-label="Usage details"');
    const d = distribution(props({ personalUsed: 30, deviceShare: 75 }));
    expect(d).toMatchObject({ me: 30, friend: 11, others: 26 });
    expect(render({ members: [me, { ...peer, used: 0, tokens: 0 }] })).toContain(
      "Friend 0% Others ≈44%",
    );
  });
  it("does not invent a friend, even with a reserved slot or a delayed own heartbeat", () => {
    const reserved = { ...peer, lastSeen: null, used: null, tokens: 0 };
    expect(render({ members: [reserved, me] })).toBe("Me ≈23% Friend — Others ≈44%");
    expect(render({ shared: false, members: [] })).toBe("Me ≈23% Others ≈44%");
    expect(render({ members: [reserved, me] })).not.toContain("Friend 0%");
    expect(render({ shared: false, members: [] })).not.toContain("Friend");
    const local = { ...props(), hub: null };
    expect(distribution(local).peers).toHaveLength(0);
    expect(distribution(local).others).toBeNull();
  });
  it("does not assign an unmeasured balance to a peer with absent or outdated readings", () => {
    for (const missing of [
      { ...peer, used: null },
      { ...peer, lastSeen: now - 121000 },
      { ...peer, lastSeen: now + 5000 },
    ]) {
      expect(render({ members: [me, missing] })).toContain("Me ≈23% Friend 8,000 tok Others —");
    }
  });
  it("marks a partial Mac estimate as uncertain and excludes missing Desktop data", () => {
    const partial = render({ mac: { ...window.mac!, status: "partial", skipped: 5 } });
    expect(partial).toContain("Me ≈23%");
    expect(partial).toContain("*");
    expect(
      renderToStaticMarkup(<Distribution {...props({ mac: { ...window.mac!, status: "partial" } })} />),
    ).toContain("Partial Mac data");
    expect(
      distribution(props({ mac: { ...window.mac!, status: "pending", checkedAt: null } })).others,
    ).toBeNull();
  });
  it("accepts a later Desktop scan but not later usage or a stale scan", () => {
    const mac = { ...window.mac!, checkedAt: now };
    expect(distribution(props({ mac })).others).toBe(33);
    expect(distribution(props({ mac: { ...mac, checkedAt: now - 181000 } })).others).toBeNull();
    const session = {
      threadId: "local",
      title: "Local",
      model: "codex",
      tokens: 1,
      input: 1,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      reasoning: 0,
      last: now,
    };
    expect(distribution(props({ mac, sessions: [session] })).others).toBeNull();
  });
  it("never subtracts local budgets or unreliable percentages from the subscription", () => {
    for (const override of [
      { source: "budget" as const, budget: 10000 },
      { source: "unknown" as const },
      { total: 22 },
      { total: null },
      { total: 0 },
      { asOf: now - 181000 },
      { end: now },
      { stale: true },
      { approximateStart: true },
      { incomplete: true },
      { personalUsed: null },
      { total: 33.99 },
      { used: 24 },
      {
        weighted: 80,
        estimate: { method: "plan" as const, reliable: false, samples: 0, points: 0, unitsPerPoint: 1 },
      },
    ]) {
      expect(render(override)).toContain("Me 4,000 tok Friend 8,000 tok Others —");
      expect(renderToStaticMarkup(<Distribution {...props(override)} />)).not.toContain('class="track"');
    }
    expect(distribution(props({ total: 34 })).others).toBe(0);
  });
  it("renders the selected period once both before and after opening details", async () => {
    const { DashboardView } = await import("../ui/Dashboard.js");
    const data: Dashboard = {
      now,
      hub,
      error: null,
      paused: [],
      unassigned: 0,
      windows: [
        window,
        { ...window, id: "hours", label: "5h", total: 12, used: 5, personalUsed: 5, members: [me] },
      ],
    };
    const page = (id?: string) =>
      text(
        renderToStaticMarkup(
          <DashboardView data={data} detailId={id} act={async () => {}} openThread={() => {}} />,
        ),
      );
    for (const view of [page(), page("week")]) {
      expect(view.match(/Me ≈23% Friend ≈11% Others ≈33%/g)).toHaveLength(1);
      expect(view).not.toContain("Others ≈7%");
    }
    expect(page("hours")).toContain("Me ≈5% Others ≈7%");
  });
});
