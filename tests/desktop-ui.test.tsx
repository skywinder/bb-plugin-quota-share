import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DashboardView } from "../ui/Dashboard.js";
import { filterHistory } from "../ui/History.js";
import type { MacUsage, QuotaWindow, Session } from "../types.js";

const now = Date.UTC(2026, 11, 25);
const bb: Session = {
  threadId: "real",
  title: "BB project",
  last: now - 1000,
  model: "gpt-6.2-sol",
  tokens: 12000,
  input: 5000,
  output: 1000,
  cacheRead: 6000,
  cacheWrite: 0,
  reasoning: 500,
  portion: 2,
  weighted: 8,
};
const desktop: Session = {
  ...bb,
  threadId: "internal",
  title: "private",
  origin: "desktop",
  tokens: 13000,
  cacheRead: 7000,
  portion: 3,
  weighted: 12,
};
const prior: Session = { ...bb, threadId: "old", origin: "bb-history" };
const snapshot: MacUsage = {
  bbTokens: 24000,
  desktopTokens: 13000,
  bbUsed: 4,
  desktopUsed: 3,
  beforeInstall: 12000,
  matchedTokens: 12000,
  reviewTokens: 800,
  skipped: 7,
  duplicates: 22,
  checkedAt: now - 500,
  status: "ready",
};
const active: QuotaWindow = {
  id: "a",
  subscription: "p",
  provider: "codex",
  host: "Mac",
  account: "abc",
  label: "7d",
  start: now - 86400000,
  end: now + 6 * 86400000,
  asOf: now,
  stale: false,
  policy: {
    pool: "",
    personal: 50,
    device: 100,
    enabled: true,
    budget: null,
    includeDesktop: true,
    autoPause: "always",
  },
  total: 60,
  used: 7,
  personalUsed: 7,
  cap: 50,
  deviceShare: 100,
  allowance: 50,
  members: [],
  source: "automatic",
  estimate: { method: "plan", samples: 0, points: 0, reliable: false, unitsPerPoint: 4 },
  blocked: false,
  calibrating: false,
  shared: false,
  weighted: 28,
  mac: snapshot,
  ...filterHistory([bb, prior, desktop], ""),
};
function renderHTML(
  overrides: Partial<QuotaWindow> = {},
  settings = false,
  connected = !!overrides.policy?.pool,
) {
  return renderToStaticMarkup(
    <DashboardView
      detailId="a"
      data={{
        now,
        since: now - 1200,
        error: null,
        hub: connected
          ? {
              member: "alice",
              device: "mac",
              url: "https://hub.example.org",
              lastSync: now,
              error: null,
            }
          : null,
        paused: [],
        unassigned: 0,
        windows: [{ ...active, ...overrides }],
      }}
      act={async () => {}}
      openThread={() => {}}
      openSettings={() => {}}
      settings={settings}
    />,
  );
}
function render(overrides: Partial<QuotaWindow> = {}, settings = false) {
  return renderHTML(overrides, settings)
    .replace(/<[^>]*>/g, "")
    .replace(/[\s]+/g, " ");
}
describe("Mac usage dashboard", () => {
  it("splits BB and other Codex once, without log internals or private titles", () => {
    const page = render();
    expect(page).toContain("BB≈4%24,000 tokensCodex outside BB≈3%13,000 tokens");
    expect(page).not.toMatch(/auto-review|matched|Skipped|Tracking since|private|internal/);
    expect(page.match(/Open thread/g)).toHaveLength(1);
  });
  it("does not present a missing snapshot or estimates as a measured zero", () => {
    for (const status of ["pending", "unavailable"] as const) {
      const page = render({
        ...filterHistory([bb], ""),
        mac: {
          ...snapshot,
          status,
          checkedAt: null,
          bbTokens: 12000,
          desktopTokens: 0,
          bbUsed: null,
          desktopUsed: null,
        },
        source: "unknown",
        estimate: undefined,
        used: null,
        personalUsed: null,
      });
      expect(page).toContain("BB—12,000 tokensCodex outside BB——");
      expect(page).toContain("BB only");
    }
    const partial = render({ mac: { ...snapshot, status: "partial" } });
    expect(partial).not.toMatch(/Partial Codex log|minimum usage shown/);
    expect(partial).toContain("Codex outside BB≈3%13,000 tokens");
  });
  it("shows a capped estimate for me and leaves the remainder unknown", () => {
    const page = render({ weighted: 350, total: 7 });
    expect(page).toContain("Me ≈7% of 50%");
    expect(page).not.toContain("Others 0%");
  });
  it("keeps sharing off and unavailable until the Hub is connected", () => {
    expect(renderHTML({}, true)).toMatch(
      /<input[^>]*disabled[^>]*><span class="qs-inline-label">Share<\/span><\/label>/,
    );
    const connected = renderHTML({}, true, true);
    expect(connected).toMatch(
      /<input type="checkbox"\/?><span class="qs-inline-label">Share<\/span><\/label>/,
    );
    expect(connected).not.toContain(">Save");
  });
  it("offers Codex outside BB only for Codex and locks it while shared", () => {
    expect(render({}, true)).toContain("Count Codex outside BB on this Mac");
    expect(render({ provider: "gemini" }, true)).not.toContain("Count Codex");
    const policy = { ...active.policy, pool: "team", shareDesktop: true };
    const html = renderHTML({ shared: true, policy }, true);
    expect(html).toMatch(/<input[^>]*disabled=""[^>]*>Count Codex outside BB on this Mac/);
    expect(html).toMatch(/<input[^>]*checked[^>]*><span class="qs-inline-label">Share<\/span><\/label>/);
    expect(html).not.toMatch(/Others will see|>Save/);
  });
  it("does not treat an old pool without Desktop consent as shared", () => {
    const html = renderHTML({ policy: { ...active.policy, pool: "team" } }, true);
    expect(html).toMatch(/<input type="checkbox"\/?><span class="qs-inline-label">Share<\/span><\/label>/);
  });
  it("adds model portions on source selection only when every session has a known estimate", () => {
    expect(filterHistory([bb, prior], "").models[0]).toMatchObject({
      tokens: 24000,
      portion: 4,
      weighted: 16,
    });
    const unknown = { ...prior, weighted: undefined, portion: undefined };
    for (const rows of [
      [bb, unknown, prior],
      [unknown, bb],
      [prior, unknown],
    ]) {
      const model = filterHistory(rows, "").models[0];
      expect(model.portion).toBeUndefined();
      expect(model.weighted).toBeUndefined();
    }
  });
});
