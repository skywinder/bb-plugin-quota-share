import { renderToStaticMarkup } from "react-dom/server";
import { it, expect } from "vitest";
import type { CompactWindow, CompactSnapshot } from "../types.js";
import {
  IconButton,
  Mini,
  UsageBar,
  UsageGrid,
  grouped,
  periodName,
  remaining,
  badge,
  priority,
} from "../ui/Compact.js";

const now = Date.UTC(2026, 11, 25, 9);
const peer = (color: number, used: number | null) => ({ name: "P" + color, color, used });
const codex: CompactWindow = {
  id: "weekly",
  subscription: "one",
  provider: "codex",
  label: "Weekly limit",
  start: now - 60000,
  end: now + 3 * 86400000,
  asOf: now,
  stale: false,
  total: 97,
  used: 71.94,
  personalUsed: 71.94,
  cap: 50,
  allowance: 50,
  source: "automatic",
  blocked: true,
  shared: false,
  action: "wait",
  estimated: true,
  others: null,
  me: null,
  partial: true,
  tokens: 78000000,
  budgetWeighted: false,
};
const other = {
  ...codex,
  provider: "antigravity-plus",
  subscription: "another",
  total: 0,
  used: null,
  personalUsed: null,
  source: "unknown" as const,
  blocked: false,
  partial: false,
  estimated: false,
};
const many = [
  codex,
  ...["Gemini 5h", "Claude/GPT 7d", "Gemini 7d", "Claude/GPT 5h"].map((label, i) => ({
    ...other,
    id: "x" + i,
    label,
    end: i === 2 ? now + 7200000 : null,
  })),
];
const data = (windows: CompactWindow[]): CompactSnapshot => ({
  windows,
  now,
  paused: 0,
  attention: false,
});
const render = (windows: CompactWindow[], folded = false) =>
  renderToStaticMarkup(<UsageGrid windows={windows} now={now} onSelect={() => {}} folded={folded} />);
it("shows apps within my quota and never stacks them on top of my total", () => {
  const w = {
    ...codex,
    shared: true,
    total: 20,
    me: 12,
    peers: [peer(1, 6)],
    others: 2,
    apps: { bb: 10, desktop: 1.4, hermes: 0.6 },
  };
  for (const frame of [w, { ...w, savedAt: now - 60000, latestTotal: 21 }]) {
    const html = render([frame]);
    expect(text(html)).toContain("Me ≈11.4% Hermes ≈0.6% P1 ≈6% Others ≈2%");
    expect(html).toContain('title="Hermes ≈0.6%"');
    expect(html).toContain('class="aq-source-2" title="Hermes ≈0.6%" style="width:0.6%"');
    expect(html).not.toContain("width:12%");
    expect(html).toContain("width:0.6%");
    expect(text(html)).toContain("Others ≈2%");
  }
  expect(text(render([{ ...w, me: 11 }]))).not.toContain("Hermes");
});

const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

it("shows the dated Hermes estimate or a confirmed zero and omits a missing estimate", () => {
  const w = { ...codex, shared: true, total: 20, me: 12, others: 8, hermesTokens: 0 };
  expect(text(render([w]))).not.toMatch(/Hermes|Pending/);
  expect(text(render([{ ...w, hermesEstimate: 0 }]))).toContain("Hermes 0%");
  const history = { ...w, previous: { at: now - 10000, hermes: 0.75 } };
  expect(text(render([history]))).toContain("Hermes ≈0.8% · Last reading");
  expect(text(render([{ ...history, hermesEstimate: 0 }]))).not.toContain("Last reading");
});

it("keeps guest agents outside my quota and omits them when folded", () => {
  const snapshot = {
    ...data([codex]),
    guestsCurrent: true,
    guests: [{ name: "Lab", hue: 23, tokens: 12400, requests: 2, lastSeen: now }],
  };
  const html = renderToStaticMarkup(<Mini data={snapshot} open={() => {}} />);
  expect(text(html)).toContain("Hermes · 7d · Separate Lab Active");
  expect(html).toContain("hsl(23 78% 57%)");
  expect(renderToStaticMarkup(<Mini data={snapshot} open={() => {}} initialFold />)).not.toContain("Lab");
});

it("separates an idle Hermes heartbeat from a missing heartbeat, an outage and a stale Hub", () => {
  const guest = (lastSeen: number | null, requests = 0, guestsCurrent = true, failed = false) =>
    renderToStaticMarkup(
      <Mini
        data={{
          ...data([]),
          guestsCurrent,
          guests: [{ name: "Lab", hue: 23, tokens: 0, requests, lastSeen }],
        }}
        open={() => {}}
        failed={failed}
      />,
    );
  expect(text(guest(now - 120000))).toContain("Lab No usage in 7 days");
  expect(guest(now)).toContain('title="Lab · Online · No usage in 7 days"');
  expect(text(guest(null))).toContain("Lab Waiting for agent");
  expect(text(guest(now - 120001, 2))).toContain("Lab Offline");
  expect(guest(now - 120001)).toContain("Offline · Last seen");
  for (const stale of [guest(now, 2, false), guest(now, 2, true, true), guest(now + 5001)]) {
    expect(stale).not.toMatch(/Lab · (Online|Offline)|Lab Active|No usage in 7 days/);
    expect(stale).toMatch(/Last seen|Presence unavailable/);
  }
});

it("compacts window names and groups only by subscription, never adding overlapping periods", () => {
  expect(periodName(codex)).toEqual({ family: "", period: "7d" });
  expect(periodName({ ...codex, label: "Codex 5 часов" })).toEqual({
    family: "",
    period: "5h",
  });
  expect(periodName({ ...codex, label: "Claude/GPT 7d" })).toEqual({
    family: "Claude/GPT",
    period: "7d",
  });
  expect(periodName({ ...codex, label: "Team Standard" }).period).toBe("Team Standard");
  const rows = grouped([...many, { ...codex, id: "dup", subscription: "two" }]);
  expect(rows.map((g) => g.rows.length)).toEqual([1, 4, 1]);
  expect(rows[0].hint).not.toBe(rows[2].hint);
  expect(rows[1].rows.map((w) => w.label)).toEqual([
    "Gemini 5h",
    "Gemini 7d",
    "Claude/GPT 7d",
    "Claude/GPT 5h",
  ]);
  const html = render(many);
  expect(html.match(/<button [^>]*class="aq-line/g)).toHaveLength(5);
  expect(text(html).match(/Antigravity\+/g)).toHaveLength(1);
  expect(text(html).match(/Claude\/GPT/g)).toHaveLength(1);
  expect(text(html)).toContain("Reset · Gemini 7d");
});

it("keeps provider and personal percentages separate, including overruns and unknowns", () => {
  expect(text(render([codex]))).toContain("97%");
  expect(text(render([other]))).toContain("0%");
  expect(render([{ ...codex, total: null }])).toContain("aq-missing");
  expect(text(render([{ ...codex, total: null }]))).not.toContain("0%");
  expect(badge(data(many))).toMatchObject({ text: "≈72%", tone: "critical" });
  expect(badge(data(many))?.label).toBe("Codex 7d · Paused · Mine ≈71.9% · Plan 97%");
  expect(badge(data([{ ...codex, stale: true }]))?.text).toBe("!");
  expect(badge(data([]))).toBeNull();
});

it("keeps one urgent row and its own reset when folded, preserves every row in the full widget", () => {
  const html = render(many, true);
  expect(html.match(/<button [^>]*class="aq-line/g)).toHaveLength(1);
  expect(text(html)).toContain("Reset · Codex 7d");
  const mini = renderToStaticMarkup(<Mini data={data(many)} open={() => {}} />);
  expect(text(mini)).toContain("≈71.9%");
  expect(mini).not.toContain("of 50%");
  expect(mini).toContain('aria-label="Collapse"');
  expect(mini).not.toMatch(/NaN|Infinity|weekly|private-thread/);
});

it("does not turn an old or local calendar reading into a live provider reset", () => {
  expect(remaining(null, now)).toBe("—");
  expect(remaining(now, now)).toBe("↻");
  expect(remaining(now + 61000, now)).toBe("2m");
  expect(remaining(now + 3900000, now)).toBe("1h 5m");
  expect(remaining(now + 90000000, now)).toBe("1d 1h");
  const expired = { ...codex, end: now };
  expect(priority([expired, other], now)).toBe(other);
  expect(text(render([expired]))).not.toContain("97%");
  expect(badge(data([expired]))).toBeNull();
  const local = {
    ...other,
    label: "UTC month",
    asOf: null,
    stale: true,
    total: null,
    end: now + 60000,
  };
  expect(text(render([local]))).toContain("Reset —");
  expect(text(render([local, codex]))).toContain("Reset · Codex");
});

it("keeps the BB rail and meter hovers short without discarding accessible detail", () => {
  const w = {
    ...codex,
    total: 99,
    personalUsed: 82.6,
    cap: 85,
    allowance: 85,
    blocked: false,
    warning: true,
    tokens: 903395468,
  };
  const label = "Codex 7d · Mine ≈82.6% · Plan 99%";
  expect(badge(data([w]))).toMatchObject({ label, tone: "warning" });
  expect(render([w])).toContain('title="' + label + '"');
  expect(render([w])).not.toContain("903,395,468");
  const mini = renderToStaticMarkup(<Mini data={data([w])} open={() => {}} />);
  for (const [, value] of mini.matchAll(/title="([^"]*)"/g)) {
    expect(value.length).toBeLessThan(48);
    expect(value).not.toMatch(/Checked|903,395,468|confidence|of my cap|Weekly limit/);
  }
});

it("keeps missing, stale, duplicate-account and budget hovers distinct", () => {
  const plan = { ...other, label: "Gemini 5h", total: 34 };
  expect(badge(data([plan]))?.label).toBe("Gemini 5h · Plan 34%");
  expect(badge(data([{ ...plan, stale: true }]))?.label).toBe("Gemini 5h · Stale");
  const fixed = {
    ...codex,
    partial: false,
    blocked: false,
    source: "budget" as const,
    total: null,
  };
  expect(badge(data([fixed]))?.label).toBe("Codex 7d · Budget 71.9%");
  const pair = data([fixed, { ...fixed, id: "other", subscription: "two" }]);
  expect(badge(pair)?.label).toContain("Codex #1 7d");
  expect(render(pair.windows)).toContain('title="Codex #2 7d');
  expect(badge(data([{ ...plan, label: "Very long ".repeat(30) }]))!.label.length).toBeLessThan(48);
});

it("draws my share inside the plan, the rest in grey and my quota as a tick", () => {
  const window = {
    ...codex,
    personalUsed: 42.5,
    cap: 85,
    total: 73,
    blocked: false,
    me: 42.5,
    others: 30.5,
  };
  const html = render([window]);
  expect(html).toContain('class="aq-me" title="Me ≈42.5%" style="width:42.5%"');
  expect(html).toContain('class="aq-rest" style="width:30.5%"');
  expect(html).toContain('class="aq-mark" style="left:85%"');
  const friends = render([{ ...window, peers: [peer(0, 10), peer(1, null)], others: null }]);
  expect(friends).toContain('class="aq-p0" title="P0 ≈10%" style="width:10%"');
  expect(friends).toContain('class="aq-unknown" style="width:20.5%"');
  expect(friends).not.toContain("aq-rest");
  // Shares above the provider reading contradict it, so none of them is drawn.
  const over = render([{ ...window, me: 60, peers: [peer(0, 20)], others: null }]);
  expect(over).not.toMatch(/aq-me|aq-p0|aq-rest/);
  expect(over).toContain('class="aq-unknown" style="width:73%"');
  const unknown = render([{ ...window, me: null, others: null }]);
  expect(unknown).not.toContain("aq-me");
  expect(unknown).toContain('class="aq-unknown" style="width:73%"');
  const bar = renderToStaticMarkup(
    <UsageBar
      total={60}
      cap={50}
      label="Plan"
      attributed
      parts={[
        { value: 20 },
        { value: 15, person: { name: "Ann", color: 1 } },
        { value: null, person: { name: "Bo", color: 2 } },
      ]}
    />,
  );
  expect(bar).toContain('aria-valuenow="60"');
  expect(bar).toContain('class="aq-p1" title="Ann ≈15%"');
  expect(bar).not.toContain("aq-p2");
  expect(bar).toContain('class="aq-rest" style="width:25%"');
});

it("names every person with their own color in the sidebar", () => {
  const people = Array.from({ length: 7 }, (_, i) => peer(Math.min(i, 5), i === 6 ? null : 1 + i));
  people[6].name = "Последний";
  const window = { ...codex, shared: true, peers: people, others: 0 };
  const mini = (folded: boolean) =>
    renderToStaticMarkup(
      <Mini
        data={{ now, attention: false, paused: 0, windows: [window] }}
        open={() => {}}
        initialFold={folded}
      />,
    );
  const html = mini(false);
  expect(html).toContain('class="qs-dot aq-p4"></i><span class="clip">P4</span><strong>≈5%</strong>');
  expect(html).toContain(
    'class="qs-dot aq-p5"></i><span class="clip">Последний</span><strong>Waiting</strong>',
  );
  const folded = mini(true);
  expect(text(folded)).toContain("Последний Waiting");
  expect(folded).toMatch(/aria-label="[^"]*Последний Waiting/);
  expect(text(folded)).toContain("P0 ≈1% P1 ≈2% P2 ≈3% P3 ≈4% P4 ≈5% P5 ≈6%");
});

it("never mixes token budgets with plan ticks or assigns usage to missing data", () => {
  expect(render([{ ...codex, source: "budget" }])).not.toContain('class="aq-mark');
  expect(render([{ ...codex, source: "budget" }])).not.toContain('class="aq-me');
  expect(render([{ ...codex, stale: true }])).not.toContain('class="aq-mark');
  expect(render([{ ...codex, total: null }])).not.toContain('class="aq-mark');
  expect(renderToStaticMarkup(<Mini data={{ ...data([]), hasHidden: true }} open={() => {}} />)).toContain(
    "Manage subscriptions",
  );
});

const disputed: CompactWindow = {
  ...codex,
  shared: true,
  split: "waiting",
  total: 40,
  me: 36,
  tokens: 60000,
  hermesTokens: 10000,
  peers: [{ ...peer(1, 15), tokens: 30000 }, peer(2, null)],
};

it("uses the same activity estimate in the badge and footer when reports conflict", () => {
  const nav = badge(data([disputed]));
  expect(nav?.text).toBe("≈24%");
  expect(nav?.label).toContain("Mine ≈24% by activity");
  expect(nav?.label).not.toContain("≈36%");
  expect(badge(data([{ ...disputed, tokenReportState: "delayed" }]))?.text).toBe("≈36%");
});

it.each([false, true])("shows a conflict and recorded activity separately with reversed roles %s", (owner) => {
  const row = {
    ...disputed,
    blocked: false,
    total: 42,
    me: owner ? 42 : 1.25,
    ownPartialEstimate: owner,
    separateEstimates: true,
    estimateConflict: true,
    tokens: owner ? 70_000 : 30_000,
    hermesTokens: undefined,
    peers: [{ ...peer(1, owner ? 1.25 : 42), tokens: owner ? 30_000 : 70_000, partialEstimate: !owner }],
  };
  for (const folded of [true, false]) {
    const html = render([row], folded);
    expect(html).toContain('class="aq-stamp warn">Separate estimates exceed the plan reading');
    expect(html).toContain(`class="aq-me" title="Me ${owner ? "70%" : "30%"} of recorded activity"`);
    expect(html).toContain(`class="aq-p1" title="P1 ${owner ? "30%" : "70%"} of recorded activity"`);
    expect(text(html)).toContain(owner
      ? "Plan estimates Me (partial) ≈42% P1 ≈1.3%"
      : "Plan estimates Me ≈1.3% P1 (partial) ≈42%");
    expect(html).not.toContain("Plan by activity");
  }
  const nav = badge(data([row]));
  expect(nav?.label).toContain(owner ? "Mine ≈42%" : "Mine ≈1.3%");
  expect(nav?.label).toContain("Separate estimates exceed the plan reading");
  expect(nav?.tone).toBe("warning");
});

it("keeps a neutral bar for a conflict without comparable activity", () => {
  const row = {
    ...disputed, blocked: false, total: 42, me: 1.25, separateEstimates: true, estimateConflict: true,
    hermesTokens: undefined, peers: [{ ...peer(1, 42), partialEstimate: true }],
  };
  for (const w of [row, { ...row, tokenReportState: "invalid" as const, peers: [{ ...row.peers[0], tokens: 30_000 }] }]) {
    for (const folded of [true, false]) {
      const html = render([w], folded);
      expect(html).toContain('class="aq-stamp warn">Separate estimates exceed the plan reading');
      expect(html).toContain('class="aq-unavailable" title="Usage attribution unavailable" style="width:42%"');
      expect(html).not.toMatch(/of recorded activity|class="aq-unknown"/);
      expect(text(html)).toContain("Me ≈1.3% P1 (partial) ≈42%");
    }
  }
  const unknown = render([{
    ...row, me: null, tokens: 0, peers: [{ ...peer(1, null), cap: 20 }],
    separateEstimates: undefined, estimateConflict: undefined,
  }]);
  expect(unknown).not.toMatch(/Separate estimates exceed|aq-unavailable|of recorded activity/);
  expect(text(unknown)).toContain("P1 Waiting · cap 20%");
  expect(text(unknown)).not.toContain("Pending");
});

it("shows one plan-based legend when member prices conflict or are missing", () => {
  for (const folded of [true, false]) {
    for (const [me, used] of [
      [36, 15],
      [null, null],
    ]) {
      const html = render(
        [{ ...disputed, me, peers: [{ ...disputed.peers![0], used }, peer(2, null)] }],
        folded,
      );
      expect(text(html)).toContain("Plan by activity Me ≈24% Hermes ≈4% P1 ≈12%");
      expect(html).toContain('class="aq-me" title="Me ≈24% of plan by activity" style="width:24%"');
      expect(html).toContain('class="aq-source-2" title="Hermes ≈4% of plan by activity" style="width:4%"');
      expect(html).toContain('class="aq-p1" title="P1 ≈12% of plan by activity" style="width:12%"');
      expect(html).toMatch(/aria-label="[^"]*Plan by activity[^"]*Me ≈24%[^"]*Hermes ≈4%[^"]*P1 ≈12%/);
      expect(text(html)).toContain("P2 Waiting");
      expect(html).not.toMatch(/class="aq-p2" title="P2 .*of plan by activity"/);
      expect(html).toContain('class="aq-mark" style="left:50%"');
      expect(html).toContain(">40%</span>");
      expect(text(html).match(/Me |Hermes |P1 /g)).toHaveLength(3);
      expect(html).not.toMatch(/Recorded activity|Plan estimates|≈36%|≈15%|Me —|P1 —/);
      expect(html).not.toMatch(/60,000|30K tok/);
    }
  }
});

it("keeps zero, unpriced and absent peer reports distinct in the activity legend", () => {
  const peers = [
    ...disputed.peers!,
    { ...peer(3, 0), tokens: 0 },
    { ...peer(4, null), tokens: 0 },
  ];
  for (const folded of [true, false]) {
    const html = render([{ ...disputed, peers }], folded);
    expect(text(html)).toContain("Plan by activity Me ≈24% Hermes ≈4% P1 ≈12% P2 Waiting P3 0%");
    expect(html).toMatch(/aria-label="[^"]*P2 Waiting[^"]*P3 0%/);
    expect(text(html)).not.toMatch(/P4|Pending/);
    expect(html).not.toMatch(/class="aq-p[234]" title="P[234] .*of plan by activity"/);
  }
});

it("omits unpriced local and Hermes estimates and keeps their measured zeros", () => {
  const peers = [1, 2].map((i) => ({ ...peer(i, null), tokens: 40000 }));
  const row = { ...disputed, tokens: 0, me: null, hermesTokens: 0, peers };
  expect(text(render([row]))).toContain("Plan by activity P1 ≈20% P2 ≈20%");
  expect(text(render([row]))).not.toMatch(/Hermes|Pending/);
  expect(text(render([{ ...row, me: 0, hermesEstimate: 0 }]))).toContain("Me 0% P1 ≈20% P2 ≈20% Hermes 0%");
});

it("uses activity for incomplete prices and keeps a complete split within meter rounding", () => {
  const row = {
    ...disputed,
    blocked: false,
    total: 20,
    me: 15,
    invitedCap: 85,
    hermesTokens: 0,
    peers: [{ ...peer(1, null), tokens: 40000, cap: 15 }],
  };
  for (const folded of [true, false]) {
    const html = render([row], folded);
    expect(html).toContain('class="aq-me" title="Me ≈12% of plan by activity" style="width:12%"');
    expect(text(html)).toContain("Plan by activity Me ≈12% P1 ≈8%");
    expect(html).not.toMatch(/Plan estimates|≈15%|of 15%|of 85%|of my cap/);
    const rounded = render([{ ...row, me: 12, peers: [{ ...row.peers[0], used: 8.3 }] }], folded);
    expect(rounded).not.toContain("Plan by activity");
    expect(rounded).toContain('class="aq-p1" title="P1 ≈8.3%"');
    expect(text(rounded)).toContain("Me ≈12% P1 ≈8.3%");
  }
});

it("uses the same extra colors for bar segments and member dots", () => {
  const peers = Array.from({ length: 8 }, (_, i) => ({ ...peer(i, null), tokens: 10000 }));
  const html = render([{ ...disputed, peers }]);
  for (const color of [6, 7]) {
    const tint = html.match(new RegExp('class="aq-p' + color + '"[^>]*background:([^"]+)'))?.[1];
    expect(tint).toMatch(/^hsl/);
    expect(html).toContain('class="qs-dot aq-p' + color + '" style="background:' + tint + '"');
  }
  expect(new Set([...html.matchAll(/background:(hsl[^"]+)/g)].map((m) => m[1])).size).toBe(2);
});

it("includes the last fresh poll but skips a late or future poll", () => {
  const view = (age: number) => render([{ ...disputed, start: now - 300000, asOf: now - age }]);
  expect(view(180000)).toContain("Plan by activity");
  expect(view(180001)).not.toContain("Plan by activity");
  expect(view(-1)).not.toContain("Plan by activity");
});

it("keeps a partial split with a valid sum when the app subtotals do not agree", () => {
  const html = render([
    {
      ...disputed,
      split: "partial",
      me: 20,
      apps: { bb: 10, desktop: 5, hermes: 2 },
    },
  ]);
  expect(html).not.toContain("Plan by activity");
  expect(html).toContain('class="aq-me" title="Me ≈20%" style="width:20%"');
  expect(html).toContain('class="aq-p1" title="P1 ≈15%" style="width:15%"');
  expect(html).toContain('class="aq-unknown" style="width:5%"');
});

it("marks delayed token reports and excludes reports outside the period", () => {
  const delayed = render([{ ...disputed, tokenReportState: "delayed" }], true);
  expect(text(delayed)).toContain("Reports delayed");
  expect(delayed).not.toContain("Plan by activity");
  expect(render([{ ...disputed, tokenReportState: "invalid" }])).not.toContain("Plan by activity");
});

it("never repaints valid, dated or unrelated readings from today's token ratios", () => {
  for (const change of [
    { me: 20, others: 5, hermesTokens: 0 },
    { savedAt: now - 10000, me: 20, latestTotal: 50 },
    { stale: true },
    { end: now },
    { approximateStart: true },
    { total: 0 },
    { total: null },
    { shared: false },
    { source: "budget" as const },
    { split: "incompatible" as const },
    { peers: [], hermesTokens: 0 },
  ]) {
    expect(render([{ ...disputed, ...change }])).not.toContain("Plan by activity");
  }
});

it("keeps the shared legend visible with no report and separates my local share from Others", () => {
  const row: CompactWindow = {
    ...codex,
    blocked: false,
    partial: false,
    shared: true,
    source: "unknown",
    used: null,
    personalUsed: null,
    cap: 85,
    total: 6,
    localEstimate: 1.61,
    me: 1.61,
    others: 4.39,
    peers: [{ name: "Sam", used: null, cap: 15, color: 0 }],
  };
  for (const folded of [false, true]) {
    const html = render([row], folded);
    expect(text(html)).toContain("Me (local) ≈1.6% Sam Waiting · cap 15% Others ≈4.4%");
    expect(html).toMatch(/aria-label="[^"]*Sam Waiting · cap 15%/);
    expect(html).toContain('class="aq-rest" style="width:4.39%"');
    const stale = render([{ ...row, stale: true }], folded);
    expect(text(stale)).toContain("Sam Waiting · cap 15%");
    expect(stale).toMatch(/aria-label="[^"]*Sam Waiting · cap 15%/);
    expect(stale).toMatch(/aria-label="[^"]*Stale[^"]*Checked/);
    expect(stale).not.toMatch(/aria-label="[^"]*(Plan 6%|Mine )/);
    expect(text(stale)).not.toMatch(/≈1.6%|≈4.4%/);
  }
});

it("marks refresh as busy without changing the button label or adding text", () => {
  const button = (busy: boolean) =>
    renderToStaticMarkup(<IconButton icon="refresh" label="Refresh" busy={busy} run={() => {}} />);
  const active = button(true);
  expect(active).toContain('aria-label="Refresh"');
  expect(active).toContain('aria-busy="true"');
  expect(active).toContain("disabled");
  expect(active).toContain("<svg");
  expect(text(active).trim()).toBe("");
  expect(button(false)).not.toContain("disabled");
});

it("shows saved shares and an always-visible refresh control, even in the folded rail", () => {
  const row: CompactWindow = {
    ...codex,
    shared: true,
    blocked: false,
    me: 5,
    peers: [peer(0, 1)],
    others: 5,
    total: 11,
  };
  const view = (w: CompactWindow, folded = false) =>
    renderToStaticMarkup(
      <Mini data={data([w])} initialFold={folded} open={() => {}} refresh={async () => {}} />,
    );
  for (const folded of [false, true]) {
    const html = view({ ...row, stale: true, savedAt: now - 1000 }, folded);
    expect(text(html)).toContain("Last reading");
    expect(html).toContain('aria-label="Refresh"');
    expect(html).toContain('class="aq-me" title="Me ≈5%"');
    expect(html).toContain('class="aq-p0" title="P0 ≈1%"');
    expect(html).not.toContain("aq-missing");
  }
  for (const folded of [true, false]) expect(view(row, folded)).toContain('aria-label="Refresh"');
  const missing = { ...row, me: null, others: null };
  expect(view(missing)).toContain("Usage split unavailable");
  expect(view({ ...missing, split: "incompatible" })).toContain("Check plan settings");
  expect(view({ ...missing, split: "waiting" })).toContain("No matching usage reports");
  expect(view({ ...missing, incomplete: true })).toContain("Gaps in local usage");
  expect(view({ ...missing, stale: true })).toContain("Provider reading out of date");
  const advanced = view({ ...row, savedAt: now - 1000, latestTotal: 18 });
  expect(advanced).toContain('class="aq-unknown" style="width:7%"');
  expect(advanced).toContain(">18%</span>");
  expect(advanced).toContain('class="aq-rest" style="width:5%"');
  const local = view({ ...row, partialLocal: true, localEstimate: 5, incomplete: true });
  expect(local).toContain("Partial local estimate · No recent peer report");
  expect(local).not.toContain("Waiting for update");
});

it("does not round a 1999:1 activity split to the entire plan", () => {
  const row = {
    ...codex,
    total: 100,
    shared: true,
    tokens: 1999,
    peers: [{ ...peer(1, null), tokens: 1 }],
  };
  expect(text(render([row]))).toContain("Plan by activity Me ≈&lt;100% P1 ≈&lt;0.1%");
  const nav = badge(data([row]));
  expect(nav?.text).toBe("≈<100%");
  expect(nav?.label).toContain("Mine ≈<100% by activity");
  expect(badge(data([{ ...codex, total: 100, personalUsed: 99.5 }]))?.text).toBe("≈<100%");
  expect(badge(data([{ ...codex, total: 100, personalUsed: 100 }]))?.text).toBe("≈100%");
});

it("uses the same activity basis for Hermes as for members in a partial report", () => {
  const w = {
    ...codex,
    shared: true,
    me: null,
    hermesTokens: 17000000,
    hermesEstimate: 1.15,
    split: "waiting" as const,
    peers: [{ ...peer(1, null), tokens: 66000000, cap: 15 }, peer(2, null)],
  };
  for (const folded of [false, true]) {
    const html = render([w], folded);
    expect(text(html)).toContain("Plan by activity Me ≈47% Hermes ≈10.2% P1 ≈39.8%");
    expect(text(html).match(/Hermes/g)).toHaveLength(1);
    expect(html).not.toMatch(/Recorded activity|Plan estimates|≈1.15%|66,000,000|P2 —/);
  }
});

it("keeps separate calibrated device, Hermes and member percentages even when folded", () => {
  const row = {
    ...codex,
    shared: true,
    selfName: "Sky",
    me: 19.75,
    modelEstimate: true,
    total: 24,
    others: 1.5,
    apps: { bb: 17, desktop: 1.5, hermes: 1.25 },
    peers: [{ ...peer(1, 2.75), tokens: 2000000 }],
    split: "waiting" as const,
  };
  for (const folded of [false, true]) {
    const html = render([row], folded);
    expect(text(html)).toContain("Sky ≈18.5% Hermes ≈1.25% P1 ≈2.75% Others ≈1.5%");
    expect(text(html)).not.toMatch(/pending|19.75%/i);
    expect(html).not.toContain("78M tokens");
    expect(html).toMatch(/aria-label="[^"]*Hermes ≈1\.25%[^"]*P1 ≈2\.75%/);
  }
});

it("splits a 60% plan reading into two 30% estimates for equal activity", () => {
  const w = {
    ...disputed,
    total: 60,
    me: null,
    hermesTokens: 0,
    tokens: 40_000,
    peers: [{ ...peer(0, null), tokens: 40_000 }],
  };
  const html = render([w]);
  expect(html).toContain('title="Me ≈30% of plan by activity" style="width:30%"');
  expect(html).toContain('title="P0 ≈30% of plan by activity" style="width:30%"');
  expect(text(html)).toContain("Plan by activity Me ≈30% P0 ≈30%");
  expect(html).not.toMatch(/Me 50%|P0 50%|40,000|40K|Recorded activity/);
});

it("marks new activity separately from a dated zero, even folded", () => {
  const row = {
    ...disputed,
    savedAt: now - 10_000,
    me: 12,
    others: 28,
    hermesTokens: 0,
    peers: [{ ...peer(0, 0), newActivity: true }],
  };
  for (const folded of [false, true]) {
    const html = render([row], folded);
    expect(text(html)).toContain("P0 New activity");
    expect(text(html)).toContain("Last reading");
    expect(html).not.toMatch(/P0 0%|Plan by activity/);
  }
});

it("shows Sky and Avd against the whole plan in the compact legend, tooltips and accessible name", () => {
  const row = {
    ...disputed,
    total: 12,
    selfName: "Sky",
    me: null,
    tokens: 50_000,
    hermesTokens: 0,
    peers: [{ name: "Avd", color: 1, used: null, tokens: 10_000, cap: 15 }],
  };
  for (const folded of [false, true]) {
    const html = render([row], folded);
    expect(text(html)).toContain("Plan by activity Sky ≈10% Avd ≈2%");
    expect(html).toMatch(/aria-label="[^"]*Plan by activity[^"]*Sky ≈10%[^"]*Avd ≈2%/);
    for (const [name, share] of [
      ["Sky", 10],
      ["Avd", 2],
    ] as const) {
      const segment = html.match(
        new RegExp('title="' + name + " ≈" + share + '% of plan by activity" style="width:([0-9.]+)%'),
      );
      expect(Number(segment?.[1])).toBeCloseTo(share);
    }
    expect(html).not.toMatch(/83\.3%|16\.7%|Recorded activity|of 15%/);
  }
});

it("keeps an estimate marker on small nonzero plan shares in both rail modes", () => {
  const row = {
    ...disputed,
    total: 5,
    me: null,
    tokens: 99_000,
    hermesTokens: 0,
    peers: [{ ...peer(1, null), tokens: 1000 }],
  };
  for (const folded of [false, true]) {
    const html = render([row], folded);
    expect(text(html)).toContain("P1 ≈&lt;0.1%");
    expect(html).toContain('title="P1 ≈&lt;0.1% of plan by activity" style="width:0.05%"');
    expect(html).toMatch(/aria-label="[^"]*P1 ≈&lt;0\.1%/);
    expect(html).not.toMatch(/P1 ≈?0%|P1 1%|P1 —/);
  }
});

it.each([false, true])("keeps only dated labels without a current meter (folded %s)", (folded) => {
  const row = {
    ...disputed, me: null, previous: { at: now - 30000 }, total: null, hermesTokens: 0,
    peers: [{ ...peer(1, null), tokens: 10000, previousUsed: 17 }, { ...peer(2, null), cap: 20 }],
  };
  for (const w of [row, { ...row, total: 49, stale: true }, { ...row, asOf: null }]) {
    const html = render([w], folded);
    expect(text(html)).toMatch(/P1 ≈17% · Last reading \d\d:\d\d/);
    expect(text(html)).toContain("P2 Waiting · cap 20%");
    expect(html).not.toMatch(/Me 0%|Pending|Recorded activity|Plan by activity|of recorded activity/);
    const mine = render([{ ...w, previous: { ...w.previous, me: 6 }, peers: [] }], folded);
    expect(text(mine)).toMatch(/Me ≈6% · Last reading \d\d:\d\d/);
    expect(render([{ ...w, end: now }], folded)).not.toContain("Last reading");
  }
});

it("keeps dated plan estimates and waiting caps apart from recorded activity", () => {
  const row = {
    ...disputed, me: null, previous: { at: now - 30000, me: 5 }, hermesTokens: 0,
    peers: [
      { ...peer(1, null), tokens: 10000, previousUsed: 11 },
      { ...peer(2, null), cap: 20, previousUsed: 8 },
    ],
  };
  for (const w of [row, { ...row, tokenReportState: "delayed" as const }]) {
    const html = text(render([w], true));
    expect(html).toContain("Me ≈5% · Last reading");
    expect(html).toContain("P1 ≈11% · Last reading");
    expect(html).toMatch(/P2 ≈8% · Last reading \d\d:\d\d · Waiting · cap 20%/);
    expect(html).not.toMatch(/Plan by activity|Pending/);
    if (w === row) expect(html).toContain("Recorded activity");
  }
});
