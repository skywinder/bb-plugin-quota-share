import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { History } from "../history.js";
import type { Session } from "../types.js";
import { filterHistory, HistoryPanel } from "../ui/History.js";

const midnight = (day: number) => new Date(2026, 11, day).getTime();
const first: Session = {
  threadId: "a",
  session: "1",
  title: "<Demo>",
  model: "gemini",
  last: midnight(6),
  tokens: 60,
  input: 4,
  cacheRead: 40,
  cacheWrite: 6,
  output: 10,
  reasoning: 4,
};
const sessions = [
  first,
  { ...first, threadId: "b", session: "2", title: "ОТЧЁТ" },
  { ...first, model: "gpt" },
];
const data: History = {
  ...filterHistory(sessions, ""),
  start: midnight(1),
  end: midnight(7) + 3600_000,
  since: midnight(5) + 1,
  incomplete: true,
  days: [0, 0, 0, 0, 60, 120, 0].map((tokens, i) => ({ start: midnight(i + 1), tokens })),
};
const render = (override: Partial<History> = {}) =>
  renderToStaticMarkup(<HistoryPanel data={{ ...data, ...override }} openThread={() => {}} />);

describe("Local history view", () => {
  it("scales daily bars to the peak and distinguishes missing days from recorded zeros", () => {
    const html = render();
    expect(html.match(/data-missing="true"/g)).toHaveLength(4);
    expect(html).toContain("Неполная история · учёт с");
    expect(html).toContain("60 ток. · часть дня");
    expect(html).toContain("0 ток.");
    expect(html).toContain("height:50%");
    expect(html).toContain("height:100%");
    expect(html).toContain("Пик · ");
    expect(render({ since: data.start })).toContain("в журнале есть пропуски");
  });
  it("normalizes cache reads against all input, keeps reasoning in output and groups a multi-model session", () => {
    const html = render();
    expect(html).toContain("80%");
    expect(html).toContain("Выход · 30");
    expect(html).toContain("Сессии · 2");
    expect(html).toContain("Модели · 2");
    expect(html).toMatch(/&lt;Demo&gt;<\/button><strong>120<\/strong>/);
    expect(html).not.toContain("<Demo>");
  });
  it("recalculates search results across model or title matches", () => {
    expect(filterHistory(sessions, "  отчёт ")).toMatchObject({
      tokens: 60,
      models: [{ model: "gemini", tokens: 60 }],
    });
    expect(filterHistory(sessions, "GEM")).toMatchObject({
      tokens: 120,
      models: [{ model: "gemini", input: 8, cacheRead: 80, tokens: 120 }],
    });
    expect(filterHistory(sessions, "demo")).toMatchObject({
      tokens: 120,
      models: [{ model: "gemini" }, { model: "gpt" }],
    });
    expect(filterHistory(sessions, "absent")).toEqual({ tokens: 0, models: [], sessions: [] });
  });
  it("shows an empty local ledger without chart or invalid percentages", () => {
    const html = render({ sessions: [], tokens: 0, models: [], incomplete: false, days: [] });
    expect(html).toContain("За этот период нет записей");
    expect(html).not.toMatch(/Неполная|NaN|Infinity|<button/);
  });
});
