import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { Stat } from "../types.js";
import { percent, portionPercent } from "../ui/format.js";
import { Breakdown, usageShares } from "../ui/Usage.js";
import { TokenMix } from "../ui/TokenMix.js";

const row: Stat = {
  model: "sol",
  tokens: 1000,
  input: 100,
  cacheRead: 650,
  cacheWrite: 50,
  output: 200,
  reasoning: 40,
};

it("uses personal consumption for both tabs, including spend outside the device", () => {
  const models = [
    { ...row, portion: 3 },
    { ...row, model: "terra", portion: 1 },
  ];
  const sessions = models.map((m, i) => ({
    ...m,
    threadId: String(i),
    title: "Thread " + i,
    last: 1000,
  }));
  for (const list of [sessions, undefined]) {
    const html = renderToStaticMarkup(<Breakdown models={models} sessions={list} personalUsed={8} />);
    const summaries = html.match(/<summary.*?<\/summary>/g)!;
    expect(html).toContain("Plan<span");
    expect(html).toContain("(My usage)");
    expect(html).not.toContain(">Tokens<");
    expect(summaries[0]).not.toContain("1,000");
    expect(summaries[0]).toContain("≈3%</strong>");
    expect(summaries[0]).toContain("(37.5%)");
    expect(summaries[1]).toContain("≈1%</strong>");
    expect(summaries[1]).toContain("(12.5%)");
    expect(summaries.join("")).not.toMatch(/Input|Output|cache|of plan|of budget/);
  }
});

it("distinguishes small plan contributions from zero and unmeasured rows", () => {
  const models = [
    { ...row, model: "measured", portion: 0.044 },
    { ...row, model: "tiny", portion: 0.002 },
    { ...row, model: "free", portion: 0 },
    row,
  ];
  const html = renderToStaticMarkup(<Breakdown models={models} personalUsed={10} />);
  const summaries = html.match(/<summary.*?<\/summary>/g)!;
  expect(summaries[0]).toContain('aria-label="Plan ≈0.04% · My usage 0.4%"');
  expect(summaries[1]).toContain("≈&lt;0.01%</strong>");
  expect(summaries[1]).toContain("(&lt;0.1%)");
  expect(summaries[2]).toContain("0% · My usage 0%");
  expect(summaries[3]).toContain(">—</strong>");
  expect(summaries[3]).not.toContain("0%");
});

it("keeps the estimate marker on rounded percentage bounds", () => {
  expect(percent(0.05, true)).toBe("≈<0.1%");
  expect(percent(99.96, true)).toBe("≈<100%");
  expect(portionPercent(0.003, true)).toBe("≈<0.01%");
  expect(portionPercent(99.997, true)).toBe("≈<100%");
  expect(portionPercent(0.003, false)).toBe("<0.01%");
});

it("keeps history and unknown personal totals on a single explicit scale", () => {
  const models = [{ ...row, portion: 3, weighted: 2 }];
  const history = renderToStaticMarkup(<Breakdown models={models} personalUsed={8} historyTokens={4000} />);
  expect(history).toContain("My activity");
  expect(history).toContain(">25%</strong>");
  for (const personalUsed of [null, 0]) {
    const html = renderToStaticMarkup(<Breakdown models={models} personalUsed={personalUsed} />);
    expect(html).toContain("Est. usage");
    expect(html + history).not.toMatch(/NaN|Infinity|My usage|Plan/);
  }
});

it("uses every model before pagination, retains the period total on search and marks unknown rates", () => {
  const models = Array.from({ length: 10 }, (_, i) => ({
    ...row,
    model: "m" + i,
    weighted: 1,
  }));
  const html = renderToStaticMarkup(<Breakdown models={models} />);
  expect(html).toContain("Est. usage");
  expect(html.match(/>10%<\/strong>/g)).toHaveLength(8);
  expect(usageShares([...models, row]).share(row)).toBeNull();
  expect(usageShares(models, null, 20000).share(models[0])).toBe(5);
  expect(usageShares([{ ...row, tokens: 0 }]).share(row)).toBeNull();
});

it("draws mutually exclusive token segments with percentages and skips empty categories", () => {
  const mix = renderToStaticMarkup(<TokenMix row={row} />);
  expect(mix).toContain('aria-label="Token composition"');
  expect(mix).toContain("Output <b>16%</b>");
  expect(mix).toContain("Reasoning <b>4%</b>");
  expect(mix).toContain("Cache read <b>65%</b>");
  expect(mix).not.toContain("650");
  const widths = Array.from(mix.matchAll(/width:([\d.]+)%/g), (m) => Number(m[1]));
  expect(widths.reduce((a, b) => a + b, 0)).toBeCloseTo(100);
  expect(renderToStaticMarkup(<TokenMix row={{ ...row, reasoning: 0 }} />)).not.toContain("Reasoning");
  expect(
    renderToStaticMarkup(
      <TokenMix row={{ input: 0, cacheRead: 0, cacheWrite: 0, output: 0, reasoning: 0 }} />,
    ),
  ).not.toMatch(/NaN|Infinity/);
});

it("preserves known budget points when unpriced usage prevents a personal total", () => {
  const models = [
    { ...row, portion: 6, weighted: 5 },
    { ...row, model: "unrated" },
  ];
  const html = renderToStaticMarkup(<Breakdown models={models} personalUsed={null} budget />);
  expect(html).toContain("Budget 6% · My usage —");
  expect(html).not.toMatch(/Est. usage|100%|NaN|Infinity/);
  expect(html).toContain(">—</strong>");
});
