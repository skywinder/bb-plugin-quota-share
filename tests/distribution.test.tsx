import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Dashboard, Member, QuotaWindow } from "../types.js";
import { Distribution } from "../ui/Distribution.js";
import { UsageGrid } from "../ui/Compact.js";
import { dateTime } from "../ui/format.js";
import { activityReportState, distribution, panelUsage, hermesEstimate } from "../distribution.js";

const now = Date.UTC(2026, 11, 25);
const hub = {
  member: "owner",
  device: "mac",
  url: "https://example.org",
  lastSync: now,
  error: null,
  roster: [{ pool: "test", publisher: "guest", members: [] }],
};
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
const view = (p: { w: QuotaWindow; now: number; hub: Dashboard["hub"] }) => (
  <Distribution panel={panelUsage(p)} w={p.w} hub={p.hub} />
);
const props = (override: Partial<QuotaWindow> = {}) => ({ w: { ...window, ...override }, now, hub });
const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
const render = (override: Partial<QuotaWindow> = {}) => text(renderToStaticMarkup(view(props(override))));

describe("provider usage distribution", () => {
  it.each(["partial", "weighted"] as const)("retains current %s estimates with dated gaps", (split) => {
    const p = props({
      split, total: 50, asOf: now, cap: 40,
      members: [
        { ...me, cap: 40 }, { ...peer, cap: 40 },
        { ...peer, member: "visitor", cap: 20, used: null },
      ],
      savedSplit: { at: now - 120000, total: 30, shares: [10, 8, 2] },
    });
    const display = panelUsage(p);
    expect(display.saved).toBeUndefined();
    expect(display.d).toMatchObject({ me: 23, others: null, peers: [{ used: 11 }, { used: null }] });
    const row = { ...p.w, ...display.d, action: "wait" as const, estimated: true, partial: false, budgetWeighted: false,
      previous: { at: p.w.savedSplit!.at }, peers: display.d.peers.map((m) => m.member === "visitor" ?
        { ...m, previousUsed: 2 } : m) };
    for (const html of [
      renderToStaticMarkup(<Distribution {...p} panel={display} />),
      renderToStaticMarkup(<UsageGrid windows={[row]} now={now} onSelect={() => {}} />),
    ]) {
      expect(text(html)).toMatch(/visitor ≈?2%/);
      expect(html).toContain(`title="Saved · ${dateTime(p.w.savedSplit!.at)}"`);
      expect(html).not.toContain("Last reading");
      expect(text(html)).toMatch(/Me ≈?23%/);
      expect(text(html)).toMatch(/guest ≈?11%/);
    }
    p.w.members[1].lastSeen = now - 121000;
    expect(panelUsage(p).d).toMatchObject({ me: 23, others: null, peers: [{ used: null }, { used: null }] });
  });
  it.each([true, false])("prefers a direct self price over retained apps with an active peer (owner %s)", (owner) => {
    const current = owner ? me : peer;
    const other = owner ? peer : me;
    const p = props({
      split: "waiting", total: 50, modelEstimate: true, apps: { bb: 8, desktop: 2 }, personalUsed: null,
      members: [
        { ...current, used: null, independent: 12 },
        { ...other, used: null },
      ],
    });
    p.hub = { ...hub, member: current.member };
    expect(distribution(p)).toMatchObject({ me: 12, others: null, separateEstimates: true });
    p.w.members[1].independent = 39;
    const scaled = distribution(p);
    expect(scaled).toMatchObject({ scale: 50 / 51, others: null });
    expect(scaled.me).toBeCloseTo(12 * 50 / 51);
    expect(scaled.peers[0].used).toBeCloseTo(39 * 50 / 51);
    p.w.members[1].lastSeen = p.w.asOf;
    p.w.members[0].tokens = p.w.tokens;
    expect(activityReportState(p)).toBeUndefined();
    p.w.members[0].tokens++;
    expect(activityReportState(p)).toBe("invalid");
    expect(distribution(p).me).toBe(scaled.me);
  });
  it.each([now, now - 2000])("uses one Hub projection for both viewers across the poll at %s", (asOf) => {
    const model = "gpt-6.3-astra";
    const members = [
      { ...me, lastSeen: now - 1000, tokens: 100, used: null, independent: 36 },
      { ...peer, lastSeen: now - 1000, tokens: 5, used: null, independent: 15, projected: true,
        models: [{ model, tokens: 5 }] },
    ];
    // The owner's local model average would price the guest at 1.8.
    // The guest's local estimate and retained app split also disagree with the Hub.
    for (const [viewer, modeled] of [[members[0], true], [members[1], false], [members[1], true]] as const) {
      const owner = viewer.member === me.member;
      const p = props({
        asOf, members, total: 40, split: "waiting", source: "unknown", used: null, personalUsed: null,
        tokens: viewer.tokens, localEstimate: owner ? 36 : 2,
        ...(modeled && { modelEstimate: true, apps: { bb: owner ? 36 : 2, desktop: 0 } }),
        models: [{ model, portion: 36, tokens: 100, input: 100, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0 }],
      });
      p.hub = { ...hub, member: viewer.member, roster: [{ pool: "test", publisher: me.member, members: [] }] };
      const original = structuredClone(p.w);
      const { d } = panelUsage(p);
      expect(d.scale).toBeCloseTo(40 / 51);
      expect(d.me).toBeCloseTo((owner ? 36 : 15) * 40 / 51);
      expect(d.peers[0].used).toBeCloseTo((owner ? 15 : 36) * 40 / 51);
      expect(d.me! + d.peers[0].used!).toBeCloseTo(40);
      expect(d.others).toBeNull();
      expect(p.w).toEqual(original);
    }
  });
  it.each([false, true])("scales only known prices even with a missing third price (reversed %s)", (reversed) => {
    for (const delayed of [true, false]) {
      const mine = reversed ? 11 : 23;
      const p = props({
        asOf: now, total: 30, personalUsed: mine, used: mine, cap: 40, tokens: reversed ? peer.tokens : me.tokens,
        members: [
          { ...me, cap: 40, used: 23 },
          { ...peer, cap: 40, used: 11 },
          { ...peer, member: "visitor", cap: 20, lastSeen: delayed ? now - 121000 : now, used: null },
        ],
      });
      if (reversed) p.hub = { ...hub, member: peer.member };
      const { d } = panelUsage(p);
      expect(d).toMatchObject({
        scale: 30 / 34, others: null, separateEstimates: true,
      });
      expect(d.me).toBeCloseTo(mine * 30 / 34);
      expect(d.peers.find((m) => m.member === "visitor")?.used).toBeNull();
      const row = { ...p.w, ...d, action: "wait" as const, estimated: true, partial: false, budgetWeighted: false,
        normalized: true, tokenReportState: activityReportState(p) };
      const html = renderToStaticMarkup(<UsageGrid windows={[row]} now={now} onSelect={() => {}} />);
      expect(html).not.toMatch(/Separate estimates|Usage attribution unavailable|Recorded activity/);
      expect(html).toContain('class="aq-me"');
      expect(html).toContain('class="aq-p0"');
      for (const legend of [text(html), text(renderToStaticMarkup(view(p)))]) {
        expect(legend).toMatch(/≈?20\.3%/);
        expect(legend).toMatch(/≈?9\.7%/);
      }
      const compatible = distribution({ ...p, w: { ...p.w, total: 50 } });
      expect(compatible).toMatchObject({ me: mine, scale: 1, others: null, separateEstimates: true });
    }
  });
  it("scales the app split once and leaves the original report and counts intact", () => {
    const p = props({
      asOf: now, split: "waiting", total: 30, personalUsed: null, used: null, modelEstimate: true,
      apps: { bb: 12, desktop: 4, hermes: 4, hermesTokens: 212 },
      remoteUsage: { estimate: 4, tokens: 212, unpriced: false, awaitingCalibration: false },
      members: [{ ...me, used: null, independent: 20 }, { ...peer, used: null, independent: 20 }],
    });
    const original = structuredClone(p.w);
    const { d } = panelUsage(p);
    expect(d).toMatchObject({
      scale: 0.75, me: 15, peers: [{ used: 15 }], others: null, hermesEstimate: 3,
      apps: { bb: 9, desktop: 3, hermes: 3, hermesTokens: 212 },
    });
    expect(text(renderToStaticMarkup(view(p)))).toContain("Me ≈12% Hermes ≈3% guest ≈15%");
    expect(p.w).toEqual(original);
  });
  it.each([true, false])("keeps known prices beside unpriced activity in both legends (modeled = %s)", (modeled) => {
    const seat = { ...me, tokens: 4000, used: null, cap: 30 };
    const p = props({
      asOf: now, split: "waiting", total: 50, cap: 40, used: null, personalUsed: null,
      ...(modeled ? { modelEstimate: true, apps: { bb: 10, desktop: 0 } } : { localEstimate: 10 }),
      members: [
        { ...seat, cap: 40 },
        { ...seat, member: "guest", ...(modeled && { independent: 5 }) },
        { ...seat, member: "visitor" },
      ],
    });
    const { d } = panelUsage(p);
    const row = { ...p.w, ...d, action: "wait" as const, estimated: true, partial: false, budgetWeighted: false };
    const detail = text(renderToStaticMarkup(view(p)));
    const compact = text(renderToStaticMarkup(
      <UsageGrid windows={[row]} now={now} onSelect={() => {}} />,
    ));
    expect(compact).not.toMatch(/Recorded activity|Plan by activity|16.7%|Pending/);
    expect(compact).toContain("Me 10%");
    expect(detail).toContain(modeled ? "Me ≈10%" : "Me (local) ≈10%");
    if (modeled) {
      expect(compact).toContain("guest 5%");
      expect(detail).toContain("guest ≈5%");
    }
    expect(d.others).toBeNull();
  });
  it("attributes current personal usage once, ignoring the owner's earlier Hub amount and token shares", () => {
    expect(render()).toBe("Me ≈23% of 50% guest ≈11% of 50% Others ≈33%");
    expect(renderToStaticMarkup(view(props()))).toContain('aria-label="Who used what"');
    const d = distribution(props({ personalUsed: 30, deviceShare: 75 }));
    expect(d).toMatchObject({ me: 30, peers: [{ member: "guest", used: 11 }], others: 26 });
    expect(render({ members: [me, { ...peer, used: 0, tokens: 0 }] })).toContain(
      "guest 0% of 50% Others ≈44%",
    );
  });
  it("does not invent a friend, even with a reserved slot or a delayed own heartbeat", () => {
    const reserved = { ...peer, lastSeen: null, used: null, tokens: 0 };
    expect(render({ members: [reserved, me] })).toBe("Me ≈23% of 50% guest Waiting · cap 50% Others ≈44%");
    expect(render({ shared: false, members: [] })).toBe("Me ≈23% of 50% Others ≈44%");
    expect(render({ members: [reserved, me] })).not.toContain("guest 0%");
    expect(render({ shared: false, members: [] })).not.toContain("guest");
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
      expect(render({ members: [me, missing] })).toContain("Me ≈23% of 50% guest — · cap 50%");
    }
  });
  it("retains a confirmed zero after reset without assuming a missing report is zero", () => {
    const reset = { total: 0, used: null, personalUsed: null, split: "weighted" as const };
    const zero = { ...peer, used: 0, tokens: 0 };
    expect(render({ ...reset, members: [me, zero] })).toContain("guest 0% of 50%");
    for (const pending of [{ ...zero, used: null }, { ...zero, lastSeen: now - 120001 }])
      expect(render({ ...reset, members: [me, pending] })).toContain("guest —");
  });
  it("keeps a local remainder separate from reported, expired or incompatible shares", () => {
    const local: Partial<QuotaWindow> = {
      split: "waiting",
      localEstimate: 15.49,
      total: 31,
      used: null,
      personalUsed: null,
      source: "unknown",
      members: [me, { ...peer, used: null, lastSeen: null }],
    };
    expect(render(local)).toContain("Me (local) ≈15.5% of 50% guest Waiting · cap 50% Others ≈15.5%");
    const { me: mine, others } = distribution(props(local));
    expect(mine! + others!).toBe(31);
    for (const override of [
      { split: "incompatible" as const },
      { stale: true },
      { end: now },
      { total: 12 },
      { members: [me, peer] },
      { asOf: now - 180001 },
    ])
      expect(distribution(props({ ...local, ...override })).others).toBeNull();
  });
  it("marks a partial Mac estimate as uncertain and excludes missing Desktop data", () => {
    const partial = render({ mac: { ...window.mac!, status: "partial", skipped: 5 } });
    expect(partial).toContain("Me ≈23%");
    expect(partial).not.toContain("*");
    expect(renderToStaticMarkup(view(props({ mac: { ...window.mac!, status: "partial" } })))).toContain(
      "Verified Mac activity",
    );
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
      { used: 24 },
    ]) {
      const d = distribution(props(override));
      const validPeer = !(
        "end" in override ||
        "approximateStart" in override ||
        "stale" in override ||
        "asOf" in override ||
        ("total" in override && !override.total)
      );
      expect(d).toMatchObject({ me: null, others: null, peers: [{ used: validPeer ? 11 : null }] });
      expect(render(override)).toContain(validPeer ? "guest ≈11% of 50%" : "guest — · cap 50%");
    }
    expect(distribution(props({ total: 34 })).others).toBe(0);
    expect(distribution(props({ total: 33.99 }))).toMatchObject({
      scale: 33.99 / 34, others: null, separateEstimates: true,
    });
    const conflict = panelUsage(props({
      total: 31, savedSplit: { at: now - 5000, total: 20, shares: [4, 5] },
    }));
    expect(conflict.saved).toBeUndefined();
    expect(conflict.d.scale).toBe(31 / 34);
    expect(conflict.d.note).not.toContain("Separate estimates");
  });
  it("labels a local token budget instead of mixing it with the plan", () => {
    const text = render({ source: "budget", budget: 10000 });
    expect(text).toContain("Me 23% of 50% of my token budget");
    expect(text).not.toContain("Others");
  });
  it("shows the capped estimate used by auto-pause without inventing a remainder", () => {
    const clipped = props({
      weighted: 80,
      estimate: { method: "plan", reliable: false, samples: 0, points: 0, unitsPerPoint: 1 },
    });
    expect(distribution(clipped)).toMatchObject({ me: 23, others: null, peers: [{ used: 11 }] });
    expect(distribution(clipped).note).toContain("capped");
  });
  it("keeps a peer's measured share when this device has recorded nothing", () => {
    const idle = { source: "unknown" as const, tokens: 0, used: 0, personalUsed: 0 };
    expect(distribution(props(idle))).toMatchObject({ me: null, others: null, peers: [{ used: 11 }] });
    expect(distribution(props({ ...idle, incomplete: true })).peers[0].used).toBe(11);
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
          <DashboardView
            data={data}
            detailId={id}
            act={async () => {}}
            openThread={() => {}}
            openSettings={() => {}}
          />,
        ),
      );
    for (const view of [page(), page("week")]) {
      expect(view.match(/Me ≈23% of 50% guest ≈11% of 50% Others ≈33%/g)).toHaveLength(1);
      expect(view).not.toContain("Others ≈7%");
    }
    expect(page("hours")).toContain("Me ≈5% of 50% Others ≈7%");
  });
});

it("can replace a dated zero after new usage, while an unchanged counter keeps the dated reading", () => {
  const savedSplit = { at: now - 900_000, total: 4, shares: [0, 3.5] };
  const waiting = {
    split: "waiting" as const,
    source: "unknown" as const,
    total: 15,
    used: null,
    personalUsed: null,
    savedSplit,
  };
  const members = [
    { ...peer, used: null },
    { ...me, used: null },
  ];
  const current = props({ ...waiting, members });
  const display = panelUsage(current);
  expect(display.saved).toBeUndefined();
  expect(display.d).toMatchObject({ peers: [{ used: null, tokens: 8000 }], others: null });
  expect(text(renderToStaticMarkup(<Distribution {...current} panel={display} />))).toContain(
    "guest — · cap 50%",
  );
  const idle = props({ ...waiting, members: [{ ...members[0], tokens: 0 }, members[1]] });
  expect(panelUsage(idle).saved).toEqual(savedSplit);
  const heartbeat = { ...savedSplit, counts: [members[0].tokens, members[1].tokens] };
  expect(panelUsage(props({ ...waiting, members, savedSplit: heartbeat })).saved).toEqual(heartbeat);
  const increased = { ...heartbeat, counts: [0, members[1].tokens] };
  expect(panelUsage(props({ ...waiting, members, savedSplit: increased })).saved).toBeUndefined();
  const delayed = [members[0], { ...members[1], lastSeen: now - 120001 }];
  const snapshot = props({ ...waiting, members: delayed, savedSplit: increased });
  const result = panelUsage(snapshot);
  expect(result.saved).toEqual(increased);
  expect(result.d.peers[0]).toMatchObject({ used: 0, newActivity: true });
  const legend = text(renderToStaticMarkup(<Distribution {...snapshot} panel={result} />));
  expect(legend).toContain("guest New activity · cap 50%");
  expect(legend).not.toContain("guest 0%");
  const latePeer = panelUsage(props({ ...waiting,
    members: [{ ...members[0], lastSeen: now - 121000 }, members[1]], savedSplit: increased }));
  expect(latePeer.d.peers[0]).toMatchObject({ newActivity: true });
  const unchanged = panelUsage(props({ ...waiting, members: delayed, savedSplit: heartbeat }));
  expect(unchanged.d.peers[0]).not.toHaveProperty("newActivity");
  const live = { ...waiting, members: [members[0], { ...members[1], independent: 2 }] };
  const dated = renderToStaticMarkup(view(props({ ...live, savedSplit: heartbeat })));
  expect(text(dated)).toContain("guest 0%");
  expect(dated).toContain(`title="Saved · ${dateTime(heartbeat.at)}"`);
  for (const prior of [increased, savedSplit])
    expect(render({ ...live, savedSplit: prior })).not.toContain("guest 0%");
});

it("shows Hub model previews across local gaps without inventing an authoritative remainder", () => {
  const w: Partial<QuotaWindow> = {
    incomplete: true,
    split: "waiting",
    total: 37,
    source: "unknown",
    used: null,
    personalUsed: null,
    cap: 15,
    members: [
      { ...me, cap: 15, tokens: 4000, used: null, independent: 7.4, projected: true },
      { ...peer, cap: 85, used: null, independent: 27 },
    ],
  };
  expect(render(w)).toContain("Me ≈7.4% of 15% guest ≈27% of 85%");
  expect(distribution(props(w))).toMatchObject({ me: 7.4, others: null });
  const assumed = { ...w, members: [{ ...w.members![0], assumedAstra: true }, w.members![1]] };
  expect(render(w)).not.toContain("Astra assumed");
  expect(render(assumed)).not.toMatch(/Astra assumed|≈7.4%/);
  expect(distribution(props(assumed))).toMatchObject({ me: null });
  const local = {
    ...assumed,
    localEstimate: 1.5,
    partialLocal: true,
    members: [assumed.members[0], { ...assumed.members[1], lastSeen: now - 121000 }],
  };
  expect(distribution(props(local))).not.toHaveProperty("ownProjected");
  expect(render(local)).toContain("Me ≈1.5%");
  expect(render(local)).not.toContain("Astra assumed");
  expect(render({ ...assumed, stale: true })).not.toContain("Astra assumed");
  const expiredAnchor = { ...w, members: [w.members![0], { ...w.members![1], lastSeen: now - 121000 }] };
  expect(distribution(props(expiredAnchor)).me).toBeNull();
  expect(render(expiredAnchor)).not.toContain("≈7.4%");
  for (const older of [{ stale: true }, { end: now }, { total: 6 }, { asOf: now - 180001 }]) {
    expect(distribution(props({ ...w, ...older })).me).toBeNull();
    expect(render({ ...w, ...older })).not.toContain("≈7.4%");
  }
});

it("shows a partial subtotal ahead of saved usage and leaves the remainder unknown in either view", () => {
  const past = { at: now - 300_000, total: 21, shares: [0, 15] };
  const local = props({
    split: "waiting", total: 42, personalUsed: null, partialLocal: true, localEstimate: 20,
    members: [{ ...peer, used: null, lastSeen: now - 121_000 }, { ...me, used: null }],
    savedSplit: past,
  });
  const current = panelUsage(local);
  expect(current.saved).toBeUndefined();
  expect(current.d).toMatchObject({ me: 20, ownPartialEstimate: true, others: null });
  expect(render(local.w)).toContain("Me ≈20%");

  const guest = props({
    split: "waiting", total: 42, personalUsed: null, modelEstimate: true, apps: { bb: 1.25, desktop: 0 },
    members: [{ ...peer, used: null, independent: 20, partialEstimate: true }, { ...me, used: null }],
    savedSplit: past,
  });
  const result = panelUsage(guest);
  expect(result.saved).toBeUndefined();
  expect(result.d).toMatchObject({ me: 1.25, peers: [{ used: 20 }], others: null, separateEstimates: true });
  expect(render(guest.w)).toContain("guest ≈20%");

  const ownSubtotal = {
    ...guest.w,
    apps: { bb: 15, desktop: 5 },
    members: [
      { ...peer, used: null, lastSeen: null },
      { ...me, used: null, independent: 20, partialEstimate: true },
    ],
  };
  expect(distribution(props(ownSubtotal))).toMatchObject({ me: 20, ownPartialEstimate: true, others: null });
  expect(render(ownSubtotal)).toContain("Me ≈20%");
});

it("rejects an individual over-meter report before normalization in either seat", () => {
  const row = {
    split: "waiting" as const, total: 10, source: "unknown" as const,
    used: null, personalUsed: null,
  };
  for (const own of [true, false]) {
    const members = [
      { ...me, used: null, independent: own ? 24 : 2 },
      { ...peer, used: null, independent: own ? 2 : 24 },
    ];
    const view = distribution(props({ ...row, members }));
    expect(view).toMatchObject({ me: own ? null : 2, peers: [{ used: own ? 2 : null }], others: null });
    expect(view.scale).toBe(1);
  }
});

it("keeps independent prices without claiming a balance or authorizing a mixed-time price", () => {
  const row = {
    split: "waiting" as const,
    total: 40,
    source: "unknown" as const,
    used: null,
    personalUsed: null,
    members: [
      { ...me, used: null },
      { ...peer, used: null, independent: 5 },
    ],
    remoteUsage: { estimate: 1.2, tokens: 20, unpriced: false, awaitingCalibration: false },
  };
  const ready = props(row);
  expect(distribution(ready)).toMatchObject({ me: null, peers: [{ used: 5 }], others: null });
  expect(hermesEstimate(ready)).toEqual(1.2);
  const mismatched = props({ ...row, asOf: now - 179000 });
  expect(distribution(mismatched)).toMatchObject({ me: null, peers: [{ used: null }], others: null });
  expect(hermesEstimate(mismatched)).toBeUndefined();
  const device = { ...row, localEstimate: 2.5 };
  expect(distribution(props(device)).me).toBeCloseTo(3.7);
  expect(distribution(props({ ...device, asOf: now - 179000 })).me).toBe(2.5);
  expect(distribution(props({ ...device, apps: { bb: 1, desktop: 0.3, hermes: 1.2 } })).me).toBe(2.5);
  expect(distribution(props({ ...device, total: 3 })).me).toBeNull();
  const conflict = { ...row, members: [{ ...me, used: null, independent: 38 }, row.members[1]] };
  const normalized = distribution(props(conflict));
  expect(normalized).toMatchObject({ scale: 40 / 43, others: null });
  expect(normalized.me).toBeCloseTo(38 * 40 / 43);
  expect(normalized.peers[0].used).toBeCloseTo(5 * 40 / 43);
  expect(normalized.hermesEstimate).toBeCloseTo(1.2 * 40 / 43);
  const standalone = distribution(props({ ...row, total: 5 }));
  expect(standalone.me).toBeNull();
  expect(standalone.scale).toBeCloseTo(5 / 6.2);
  expect(standalone.hermesEstimate! + standalone.peers[0].used!).toBeCloseTo(5);
  expect(distribution(props({ ...conflict, split: "incompatible" }))).toMatchObject({
    me: null,
    peers: [{ used: null }],
    others: null,
  });
});

it.each([true, false])("invalidates only obsolete saved app zeros (local zero %s)", (localZero) => {
  const apps = { bb: localZero ? 0 : 5, desktop: 0, hermes: localZero ? 5 : 0, hermesTokens: 90 };
  const savedSplit = {
    at: now - 10000, total: 30, shares: [12, 5], counts: [peer.tokens, 4000], apps, hermesZeroConfirmed: true as const,
  };
  const base = {
    split: "waiting" as const, used: null, personalUsed: null, savedSplit,
    members: [{ ...peer, used: null }, { ...me, tokens: 4000, used: null }],
    remoteUsage: { tokens: 90, awaitingCalibration: true, unpriced: false },
  };
  expect(panelUsage(props(base)).saved).toEqual(savedSplit);
  const current = props({ ...base, tokens: localZero ? 4100 : 4000,
    remoteUsage: { ...base.remoteUsage, tokens: localZero ? 90 : 190 } });
  const display = panelUsage(current);
  expect(display.saved).toBeUndefined();
  expect(display.d.me).toBeNull();
  const html = renderToStaticMarkup(<Distribution {...current} panel={display} />);
  const legend = text(html);
  expect(legend).not.toMatch(/(Me|Hermes) 0%/);
  expect(legend).toContain((localZero ? "Hermes" : "Me") + " ≈5%");
  expect(html).toContain(`title="Saved · ${dateTime(savedSplit.at)}"`);
});

it.each([true, false])("retains a fresh self price when peer activity is late (owner %s)", (owner) => {
  const current = owner ? me : peer;
  const other = owner ? peer : me;
  const input = props({
    split: "waiting", total: 50, localEstimate: 3, used: null, personalUsed: null,
    members: [
      { ...current, used: null, independent: 4 },
      { ...other, used: null, lastSeen: now - 121000 },
    ],
  });
  input.hub = { ...hub, member: current.member };
  expect(distribution(input)).toMatchObject({ me: 4, others: null, peers: [{ used: null }] });
  expect(distribution({ ...input, w: { ...input.w, members: [
    input.w.members[0], { ...input.w.members[1], lastSeen: null },
  ] } })).toMatchObject({ me: 3, others: 47 });
  const alone = { ...input.w, members: [
    { ...input.w.members[0], independent: 2, partialEstimate: true },
    { ...input.w.members[1], lastSeen: null, tokens: 0 },
  ] };
  expect(distribution({ ...input, w: alone })).toMatchObject({ me: 3, others: 47 });
  for (const update of [
    { mac: { ...alone.mac!, skipped: 1 } },
    { mac: { ...alone.mac!, status: "partial" as const } },
    { remoteUsage: { tokens: 90, awaitingCalibration: true, unpriced: false } },
    { partialLocal: true },
  ]) {
    expect(distribution({ ...input, w: { ...alone, ...update } })).toMatchObject({
      me: 2, ownPartialEstimate: true, others: null,
    });
  }
});

it("shows both caps on unpriced reports including mirrored roles and normalized or app views", () => {
  for (const [own, other] of [[70, 30], [30, 70]]) {
    const w = { split: "waiting" as const, source: "unknown" as const, personalUsed: null, cap: own,
      members: [{ ...me, used: null, cap: own }, { ...peer, used: null, cap: other }] };
    const card = render(w);
    expect(card).toContain("Me — · cap " + own + "% guest — · cap " + other + "%");
    expect(card).not.toMatch(/Pending|0% of|Waiting · cap/);
    expect(render({ ...w, modelEstimate: true, apps: { bb: 2, desktop: 1, hermes: 1 } }))
      .toContain("guest — · cap " + other + "%");
    const third = { ...peer, member: "third", used: null, independent: 40 };
    expect(render({ ...w, members: [w.members[0], { ...w.members[1], independent: 40 }, third] }))
      .toContain("Me — · cap " + own + "%");
  }
});

it("prefers a fresh price and rejects an expired, obsolete, incompatible or impossible saved estimate", () => {
  const at = now - 300000;
  const current = { ...peer, used: null, lastEstimate: { at, total: 18, used: 1.43, partial: true } };
  const base = { members: [current, { ...me, used: null }], split: "waiting" as const };
  const display = (changes: Partial<QuotaWindow> = {}) => render({ ...base, ...changes });
  expect(display()).toContain("guest ≈1.4%");
  for (const changes of [{ end: now }, { start: at + 1 }, { total: 15 }, { deviceShare: 50 },
    { split: "incompatible" as const }, { inactive: true }])
    expect(display(changes)).not.toContain("≈1.4%");
  expect(display({ members: [{ ...current, independent: 4 }, me] })).toContain("guest ≈4%");
  expect(display({ members: [{ ...current, lastEstimate: { at, total: 18, used: 0 } }, me] })).not.toContain("guest 0%");
  const p = props({ ...base, savedSplit: { at: at - 1, total: 15, shares: [2, 3] } });
  expect(panelUsage(p).saved).toBeUndefined();
  const delayed = renderToStaticMarkup(view(props({ ...base, members: [{ ...current, lastSeen: at }, me] })));
  expect(delayed).toContain("too far apart");
  expect(delayed).toContain("Saved · " + dateTime(at));
});

it("explains a provisional Astra share without pricing the unknown activity", () => {
  const guest = { ...peer, used: null, independent: 14.02, partialEstimate: true,
    models: [{ model: "gpt-6.3-astra", tokens: 7000 }, { model: "unknown", tokens: 1000 }] };
  const p = props({ split: "waiting", total: 25, activityEstimate: { proxy: true, observed: 0 },
    members: [guest, { ...me, used: null, independent: 10.98 }] });
  const html = renderToStaticMarkup(view(p));
  expect(text(html)).toContain("guest ≈14%");
  expect(html).toContain("Provisional share of plan usage based on recorded activity.");
  expect(html).toContain("average Astra cost. Activity with an unknown model was excluded.");
});
