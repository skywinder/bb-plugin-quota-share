import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DashboardView } from "../ui/Dashboard.js";
import { filterHistory } from "../ui/History.js";
import { desktopPolicy } from "../ui/Settings.js";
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
      startSettings={settings}
    />,
  );
}
function render(overrides: Partial<QuotaWindow> = {}, settings = false) {
  return renderHTML(overrides, settings)
    .replace(/<[^>]*>/g, "")
    .replace(/[\s]+/g, " ");
}
describe("Mac usage dashboard", () => {
  it("keeps app totals, deduplication, estimate basis, review and BB stop scope visible", () => {
    const page = render();
    expect(page).toContain("BB24,000≈4%Codex Desktop13,000≈3%Mac total37,000≈7%");
    const html = renderHTML();
    for (const label of ["Log matching", "Mac usage", "Model weights", "Estimate details"]) {
      expect(html).toContain('aria-label="' + label + '" aria-expanded="false"');
    }
    expect(page).not.toMatch(
      /auto-review|tokens matched BB|Only this BB instance|Tracking since|private|internal/,
    );
    expect(page).toContain("Skipped · 7");
    expect(page).toContain("BB-only auto-stop");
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
      expect(page).toContain("BB12,000—Codex Desktop——Mac total——");
      expect(page).not.toContain("Log matching");
    }
    expect(render({ mac: { ...snapshot, status: "partial" } })).toContain("minimum usage shown");
  });
  it("distinguishes a provider cap from confirmed attribution", () => {
    const page = render({ weighted: 350, total: 7 });
    expect(page).toContain("App shares scaled to provider total");
    expect(page).not.toMatch(/My share of usage|Others 0%/);
  });
  it("keeps sharing off and unavailable until the Hub is connected", () => {
    const offline = renderHTML({}, true);
    expect(offline).toMatch(/<input[^>]*disabled[^>]*>Share<\/label>/);
    expect(offline).toContain("Connect in Hub sync");
    expect(offline).not.toContain("Hub pool ID");
    const connected = renderHTML({}, true, true);
    expect(connected).toMatch(/<input type="checkbox"\/?>Share<\/label>/);
    expect(connected).not.toContain("Hub pool ID");
    expect(connected).not.toContain("Unsaved changes");
  });
  it("shows Codex Desktop locally without pool consent or manual calibration", () => {
    expect(render({}, true)).toContain("Include Codex Desktop on this Mac");
    expect(render({}, true)).not.toMatch(
      /Start calibration|Unsaved changes|Share combined BB and Codex Desktop usage with the Hub/,
    );
    expect(render({ provider: "gemini" }, true)).not.toContain("Include Codex Desktop on this Mac");
    expect(render()).not.toContain("Sharing totals");
  });
  it("keeps device allocations in a closed section without resetting custom splits", () => {
    const local = renderHTML({}, true);
    expect(local).toMatch(/<details><summary[^>]*>Advanced · Devices<\/summary>/);
    const custom = renderHTML({ policy: { ...active.policy, device: 80 } }, true);
    const devices = custom.match(/<details><summary[^>]*>Advanced · Devices.*?<\/details>/)?.[0];
    expect(devices).toContain("Custom");
    expect(devices).toMatch(/Device share \(%\)<input[^>]*value="80"/);
    expect(devices).toContain("Local cap · 40%");
    expect(devices).not.toMatch(/My share|Auto-stop|Include Codex Desktop/);
    expect(custom).not.toContain("Unsaved changes");
    const shared = renderHTML({
      shared: true,
      deviceShare: 65,
      policy: { ...active.policy, pool: "team", shareDesktop: true },
    }, true);
    const hub = shared.match(/<details><summary[^>]*>Advanced · Devices.*?<\/details>/)?.[0];
    expect(hub).toContain("Custom");
    expect(hub).toContain("Hub device share · 65%");
    expect(hub).toContain("Local cap · 50%");
    expect(hub).not.toContain("Hub pool ID");
    expect(shared).not.toContain("Unsaved changes");
  });
  it("requires pool-specific consent and preserves Desktop when unsharing", () => {
    const saved = { ...active.policy, pool: "team", shareDesktop: true };
    expect(desktopPolicy(active.policy, true, "team", "")).toBeNull();
    expect(desktopPolicy(active.policy, true, "team", "team")).toEqual({
      includeDesktop: true,
      shareDesktop: true,
    });
    expect(desktopPolicy(saved, true, "other", "team")).toBeNull();
    expect(desktopPolicy(saved, true, "", "team")).toEqual({
      includeDesktop: true,
      shareDesktop: false,
    });
    expect(desktopPolicy(saved, false, "team", "")).toBeNull();
    expect(desktopPolicy(saved, false, "", "")).toBeNull();
    const bbOnly = { ...saved, includeDesktop: false, shareDesktop: false };
    expect(desktopPolicy(bbOnly, true, "team", "team")).toBeNull();
    expect(desktopPolicy(bbOnly, false, "team", "")).toEqual({
      includeDesktop: false,
      shareDesktop: false,
    });
    const html = renderHTML({ policy: { ...active.policy, pool: "team" } }, true);
    expect(html).toContain("Confirm sharing or turn off Share");
    expect(html).toMatch(/<input[^>]*checked[^>]*>Share<\/label>/);
    expect(html).toMatch(/Hub pool ID<input[^>]*required[^>]*value="team"/);
    expect(html).toContain("including tokens already used");
    expect(html).toMatch(
      /<input[^>]*required[^>]*>Share combined BB and Codex Desktop usage with the Hub/,
    );
    expect(html).toMatch(/<button type="submit"[^>]*disabled[^>]*>Save/);
  });
  it("shows the shared Mac aggregate and approximate auto-stop without offering a manual measurement", () => {
    const group = { policy: { ...active.policy, pool: "team", shareDesktop: true }, shared: true };
    const html = renderHTML(group, true);
    expect(html).toMatch(/<input[^>]*disabled[^>]*>Include Codex Desktop on this Mac/);
    expect(html).toMatch(
      /<input[^>]*checked[^>]*>Share combined BB and Codex Desktop usage with the Hub/,
    );
    expect(html).toContain('aria-label="Shared data"');
    expect(html).toContain('aria-label="Codex Desktop details"');
    expect(html).not.toContain("including tokens already used");
    expect(html).not.toContain("turn off Share and save first");
    expect(html).toContain("About automatic estimates");
    expect(html).not.toMatch(/Start calibration|Unsaved changes|Desktop tracking stays on/);
    expect(html).not.toMatch(
      /<input[^>]*disabled[^>]*>Automatic estimates|<select[^>]*disabled[^>]*><option value="observed"/,
    );
    const detail = render(group);
    expect(detail).toContain("Mac total37,000≈7%");
    expect(detail).toContain("Sharing totals");
    expect(renderHTML(group)).toContain('aria-label="Shared Mac totals"');
    expect(renderHTML(group)).toContain('aria-label="Estimate details"');
    const bbOnly = renderHTML(
      { policy: { ...group.policy, includeDesktop: false, shareDesktop: false } },
      true,
    );
    expect(bbOnly).not.toContain("Share combined BB and Codex Desktop usage with the Hub");
    expect(bbOnly).toMatch(/<input[^>]*disabled[^>]*>Include Codex Desktop on this Mac/);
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
