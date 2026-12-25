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
    expect(text).toContain("доступно не более 4% лимита на всех");
    expect(text).toContain("Низкая точность");
    expect(text).toContain("Только наблюдение");
    expect(render({ windows: [{ ...w, stale: true }] })).not.toContain("доступно не более");
    expect(render({ windows: [{ ...sample, total: 96, source: "budget" }] })).not.toContain(
      "доступно не более",
    );
  });
  it("keeps percentages of consumed usage, personal quota and device allowance distinct", () => {
    const html = render();
    expect(html).toContain("Моя доля в уже потраченном · ≈40%");
    expect(html).toContain("≈48%");
    expect(html).toContain("Лимит компьютера · ≈45%");
    expect(html).toContain("&lt;script&gt;");
    expect(html).not.toContain("<script>");
  });
  it("withholds the personal fraction until the provider reading covers local usage", () => {
    const window = { ...sample, total: 31, personalUsed: 11, used: 11 };
    const fraction = "Моя доля в уже потраченном";
    expect(render({ windows: [window] })).toContain(fraction + " · ≈35,5%");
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
      expect(html).toContain("Доля в общем расходе неизвестна");
    }
  });
  it("flags an estimated window start and incomplete attribution", () => {
    const html = render({
      windows: [{ ...sample, end: null, approximateStart: true, incomplete: true }],
    });
    expect(html).toContain("Начало периода ≈");
    expect(html).toContain("Неполный учёт");
    expect(html).toContain("Остаток может быть завышен");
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
    expect(view.replace(/\s/g, "")).toContain("100%бюджета=2222токенов");
    const settings = render({ windows }, true);
    expect(settings).toContain("7d · токены");
    expect(settings).toContain("5h · токены");
    expect(settings).not.toContain("Other · токены");
    expect(settings).toContain("Веса токенов для калибровки");
    expect(settings).not.toContain("Есть несохранённые изменения");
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
    expect(html).toContain("33,3% токенов группы");
    expect(html).toContain("66,7% токенов группы");
    expect(html).toContain("Моя доля в уже потраченном · ≈40%");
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
    expect(html).toContain("≈12% из 50% · осталось ≈38%");
    expect(html).toContain("Квота · alex · ≈24%");
    expect(html).toContain("Моя квота · нет данных");
    expect(html).toContain("Лимит компьютера · нет данных");
    const unavailable = render({ windows: [{ ...unknown, members: [{ ...peer, used: null }] }] });
    expect(unavailable).toContain("Квота · alex · нет данных");
    expect(unavailable).not.toContain("осталось ≈50%");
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
    expect(fixed).toContain("Участники · бюджет токенов");
    expect(fixed).toContain("моего бюджета токенов");
    expect(fixed).toContain("12% из 50% · осталось 38%");
    expect(fixed).not.toContain("≈12%");
  });

  it("keeps unknown and token-based usage separate from provider charges", () => {
    expect(render({ windows: [] })).toContain("Пока нет данных");
    expect(render({ windows: [{ ...sample, total: 0 }] })).not.toMatch(/Infinity|NaN/);
    const html = render({
      windows: [{ ...sample, source: "budget", policy: { ...sample.policy, budget: 100000 } }],
    });
    expect(html).toContain("Доля в расходе провайдера неизвестна");
    expect(html).not.toContain("Моя доля в уже потраченном");
    expect(render({ windows: [{ ...sample, stale: true }] })).toContain("Устарело");
  });
  it("offers an explicit one-turn override only for queued or confirmed stops", () => {
    const pause = (state: Pause["state"]) =>
      render({ paused: [{ threadId: "abc", title: "A", reason: "Порог", state, count: 1 }] });
    for (const state of ["queued", "stopped"] as const)
      expect(pause(state)).toContain("Продолжить один раз");
    for (const state of ["stopping", "pending", "unconfirmed"] as const)
      expect(pause(state)).not.toContain("Продолжить один раз");
  });
  it("keeps a usable local dashboard and opt-in, masked Hub pairing", () => {
    const html = render({}, true);
    expect(html).toContain("Одноразовое приглашение");
    expect(html).toContain('type="password"');
    expect(html).toContain("этому устройству доступно 40%");
    expect(html).not.toContain("Код общей подписки");
    const connected = render(
      {
        hub: { member: "alice", device: "mac", url: "https://example.org", lastSync: now, error: null },
      },
      true,
    );
    expect(connected).toContain("Код общей подписки");
    expect(connected).toContain("Отключить устройство");
    expect(connected).not.toContain("Одноразовое приглашение");
  });
});
