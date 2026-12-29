import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ThreadUsage, type ThreadView } from "../ui/ThreadUsage.js";

const example: ThreadView = {
  tokens: 12000,
  models: [
    {
      model: "sol",
      tokens: 9000,
      input: 1000,
      output: 2000,
      cacheRead: 5900,
      cacheWrite: 100,
      reasoning: 500,
    },
    {
      model: "terra",
      tokens: 3000,
      input: 2000,
      output: 1000,
      cacheRead: 0,
      cacheWrite: 0,
      reasoning: 0,
    },
  ],
  turnCount: 1,
  turns: [{ at: Date.UTC(2026, 11, 1), tokens: 9000, models: [{ model: "sol", tokens: 9000 }] }],
  unlinkedTokens: 3000,
  periods: [
    { label: "Codex · 5h", portion: 12, budget: false },
    { label: "Codex · 7d", portion: 2, budget: true },
  ],
  paused: null,
};

function render(update: Partial<ThreadView> = {}, busy = false) {
  return renderToStaticMarkup(
    <ThreadUsage data={{ ...example, ...update }} act={async () => {}} busy={busy} open={() => {}} />,
  )
    .replace(/<style>.*?<\/style>/s, "")
    .replace(/\s+/g, " ");
}

describe("Thread side panel", () => {
  it("keeps model shares and reasoning within output distinct without raw counters", () => {
    const page = render();
    expect(page).not.toContain("12,000");
    expect(page).toContain("75% of thread activity");
    expect(page).toContain("25% of thread activity");
    expect(page).toContain("width:75%");
    expect(page).toContain("width:25%");
    expect(page).toContain("Uncached input");
    expect(page).toContain("Includes reasoning");
    expect(page).toContain('aria-expanded="false"');
    expect(page).toContain("Unlinked · 25% of thread");
    expect(page).toContain("All quotas");
  });
  it("shows each provider once and never adds overlapping periods", () => {
    const page = render();
    expect(page.match(/Codex/g)).toHaveLength(1);
    expect(page).toContain("≈12% limit");
    expect(page).toContain("2% budget");
    expect(page).not.toMatch(/14%|≈2% budget/);
  });
  it("keeps a pending override available even when no tokens have arrived", () => {
    const empty = { tokens: 0, models: [], turnCount: 0, unlinkedTokens: 0, periods: [], turns: [] };
    const page = render(empty);
    expect(page).toContain("No usage yet");
    expect(page).not.toMatch(/Infinity|NaN|Turns|Thread share|Continue once/);
    const paused = {
      threadId: "thread",
      title: "thread",
      reason: "Paused",
      state: "queued" as const,
      count: 1,
    };
    expect(render({ ...empty, paused })).toContain("Continue once");
    expect(render({ ...empty, paused }, true)).toMatch(/disabled=""[^>]*>Continue once/);
    expect(render({ paused: { ...paused, state: "pending" } })).not.toContain("Continue once");
  });
});
