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
function renderHTML(overrides: Partial<QuotaWindow> = {}, settings = false) {
  return renderToStaticMarkup(
    <DashboardView
      detailId="a"
      data={{
        now,
        since: now - 1200,
        error: null,
        hub: overrides.policy?.pool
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
    expect(page).toContain("BB24 000≈4%Codex Desktop13 000≈3%Всего на Mac37 000≈7%");
    expect(page).toContain("Совпало с BB · 12 000 ток.");
    expect(page).toContain("12 000 ток. до установки");
    expect(page).toContain("автопроверки · 800 ток.");
    expect(page).toContain("если задать вес codex-auto-review");
    expect(page).toContain("исключено шагов 7");
    expect(page).toContain("Автостоп действует только в BB");
    expect(page).not.toMatch(/Учитывается только этот BB|Расход до установки исключён|private|internal/);
    expect(page.match(/Открыть тред/g)).toHaveLength(1);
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
      expect(page).toContain("BB12 000—Codex Desktop——Всего на Mac——");
      expect(page).not.toContain("Сверка журналов");
    }
    expect(render({ mac: { ...snapshot, status: "partial" } })).toContain("известный минимум");
  });
  it("distinguishes a provider cap from confirmed attribution", () => {
    const page = render({ weighted: 350, total: 7 });
    expect(page).toContain("Доли приложений уменьшены пропорционально");
    expect(page).not.toMatch(/Моя доля в уже потраченном|остальное 0%/);
  });
  it("shows Codex Desktop locally without a sharing toggle or manual calibration", () => {
    expect(render({}, true)).toContain("Учитывать Codex Desktop");
    expect(render({}, true)).not.toMatch(
      /Начать замер|Есть несохранённые изменения|Разрешаю передавать/,
    );
    expect(render({ provider: "gemini" }, true)).not.toContain("Учитывать Codex Desktop");
    expect(render()).not.toContain("Для Hub включена");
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
    expect(html).toContain("подтвердите передачу или очистите код пула");
    expect(html).toMatch(/<input[^>]*required[^>]*>Разрешаю передавать/);
    expect(html).toMatch(/<button type="submit"[^>]*disabled[^>]*>Сохранить/);
  });
  it("shows the shared Mac aggregate and approximate auto-stop without offering a manual measurement", () => {
    const group = { policy: { ...active.policy, pool: "team", shareDesktop: true }, shared: true };
    const html = renderHTML(group, true);
    expect(html).toMatch(/<input[^>]*disabled[^>]*>Учитывать Codex Desktop/);
    expect(html).toMatch(/<input[^>]*checked[^>]*>Разрешаю передавать/);
    expect(html).toContain("включая уже потраченные токены");
    expect(html).toContain("сначала очистите код пула");
    expect(html).toContain("автооценка (≈)");
    expect(html).not.toMatch(/Начать замер|Есть несохранённые изменения|Счётчики Desktop не передаются/);
    expect(html).not.toMatch(
      /<input[^>]*disabled[^>]*>Автооценка|<select[^>]*disabled[^>]*><option value="observed"/,
    );
    const detail = render(group);
    expect(detail).toContain("Всего на Mac37 000≈7%");
    expect(detail).toContain("Для Hub включена передача суммы BB и Desktop с начала периода");
    expect(detail).toContain("Общий расход группы не используется");
    const bbOnly = renderHTML(
      { policy: { ...group.policy, includeDesktop: false, shareDesktop: false } },
      true,
    );
    expect(bbOnly).not.toContain("Разрешаю передавать");
    expect(bbOnly).toMatch(/<input[^>]*disabled[^>]*>Учитывать Codex Desktop/);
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
