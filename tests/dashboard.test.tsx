// @vitest-environment happy-dom

import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { version } from "../package.json";
import type { History } from "../history.js";
import { hermesLink } from "../ui/Hermes.js";
import { DashboardView } from "../ui/Dashboard.js";
import { UsageGrid } from "../ui/Compact.js";
import { customRules, inviteMessage, poolsFor, quotaAfter, shareable, simplePolicy } from "../ui/Settings.js";
import type { Dashboard, Policy, QuotaWindow, Pause, Session } from "../types.js";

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
  source: "automatic",
  tokens: 10000,
  blocked: false,
  sessions: [session],
  models: [session],
  calibrating: false,
  shared: false,
};
function render(overrides: Partial<Dashboard> = {}, settings = false) {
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
      inviteHermes={async () => {
        throw Error("No invites during render");
      }}
      revokeHermes={async () => {}}
      issueInvite={async () => {
        throw new Error("No invites during render");
      }}
      data={data}
      settings={settings}
      act={async () => {}}
      openThread={() => {}}
      openSettings={() => {}}
    />,
  );
}
const plain = (html: string) =>
  html
    .replace(/<style>.*?<\/style>/gs, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ");
const hub: NonNullable<Dashboard["hub"]> = {
  member: "owner",
  device: "mac",
  url: "https://example.org",
  lastSync: now,
  error: null,
};
const member = { member: "owner", cap: 50, tokens: 10_000, used: 24, models: [], lastSeen: now };
const friend = { ...member, member: "friend", tokens: 20_000, used: 12, cap: 15 };
const pooled: QuotaWindow = {
  ...sample,
  shared: true,
  policy: { ...sample.policy, device: 100, pool: "codex" },
  members: [member, friend],
};
const plan = { pool: "codex", caps: { owner: 50, friend: 15 } };

it("reads history on range and ledger changes, ignoring clock ticks and superseded reads", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  let failLate!: () => void;
  const slow = new Promise<History>((_, reject) => { failLate = () => reject(Error("Old read")); });
  const empty = {
    start: now, end: now, since: now, incomplete: false, tokens: 0, days: [], models: [], sessions: [],
  };
  const read = vi.fn(async (_subscription: string, _period: string): Promise<History> => empty)
    .mockReturnValueOnce(slow);
  const show = (now: number, historyRevision: number) => act(async () => root.render(
    <DashboardView
      detailId="a"
      data={{ now, historyRevision: String(historyRevision), error: null, hub: null, paused: [], unassigned: 0, windows: [sample] }}
      loadHistory={(subscription, period) => read(subscription, period)}
      act={async () => {}}
      openThread={() => {}}
      openSettings={() => {}}
    />,
  ));
  const click = (label: string) => act(async () =>
    Array.from(container.querySelectorAll("button")).find((b) => b.textContent === label)!.click(),
  );
  try {
    await show(now, 1);
    expect(read).not.toHaveBeenCalled();
    await click("History");
    expect(read).toHaveBeenCalledWith("bb", "7d");
    await show(now + 30000, 1);
    expect(read).toHaveBeenCalledTimes(1);
    await show(now + 60000, 2);
    expect(read).toHaveBeenCalledTimes(2);
    await act(async () => failLate());
    expect(container.textContent).toContain("No activity this period");
    expect(container.textContent).not.toContain("Preview earlier steps");
    read.mockRejectedValueOnce(Error("Offline"));
    await click("30 days");
    expect(read).toHaveBeenLastCalledWith("bb", "30d");
    expect(container.textContent).toContain("History unavailable");
    await show(now + 90000, 3);
    expect(container.textContent).toContain("No activity this period");
    await click("Current period");
    await show(now + 120000, 4);
    expect(read).toHaveBeenCalledTimes(4);
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

describe("usage", () => {
  it("shows the full package version including any release candidate number next to Usage", () => {
    expect(plain(render())).toContain("Usage v" + version);
  });

  it("labels the unassigned part of the plan without giving it to a peer with no estimate", () => {
    const apps = { bb: 1.5, desktop: 0.5, hermes: 2.26 };
    const w: QuotaWindow = {
      ...pooled, total: 6, source: "unknown", split: "waiting", used: null, personalUsed: null,
      modelEstimate: true, apps, members: [{ ...member, used: null }, { ...friend, used: null }],
    };
    const page = render({ hub, windows: [w] });
    const top = plain(page).split("Hide")[0];
    expect(top).toContain("Me ≈2% Hermes ≈2.26% friend — · cap 15% Unassigned ≈1.74%");
    expect(top).not.toMatch(/Pending|friend 0%|Others/);
    expect(page).toContain('aria-valuenow="6"');
    expect(page).not.toContain('class="aq-p0" title="friend');
    const compact = {
      ...w, me: 4.26, others: null, action: "wait" as const, estimated: true, partial: true,
      budgetWeighted: false, peers: [{ name: "friend", color: 0, used: null, reported: true }],
    };
    for (const html of [page, renderToStaticMarkup(
      <UsageGrid windows={[compact]} now={now} onSelect={() => {}} />,
    )]) {
      expect(html).toContain('class="aq-source-2" title="Hermes ≈2.26%"');
      expect(html).toContain('class="aq-unknown" style="width:1.74%" title="Unassigned ≈1.74%"');
      expect(html).toContain('class="qs-dot aq-unknown"');
      expect(plain(html).match(/Unassigned ≈?1.74%/g)).toHaveLength(1);
    }
    for (const change of [{ total: null }, { stale: true }, { end: now }, { total: 4.26 }]) {
      const html = render({ hub, windows: [{ ...w, ...change }] });
      expect(html).not.toContain('class="aq-unknown"');
      expect(plain(html)).not.toContain("Unassigned ≈");
    }
  });

  it("withholds an assumed model price from Last reports on legacy Hubs", () => {
    const peer = { ...friend, used: null, independent: 7.4, projected: true, assumedAstra: true };
    const page = render({ hub, windows: [{ ...pooled, members: [member, peer] }] });
    const reports = plain(page).split("Last reports")[1];
    expect(reports).not.toContain("7.4%");
    expect(reports).toContain("friend · quota 15% —");
  });
  it("distinguishes an unknown member total from a measured zero in Last reports", () => {
    const reports = plain(
      render({
        hub,
        windows: [
          {
            ...pooled,
            members: [
              { ...member, used: null, tokens: 0 },
              { ...friend, used: 0, tokens: 0 },
            ],
          },
        ],
      }),
    ).split("Last reports")[1];
    expect(reports).toContain("Me · quota 50% — ·");
    expect(reports).toContain("friend · quota 15% 0% ·");
  });
  it("uses the current bar's personal reading, never the quota, total used or a stale percentage", () => {
    const row = { ...session, portion: 6, weighted: 2 };
    const w = { ...sample, models: [row], sessions: [row] };
    expect(render({ windows: [w] })).toContain("Plan ≈6% · My usage 25%");
    const stale = render({ windows: [{ ...w, stale: true }] });
    expect(stale).toContain("Est. usage");
    expect(stale).not.toContain("(My usage)");
    const budget = render({
      windows: [{ ...w, source: "budget", budget: 100000 }],
    });
    expect(budget).toContain("Budget 6% · My usage 25%");
    expect(budget).not.toContain("Plan ≈6%");
  });

  it("uses verified partial local spend for both the bar and the session share", () => {
    const row = { ...session, portion: 4 };
    const w: QuotaWindow = {
      ...pooled,
      members: [member],
      split: "waiting",
      incomplete: true,
      partialLocal: true,
      personalUsed: null,
      used: null,
      localEstimate: 8,
      models: [row],
      sessions: [row],
    };
    expect(render({ hub, windows: [w] })).toContain("Plan ≈4% · My usage 50%");
    expect(render({ hub, windows: [{ ...w, members: [member, friend] }] })).toContain(
      "Plan ≈4% · My usage 50%",
    );
  });

  it("shows my share, each member and the rest of one plan next to their quotas", () => {
    const html = render({ hub, windows: [pooled] });
    const text = plain(html);
    expect(text).toContain("60%");
    expect(text).toContain("Me ≈24% of 50% friend ≈12% of 15% Others ≈24%");
    expect(html).toContain('class="aq-me" title="Me ≈24%" style="width:24%"');
    expect(html).toContain('class="aq-p0" title="friend ≈12%" style="width:12%"');
    expect(html).toContain('class="aq-rest" style="width:24%"');
    expect(html).toContain("&lt;script&gt;");
    expect(html).not.toContain("<script>");
  });
  it("shows usage against quotas without a pace or exhaustion prediction in Details", () => {
    for (const forecast of [
      { perHour: 4, projected: 120, exhaustion: now + 600000 },
      { perHour: 1, projected: 80, exhaustion: null },
    ]) {
      const legacy = { ...pooled, forecast };
      const page = render({ hub, windows: [legacy] });
      expect(plain(page)).toContain("Me ≈24% of 50% friend ≈12% of 15%");
      expect(page).not.toMatch(/At this pace|plan runs out|by reset/i);
      expect(page).toMatch(/<details[^>]*><summary>Last reports<small> · Resets/);
    }
  });
  it("never offers weights, rates, budgets or a device split", () => {
    for (const settings of [false, true])
      expect(plain(render({ hub, windows: [pooled] }, settings))).not.toMatch(
        /weight|budget|calibrat|device (share|limit)|pool id|threshold/i,
      );
  });
  it("says when one plan has no reading instead of showing zero", () => {
    expect(render({ windows: [] })).toContain("No subscription data");
    expect(render({ windows: [{ ...sample, total: 0 }] })).not.toMatch(/Infinity|NaN/);
    const missing = render({ windows: [{ ...sample, total: null }] });
    expect(missing).toContain("aq-missing");
    expect(missing).not.toContain('role="meter"');
    const stale = render({ windows: [{ ...sample, stale: true }] });
    expect(stale).toContain("Stale");
    expect(stale).not.toContain('role="meter"');
    expect(render({ windows: [{ ...sample, incomplete: true }] })).toContain('aria-label="Usage details"');
  });
  it.each(["unknown", "auto", "default"])(
    "does not invent an Astra label for %s",
    (model) => {
      const row = { ...session, model };
      const w = { ...sample, models: [row], sessions: [row], personalUsed: null, used: null };
      expect(plain(render({ windows: [w] }))).not.toContain("(assumed)");
      expect(row.model).toBe(model);
      expect(render({ windows: [{ ...w, source: "budget" }] })).not.toContain("(assumed)");
      expect(render({ windows: [{ ...w, provider: "other" }] })).not.toContain("(assumed)");
      expect(render({ windows: [sample] })).not.toContain("(assumed)");
    },
  );
  it("offers one override only for queued or confirmed stops", () => {
    const pause = (state: Pause["state"]) =>
      render({ paused: [{ threadId: "abc", title: "A", reason: "Limit", state, count: 1 }] });
    for (const state of ["queued", "stopped"] as const) expect(pause(state)).toContain("Continue once");
    for (const state of ["stopping", "pending", "unconfirmed"] as const)
      expect(pause(state)).not.toContain("Continue once");
  });
  it("filters rows but keeps every subscription reachable in settings", () => {
    const linked = {
      ...sample,
      id: "s",
      subscription: "team",
      provider: "gemini-cli",
      policy: { ...sample.policy, pool: "pair" },
    };
    const windows = [sample, linked, { ...linked, id: "s2", label: "5h" }];
    const display = { sharedOnly: true, hidden: [] };
    const usage = render({ windows, display });
    expect(usage).not.toContain("Codex");
    expect(usage.match(/class="qs-sub"/g)).toHaveLength(1);
    expect(usage).toContain('aria-label="Period · Gemini CLI"');
    const allHidden = { ...display, hidden: ["team"] };
    expect(render({ windows, display: allHidden })).toContain("All subscriptions are hidden");
    const settings = render({ windows, display: allHidden }, true);
    expect(settings.match(/aria-label="Show Gemini CLI"/g)).toHaveLength(1);
    expect(settings).toContain('aria-label="Show Codex"');
  });
  it("draws one bar per account for its most urgent period", () => {
    const second = { ...sample, id: "other", account: "y", subscription: "other-account", total: 45 };
    const page = render({
      windows: [sample, { ...sample, id: "urgent", label: "Fast 5h", total: 91, warning: true }, second],
    });
    // The linked period stays selected, the other account picks its own.
    expect(page.match(/role="meter"/g)).toHaveLength(2);
    expect(page).toContain('aria-label="Codex · x · 7d · Plan used"');
    expect(page).toContain('aria-label="Codex · y · 7d · Plan used"');
    const plainPage = renderToStaticMarkup(
      <DashboardView
        data={{
          now,
          hub: null,
          error: null,
          paused: [],
          unassigned: 0,
          windows: [sample, { ...sample, id: "urgent", label: "Fast 5h", total: 91, warning: true }],
        }}
        act={async () => {}}
        openThread={() => {}}
        openSettings={() => {}}
      />,
    );
    expect(plainPage).toContain('aria-valuenow="91"');
    expect(plainPage).not.toContain('aria-valuenow="60"');
  });
});

describe("quota settings", () => {
  it("keeps a single settings shortcut in Usage and the controls on the plugin page", () => {
    const usage = render({ hub });
    expect(plain(usage)).toContain("Settings");
    expect(usage).not.toContain('aria-label="Quotas"');
    expect(usage).not.toContain("Disconnect");
    const settings = render({ hub }, true);
    expect(settings).toContain('class="aqs qs-settings"');
    expect(settings).toContain('aria-label="Quotas"');
    expect(settings).not.toContain('class="line qs-toolbar"');
    expect(settings).not.toContain('class="qs-sub"');
  });

  it("shows one refresh button by the clock and keeps reading notes with their periods", () => {
    const first = { ...sample, partialLocal: true };
    const second = { ...first, id: "b", subscription: "plan-b", asOf: now - 60000 };
    const page = render({ windows: [first, second] });
    const [header, ...plans] = page.split('class="qs-sub"');
    expect(header).toMatch(/Last checked[^]*aria-label="Refresh"/);
    expect(page.match(/aria-label="Refresh"/g)).toHaveLength(1);
    expect(plans).toHaveLength(2);
    for (const plan of plans) {
      const heading = plain(plan.split('role="meter"')[0]);
      expect(heading).toContain("Local estimate");
      expect(plan).not.toContain("Updating…");
    }
    expect(plain(plans[0])).not.toContain("Checked ");
    expect(plain(plans[1])).toContain("Checked ");
  });

  it("keeps the Hub and account controls with their respective sections", () => {
    const page = render({ hub: { ...hub, catalogV1: true, quotas: [plan] }, windows: [pooled] }, true);
    const connection = page.split('aria-label="Hub connection"')[1].split("</section>")[0];
    const quotas = page.split('aria-label="Quotas"')[1].split("</section>")[0];
    const friends = page.split('aria-label="Friends"')[1].split("</section>")[0];
    expect(connection).toContain("Disconnect");
    expect(friends).not.toContain("Disconnect");
    expect(quotas).toContain("Add subscription");
    expect(quotas).toMatch(/role="switch"[^>]+aria-label="Show Codex"/);
    expect(plain(quotas)).toContain("Subscription Allocation Share At quota Show");
    expect(page.indexOf('aria-label="Quotas"')).toBeLessThan(page.indexOf('aria-label="Friends"'));
  });

  it("edits one local number per subscription", () => {
    const html = render({ windows: [sample, { ...sample, id: "b", label: "5h" }] }, true);
    expect(html.match(/type="number"/g)).toHaveLength(1);
    expect(html).toMatch(/<input type="number"[^>]*value="50"/);
    expect(html).toMatch(/<input type="checkbox" disabled=""\/><span class="qs-inline-label">Share/);
    expect(html).not.toContain(">Save<");
  });
  it("lets the designated owner set both quotas and shows them read-only to others", () => {
    const owner = render({ hub: { ...hub, quotas: [plan] }, windows: [pooled] }, true);
    expect(owner.match(/type="number"/g)).toHaveLength(2);
    expect(plain(owner)).toContain("My quota % friend %");
    const other = render({ hub, windows: [pooled] }, true);
    expect(other).not.toContain('type="number"');
    expect(plain(other)).toContain("My quota 50% set on Hub");
    const waiting = render({ hub, windows: [{ ...pooled, shared: false }] }, true);
    expect(plain(waiting)).toContain("until it syncs");
    expect(plain(waiting)).toContain("Some periods haven’t synced");
  });
  it("tells when a saved quota has not reached the open period", () => {
    const quotas = [{ pool: "codex", caps: { owner: 70, friend: 30 } }];
    const html = render({ hub: { ...hub, quotas }, windows: [pooled] }, true);
    expect(plain(html)).toMatch(/7d until Dec 1.* · Me 50%, friend 15%/);
    const applied = render({ hub: { ...hub, quotas: [plan] }, windows: [pooled] }, true);
    expect(plain(applied)).not.toMatch(/until Dec/);
    // Only the second window or only the friend may lag behind.
    const late = { ...pooled, id: "w2", label: "5h", members: [member, { ...friend, cap: 50 }] };
    const both = render({ hub: { ...hub, quotas: [plan] }, windows: [pooled, late] }, true);
    expect(plain(both)).toMatch(/5h until Dec 1.* · Me 50%, friend 50%/);
  });
  it("names hidden saved rules and clears them only on request", () => {
    const custom: Policy = {
      ...sample.policy,
      device: 80,
      budget: 3000,
      weights: { input: 1, output: 5, cacheRead: 0.125, cacheWrite: 1.25 },
      action: "reject",
      autoPause: "always",
      warnAt: 95,
      includeDesktop: true,
      pool: "codex",
      shareDesktop: true,
    };
    expect(customRules(custom)).toEqual([
      "token budget",
      "model weights",
      "device share 80%",
      "rejects messages at the quota",
      "pauses on rough estimates",
      "warns at 95%",
    ]);
    const simple = simplePolicy(custom);
    expect(customRules(simple)).toEqual([]);
    expect(simple).toMatchObject({
      pool: "codex",
      personal: 50,
      enabled: true,
      autoPause: "observed",
      includeDesktop: true,
      shareDesktop: true,
    });
    const html = plain(render({ windows: [{ ...sample, policy: { ...custom, pool: "" } }] }, true));
    expect(html).toContain("Rules");
    expect(html).not.toMatch(/Custom rules still apply|Use simple quota|token budget/);
    expect(plain(render({ windows: [{ ...sample, policy: simple }], hub }, true))).not.toContain("Rules");
  });
});

describe("quota behaviour", () => {
  const checkbox = (html: string, label: string) =>
    html
      .replace(/<\/?span(?: class="qs-inline-label")?>/g, "")
      .match(new RegExp('<input type="checkbox"([^>]*)>' + label))?.[1] ?? "missing";
  it("shows the real pause mode", () => {
    const view = (policy: Partial<Policy>) =>
      render({ windows: [{ ...sample, policy: { ...sample.policy, ...policy } }] }, true);
    expect(checkbox(view({}), "Pause at quota")).toContain("checked");
    expect(checkbox(view({ action: "notify" }), "Pause at quota")).not.toMatch(/checked|missing/);
    expect(checkbox(view({ action: "reject" }), "Reject at quota")).toContain("checked");
    expect(simplePolicy({ ...sample.policy, action: "notify" }).enabled).toBe(false);
  });
  it("says when a rough estimate would not pause", () => {
    const rough = {
      ...sample,
      source: "automatic" as const,
      estimate: { method: "plan" as const, samples: 0, points: 0, reliable: false },
    };
    expect(render({ windows: [rough] }, true)).toContain("Pause anyway");
    const always = { ...rough, policy: { ...rough.policy, autoPause: "always" as const } };
    const html = render({ windows: [always] }, true);
    expect(html).not.toContain("Pause anyway");
    expect(html).toContain("pauses on rough estimates");
  });
  it("never promises a pause when the saved rule rejects", () => {
    const rough = {
      ...sample,
      source: "automatic" as const,
      estimate: { method: "plan" as const, samples: 0, points: 0, reliable: false },
      policy: { ...sample.policy, action: "reject" as const },
    };
    const html = render({ windows: [rough] }, true);
    expect(html).toContain("Reject anyway");
    expect(html).not.toMatch(/Pause a/);
  });
  it("accepts an existing zero share and shows different periods read-only", () => {
    const quotas = [{ pool: "codex", caps: { owner: 0, friend: 100 } }];
    const zero = render({ hub: { ...hub, quotas }, windows: [pooled] }, true);
    expect(zero).toMatch(/<input type="number"[^>]*min="0"[^>]*value="0"/);
    const late = { ...pooled, id: "w2", label: "5h", cap: 70 };
    expect(plain(render({ hub, windows: [pooled, late] }, true))).toContain(
      "My quota 7d 50%, 5h 70% set on Hub",
    );
  });
  it("lists manual calibration and cancels it in any period", () => {
    const windows = [
      { ...sample, source: "calibrated" as const },
      { ...sample, id: "b", label: "5h", calibrating: true },
    ];
    const html = render({ windows }, true);
    expect(html).toContain("Manual calibration in progress · 5h");
    expect(html).toContain("manual calibration");
  });
  it("asks for a pool only when the Hub cannot match one", () => {
    expect(render({ hub, windows: [pooled] }, true)).not.toContain("Hub pool");
    expect(render({ hub, windows: [{ ...pooled, shared: false, members: [] }] }, true)).toContain("Hub pool");
    expect(
      render({ hub: { ...hub, lastSync: null }, windows: [{ ...pooled, shared: false }] }, true),
    ).not.toContain("Hub pool");
  });
  it("separates a remainder nobody can attribute", () => {
    const html = render({
      hub,
      windows: [{ ...pooled, members: [member, { ...friend, used: null, tokens: 0 }] }],
    });
    expect(html).toContain('class="aq-unknown"');
    expect(html).not.toContain('class="aq-rest"');
  });
});

describe("invitations", () => {
  const seat = { member: "friend", device: "bb", pendingUntil: null, paired: false };
  it("offers them only for Hub-authorized seats", () => {
    expect(render({ hub }, true)).not.toContain(">Invite<");
    const people = [{ member: "friend", name: "friend", color: 0 }];
    const invited = { ...hub, people, inviteTargets: [seat] };
    expect(render({ hub: invited })).not.toContain(">Invite<");
    const active = render({ hub: invited }, true);
    expect(active).toContain(">Invite</button>");
    expect(active).toContain('title="friend · bb"');
    const paired = render({ hub: { ...hub, people, inviteTargets: [{ ...seat, paired: true }] } }, true);
    expect(paired).toContain(">Reinvite</button>");
    expect(paired).toContain("Disconnect");
  });
  it("lets anyone name people but only the Hub's administrator add or remove them", () => {
    const people = [
      { member: "friend", name: "Аня", color: 0 },
      { member: "second", name: "Bo", color: 1 },
    ];
    const guest = render({ hub: { ...hub, people }, windows: [pooled] }, true);
    expect(guest).toContain('aria-label="Rename Аня"');
    expect(guest).toContain('aria-label="Rename Bo"');
    expect(guest).not.toMatch(/aria-label="Remove |>Add person</);
    const quotas = [{ pool: "codex", caps: { owner: 70, friend: 20, second: 10 } }];
    const seats = ["friend", "second"].map((member) => ({ ...seat, member }));
    const editor = render({ hub: { ...hub, people, quotas }, windows: [pooled] }, true);
    expect(editor).toMatch(/Bo<span class="qs-percent"><input/);
    expect(editor).not.toMatch(/aria-label="Remove |>Add person</);
    const admin = render(
      { hub: { ...hub, admin: true, people, quotas, inviteTargets: seats }, windows: [pooled] },
      true,
    );
    expect(admin.match(/>Invite</g)).toHaveLength(2);
    expect(admin).toContain('aria-label="Remove Bo"');
    expect(admin).toContain(">Add person<");
    // The quota fields use the same names.
    expect(admin).toMatch(/Bo<span class="qs-percent"><input[^>]*value="10"/);
    const usage = plain(render({ hub: { ...hub, people }, windows: [pooled] }));
    expect(usage).toContain("Аня");
    expect(usage).not.toContain("friend");
  });
  it("takes a new quota from the free share first, then from mine", () => {
    expect(quotaAfter({ owner: 70, friend: 20 }, "owner", 10)).toBe(70);
    expect(quotaAfter({ owner: 70, friend: 20 }, "owner", 25)).toBe(55);
    expect(quotaAfter({ owner: 85, friend: 15 }, "owner", 10.5)).toBe(74.5);
  });
  it("shows one masked field to someone who has a link", () => {
    const html = render({}, true);
    expect(html).toContain('type="password"');
    expect(html).toContain("Invite link or code");
    expect(html).not.toContain("Disconnect");
    expect(render({ hub }, true)).not.toContain('type="password"');
  });
  it("puts only pools the invited person has a quota in into the link", () => {
    const claude = {
      ...pooled,
      id: "c",
      subscription: "claude",
      provider: "claude-code",
      policy: { ...pooled.policy, pool: "claude-code" },
      members: [member],
    };
    const data = { now, error: null, hub, paused: [], unassigned: 0, windows: [pooled, claude, sample] };
    expect(poolsFor(data, "friend")).toEqual({
      pools: { codex: "codex" },
      missing: ["claude-code"],
    });
    const quotas = [plan, { pool: "claude-code", caps: { owner: 50, friend: 50 } }];
    expect(poolsFor({ ...data, hub: { ...hub, quotas } }, "friend")).toEqual({
      pools: { codex: "codex", "claude-code": "claude-code" },
      missing: [],
    });
    // Two pools of one provider cannot be told apart by the recipient.
    const second = { ...pooled, id: "p2", policy: { ...pooled.policy, pool: "codex-2" } };
    expect(poolsFor({ ...data, windows: [pooled, second] }, "friend")).toEqual({
      pools: {},
      missing: ["codex"],
    });
    const text = inviteMessage("https://example.org/#invite=x");
    expect(text.endsWith("https://example.org/#invite=x")).toBe(true);
  });
  it("matches local subscriptions only when there is a single unshared candidate", () => {
    const base = { now, error: null, hub: null, paused: [], unassigned: 0 };
    const pools = { codex: "codex" };
    const both = [sample, { ...sample, id: "b", label: "5h" }];
    expect(shareable({ ...base, windows: both }, pools).map((w) => w.subscription)).toEqual(["bb"]);
    expect(shareable({ ...base, windows: [pooled] }, pools)).toEqual([]);
    expect(
      shareable({ ...base, windows: [sample, { ...sample, id: "z", subscription: "second" }] }, pools),
    ).toEqual([]);
    expect(shareable({ ...base, windows: [sample] }, { gemini: "gemini" })).toEqual([]);
    expect(
      shareable({ ...base, windows: [sample, { ...sample, subscription: "old", inactive: true }] }, pools),
    ).toEqual([sample]);
    expect(
      shareable(
        {
          ...base,
          windows: [
            sample,
            { ...pooled, subscription: "old", inactive: true, policy: { ...pooled.policy, pool: "codex" } },
          ],
        },
        pools,
      ),
    ).toEqual([]);
  });
});

it("shows remote usage, a visible endpoint and a sharing remedy even with no local provider", () => {
  const view = {
    ...hub,
    people: [{ member: "friend", name: "Sky", color: 0 }],
    roster: [{ pool: "codex", members: [member, friend] }],
    remote: [{ pool: "codex", window: "7d", end: now + 1000, members: [friend] }],
  };
  const page = plain(render({ hub: view, windows: [] }));
  expect(page).toContain("example.org Online");
  expect(page).not.toContain("Check Hub");
  expect(page).toContain("View only");
  expect(page).toContain("Sky · quota 15%");
  expect(page).toContain("≈12%");
  expect(page).not.toContain("20,000 tokens");
  expect(page).not.toContain("No subscription data");
  expect(plain(render({ hub: view, windows: [] }, true))).toContain("Sky Online");
  const offline = { ...view, reachable: false, checkedAt: now, error: "DNS lookup failed" };
  expect(plain(render({ hub: offline }, true))).toContain("Unavailable");
  expect(plain(render({ hub: offline }, true))).not.toContain("Sky Online");
  expect(plain(render({ hub: view, now: now + 125000, windows: [] }))).not.toContain("20,000 tokens");
});

it("keeps Friends and usage reports separate when another device has sent no usage", () => {
  const silent = { ...friend, used: null, lastSeen: null, tokens: 0 };
  const base = {
    ...hub,
    people: [{ member: "friend", name: "Sky", color: 0 }],
    roster: [{ pool: "codex", members: [member, silent] }],
  };
  const friends = (view: NonNullable<Dashboard["hub"]>) =>
    plain(render({ hub: view, windows: [] }, true).split('aria-label="Friends"')[1].split("</section>")[0]);
  expect(friends(base)).toContain("Sky Presence unavailable · No usage received");
  expect(friends(base)).not.toMatch(/Not paired|Offline|0%/);
  const target = { member: "friend", device: "bb", paired: true, pendingUntil: null };
  expect(friends({ ...base, inviteTargets: [target] })).toContain("Sky Paired · waiting for device");
  expect(friends({ ...base, inviteTargets: [{ ...target, paired: false }] })).toContain("Not connected");

  const online = { ...base, roster: [{ pool: "codex", members: [member, friend] }] };
  expect(friends(online)).toContain("Sky Online · No usage received");
  expect(friends(online)).not.toContain("Check Share");
  expect(friends({ ...online, reachable: false })).toContain("Sky Last seen");
  const idle = { ...friend, issue: "idle" as const };
  expect(friends({ ...base, roster: [{ pool: "codex", members: [idle] }] })).toContain(
    "Sky Online · Waiting for the first request.",
  );
  const details = plain(render({ hub: online, windows: [{ ...pooled, members: [member, silent] }] }));
  expect(details).toContain("No report this period · Online");
  const remote = (connected: NonNullable<Dashboard["hub"]>) =>
    plain(
      render({
        hub: { ...connected, remote: [{ pool: "codex", end: now + 1000, window: "7d", members: [silent] }] },
        windows: [],
      }),
    );
  expect(remote(online)).toContain("No report this period · Online");
  expect(remote(base)).not.toMatch(/No report this period · (Online|Offline)|0% of plan/);
  const elsewhere = { ...base, roster: [...base.roster, { pool: "other", members: [friend] }] };
  expect(friends(elsewhere)).toContain("Sky Online");
  expect(remote(elsewhere)).not.toContain("No report this period · Online");
  expect(remote({ ...base, roster: [{ ...base.roster[0], pendingFor: "friend" }] })).toContain(
    "No report this period · Awaiting pairing",
  );
});

it("expires a remote model preview if either participant stops reporting", () => {
  const remote = (a = now, b = now, assumedAstra = false) =>
    plain(
      render({
        windows: [],
        hub: {
          ...hub,
          roster: [{ pool: "codex", publisher: "owner", members: [member, friend] }],
          remote: [
            {
              pool: "codex",
              window: "7d",
              end: now + 60000,
              meter: 36,
              members: [
                { ...member, used: null, lastSeen: a, independent: 25 },
                { ...friend, used: null, lastSeen: b, independent: 7.4, projected: true, assumedAstra },
              ],
            },
          ],
        },
      }),
    );
  expect(remote()).toContain("≈7.4%");
  expect(remote(now, now, true)).not.toMatch(/Astra assumed|≈7.4%/);
  for (const page of [remote(now - 121000), remote(now, now - 121000)]) {
    expect(page).not.toContain("≈7.4%");
    expect(page).not.toContain("Astra assumed");
    expect(page).not.toMatch(/20,000 tokens|20K tok/);
  }
});

it("distinguishes a saved key, accepted credentials, view-only uploads and rejections", () => {
  expect(render({ keyStored: true }, true)).toContain("No Hub connected");
  const online = {
    ...hub,
    lastSync: now,
    weightedV1: true,
    keyStatus: "accepted" as const,
    receipt: { accepted: 0, excluded: 0, expired: 0, outdated: 0 },
  };
  const guest = plain(render({ hub: online, keyStored: true }, true));
  expect(guest).toContain("Key accepted");
  expect(plain(render({ hub: { ...online, keyStatus: undefined }, keyStored: true }, true))).toContain(
    "Device key stored · Key unverified",
  );
  expect(guest).toContain("View only");
  expect(guest).toContain("Share upload status with members");
  const refused = plain(
    render({ keyStored: true, hub: { ...online, keyStatus: "rejected", error: "Rejected" } }, true),
  );
  expect(refused).toContain("Key rejected");
  expect(refused).not.toContain("Key accepted");
});

it("requires a pool choice when an invitation has no mapping and more than one pool is free", () => {
  const roster = ["codex", "custom"].map((pool) => ({ pool, members: [member, friend] }));
  const screen = (pools: Record<string, string>) => plain(render({ hub: { ...hub, roster, pools } }, true));
  expect(screen({})).toContain("Choose Share and a pool under Quotas");
  expect(screen({})).not.toContain("Share Codex · codex");
  expect(screen({ codex: "custom" })).toContain("Share Codex · custom");
});

it("keeps shared and unshared subscriptions out of the connection summary", () => {
  const roster = ["codex", "claude-code", "antigravity-plus"].map((pool) => ({
    pool,
    members: [member, friend],
  }));
  const page = render(
    {
      hub: {
        ...hub,
        lastSync: now,
        roster,
        quotas: [plan],
        receipt: { accepted: 4, excluded: 0, expired: 0, outdated: 0 },
      },
      windows: [pooled, { ...sample, id: "other", subscription: "other", provider: "claude-code" }],
    },
    true,
  );
  const top = page.split('aria-label="Hub connection"')[1].split("</section>")[0];
  expect(plain(top)).toContain("4 records accepted");
  expect(top).not.toMatch(/codex|claude-code|antigravity-plus|Share off|Share on/i);
  expect(page).not.toContain("Pool · codex");
  expect(page).toContain(">Codex</strong>");
  expect(page).toContain(">Claude Code</strong>");
});

it("lets a guest rename both people and choose a shared account without administrator controls", () => {
  const data = {
    hub: {
      ...hub,
      catalogV1: true,
      selfName: "Alex",
      contacts: ["friend"],
      people: [{ member: "friend", name: "Sky", color: 0 }],
      roster: [
        {
          pool: "shared",
          provider: "codex",
          publisher: "friend",
          email: "friend@example.org",
          members: [member, friend],
        },
      ],
    },
    emails: { bb: "local@example.org" },
  };
  const page = render(data, true);
  expect(page).toContain("Rename Sky");
  expect(page).toContain("Rename Alex");
  expect(page).not.toMatch(/Remove Sky|Reinvite|Add person|aria-label="Refresh"/);
  expect(plain(page)).toContain("Sky · Codex · friend@example.org");
  expect(plain(page)).toContain("local@example.org");
  expect(plain(page)).toContain("Add subscription");
  const usage = render({ ...data, windows: [pooled] });
  expect(plain(usage)).toContain("Alex ≈24% of 50% Sky ≈12% of 15%");
  expect(usage).not.toContain("friend@example.org");
});

it("keeps a dated complete split when a new reading has no breakdown, then clears it on reset", () => {
  const waiting: QuotaWindow = {
    ...pooled,
    split: "waiting",
    source: "unknown",
    total: 62,
    used: null,
    personalUsed: null,
    members: pooled.members.map((m) => ({ ...m, used: null })),
    savedSplit: { at: now - 5000, total: 60, shares: [24, 12] },
  };
  const page = render({ hub, windows: [waiting] });
  expect(plain(page)).toContain("Me ≈24% of 50% friend ≈12% of 15% Others ≈24%");
  expect(page).toContain('title="Saved · ');
  expect(page).not.toContain("Last reading");
  expect(plain(page)).not.toContain("Plan now");
  expect(page).toContain('aria-label="Refresh"');
  expect(page).toContain('aria-valuenow="62"');
  expect(page).toContain('class="aq-rest" style="width:24%"');
  expect(page).toContain('class="aq-unknown" style="width:2%"');
  expect(plain(page)).toContain("Others ≈24% Unassigned ≈2%");
  // Prefer a current local estimate until a new shared breakdown is ready.
  // Keep the dated split if the local estimate is no longer valid.
  const local = {
    ...waiting,
    localEstimate: 8,
    partialLocal: true,
    members: [member, { ...friend, lastSeen: null, used: null }],
  };
  const fresh = render({ hub, windows: [local] });
  expect(plain(fresh)).toContain("Me ≈8% of 50% friend ≈12%");
  expect(plain(fresh)).toContain("Waiting · cap 15%");
  expect(plain(fresh)).not.toContain("Others ≈54%");
  expect(fresh).not.toContain("Plan now");
  expect(render({ hub, windows: [{ ...local, stale: true }] })).toContain('title="Saved · ');
  for (const row of [
    { ...waiting, end: now },
    { ...waiting, total: 50 },
  ]) {
    expect(render({ hub, windows: [row] })).not.toContain('title="Saved · ');
  }
  const current = render({ hub, windows: [{ ...pooled, savedSplit: waiting.savedSplit }] });
  expect(current).not.toContain('title="Saved · ');
  expect(current).not.toContain('class="qs-reading"');
});

it("shows independent Hermes instances and opens Hermes management only on supported Hubs", () => {
  const usage = {
    requests: 1,
    input: 100,
    output: 30,
    cacheRead: 20,
    cacheWrite: 5,
    reasoning: 10,
  };
  const connected = {
    ...hub,
    admin: true,
    hermes: [
      {
        id: "hermes",
        name: "Home Hermes",
        pendingUntil: null,
        lastSeen: now,
        revoked: false,
        week: usage,
        month: usage,
        models: [{ ...usage, provider: "openrouter", model: "claude" }],
        moreModels: false,
      },
    ],
  };
  const dashboard = plain(render({ hub: connected, windows: [] }));
  expect(dashboard).toContain("Home Hermes");
  expect(dashboard).not.toContain("155 tokens");
  expect(dashboard).toContain("openrouter · claude");
  expect(dashboard).toContain("Share of activity");
  expect(dashboard).toContain("100%");
  expect(dashboard).not.toMatch(/100 uncached input|5 reasoning within output/);
  expect(dashboard).not.toContain("No subscription data");
  expect(dashboard).toContain("Home Hermes · Online · Active in last 7 days");
  const idle = {
    ...connected.hermes[0],
    week: { requests: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0 },
  };
  for (const settings of [false, true]) {
    const show = (lastSeen: number | null, reachable = true) =>
      plain(
        render({ hub: { ...connected, reachable, hermes: [{ ...idle, lastSeen }] }, windows: [] }, settings),
      );
    expect(show(now)).toContain("Online · No usage in 7 days");
    expect(show(null)).toContain("Paired · waiting for agent");
    expect(show(now - 120001)).toContain("Offline · Last seen");
    expect(show(now, false)).not.toMatch(/Online · No usage|Offline · Last seen/);
  }
  const history = plain(render({ hub: { ...connected, hermes: [idle] }, windows: [] }));
  expect(history).toContain("1 measured request in 30 days");
  const invite = { ...idle, lastSeen: null, pendingUntil: now + 10000 };
  const pending = { ...connected, hermes: [invite] };
  expect(plain(render({ hub: pending }, true))).toContain("Home Hermes Invite pending");
  expect(plain(render({ hub: pending }))).not.toContain("Home Hermes");
  expect(plain(render({ hub: { ...connected, hermes: [{ ...idle, revoked: true }] } }))).toContain(
    "Disconnected · usage retained",
  );
  const linked = {
    ...connected,
    reportsEnabled: true,
    hermesQuota: { id: "hermes", subscription: pooled.subscription, pool: "codex" },
  };
  const window = {
    ...pooled,
    provider: "codex",
    apps: { bb: 20, desktop: 3, hermes: 1 },
    policy: { ...pooled.policy, shareDesktop: true, shareCalibrated: true },
  };
  const usagePanel = render({ hub: linked, windows: [window] });
  expect(plain(usagePanel)).toContain("BB ≈20% App / CLI ≈3% Hermes ≈1%");
  expect(plain(usagePanel).match(/Home Hermes/g)).toHaveLength(1);
  expect(plain(usagePanel)).not.toContain("Hermes usage");
  const settings = render({ hub: linked, windows: [window] }, true);
  expect(settings).toContain('aria-label="Include Home Hermes in my quota"');
  expect(plain(settings)).toContain("≈1%");
  expect(plain(settings)).toContain("Online");
  const rescanned = {
    ...window,
    apps: undefined,
    split: "waiting" as const,
    localEstimate: 2.5,
    remoteUsage: { estimate: 0.123, tokens: 10, awaitingCalibration: false, unpriced: false },
  };
  expect(plain(render({ hub: linked, windows: [rescanned] }, true))).toContain("≈0.12% of plan");
  expect(plain(render({ hub: linked, windows: [{ ...rescanned, stale: true }] }, true))).not.toContain(
    "≈0.12% of plan",
  );
  const paired = { ...linked, hermes: [{ ...linked.hermes[0], lastSeen: null }] };
  expect(plain(render({ hub: paired, windows: [window] }, true))).toContain("Paired · waiting for agent");
  const offline = { ...linked, hermes: [{ ...linked.hermes[0], lastSeen: now - 121000 }] };
  expect(plain(render({ hub: offline, windows: [window] }, true))).toContain("Offline · Last seen");
  const empty = {
    ...window,
    apps: { bb: 20, desktop: 4 },
    remoteUsage: { tokens: 0, unpriced: false, awaitingCalibration: false },
  };
  for (const hub of [paired, offline]) {
    const data = { hub, windows: [empty] };
    expect(plain(render(data, true))).toContain("Waiting for estimate");
    expect(plain(render(data))).toContain("Hermes —");
  }
  const zero = { ...empty, apps: { ...empty.apps, hermes: 0 } };
  expect(plain(render({ hub: linked, windows: [zero] }, true))).toContain("0% of plan");
  const revoked = { ...linked, hermes: [{ ...linked.hermes[0], revoked: true }] };
  expect(plain(render({ hub: revoked, windows: [window] }, true))).toContain("Remove from quota");
  const noRate = { ...window, remoteUsage: { tokens: 100, awaitingCalibration: true, unpriced: false } };
  for (const settings of [false, true])
    expect(plain(render({ hub: linked, windows: [noRate] }, settings))).toContain(
      "Waiting for local Codex calibration",
    );
  expect(render({ hub: connected }, true)).toContain("Create invite");
  expect(render({ hub }, true)).not.toContain('aria-label="Connect Hermes"');
});

it("only points to Shared with me when an incoming subscription is available", () => {
  const page = (publisher: string) =>
    plain(
      render(
        {
          hub: {
            ...hub,
            catalogV1: true,
            roster: [{ pool: "shared", publisher, provider: "codex", members: [member, friend] }],
          },
          windows: [sample],
        },
        true,
      ),
    );
  expect(page("owner")).toContain("Enable Share under Quotas");
  expect(page("owner")).not.toContain("Choose your account under Shared with me");
  expect(page("friend")).toContain("Choose your account under Shared with me");
});

it("shows the invite before roster refresh and hides it on redemption or expiry", () => {
  const pending = { lastSync: now - 50, name: "New", expiresAt: now + 1000, code: "J".repeat(43) };
  const before = { ...hub, lastSync: pending.lastSync, hermes: [] };
  expect(hermesLink(before, pending, now)).toContain("#hermes=" + pending.code);
  expect(hermesLink({ ...before, lastSync: now }, pending, now)).toBe("");
  expect(hermesLink(before, pending, now + 1000)).toBe("");
});

it("shows current Mac totals when a live local reading replaces a saved app split", () => {
  const w: QuotaWindow = {
    ...pooled,
    members: [member, { ...friend, lastSeen: null, used: null }],
    split: "waiting",
    source: "unknown",
    personalUsed: null,
    used: null,
    partialLocal: true,
    localEstimate: 8,
    mac: {
      checkedAt: now,
      status: "ready",
      bbTokens: 8000,
      desktopTokens: 2000,
      bbUsed: null,
      desktopUsed: null,
      matchedTokens: 0,
      beforeInstall: 0,
      reviewTokens: 0,
      skipped: 0,
      duplicates: 0,
    },
    savedSplit: { at: now - 5000, total: 55, shares: [24, 12], apps: { bb: 18, desktop: 6 } },
  };
  expect(render({ hub, windows: [w] })).toContain('aria-label="Usage by app"');
  expect(render({ hub, windows: [{ ...w, stale: true }] })).not.toContain('aria-label="Usage by app"');
});

it("normalizes projected prices once and keeps them independent of token counts", () => {
  const w: QuotaWindow = {
    ...pooled,
    deviceShare: 100,
    split: "waiting",
    total: 40,
    source: "unknown",
    personalUsed: null,
    tokens: 60000,
    members: [
      { ...member, used: null, independent: 36 },
      { ...friend, used: null, independent: 15, tokens: 30000, projected: true },
    ],
    remoteUsage: { tokens: 10000, unpriced: false, awaitingCalibration: true },
  };
  const view = { ...hub, roster: [{ pool: "codex", publisher: "owner", members: [] }] };
  const page = render({ hub: view, windows: [w] });
  expect(page).toContain('aria-valuenow="40"');
  expect(page).toContain('class="aq-me" title="Me ≈28.2%"');
  expect(page).toContain('class="aq-p0" title="friend ≈11.8%"');
  expect(plain(page)).toContain("Me ≈28.2% Hermes — friend ≈11.8%");
  expect(plain(page)).not.toMatch(/≈24%|≈4%|≈12%|Others|Separate estimates|Recorded activity|Plan estimates/);
  const aged = (ms: number) =>
    render({
      hub: view,
      windows: [
        {
          ...w,
          start: now - 300000,
          members: [w.members[0], { ...w.members[1], lastSeen: now - ms }],
        },
      ],
    });
  expect(aged(120000)).not.toContain("Reports delayed");
  expect(aged(120001)).toContain("Reports delayed");
  expect(aged(120001)).not.toContain('class="aq-p0"');
  expect(aged(300001)).not.toContain('class="aq-p0"');
  expect(aged(-1)).not.toContain('class="aq-p0"');
  const advanced = { ...w, asOf: now - 2000, sessions: [{ ...session, last: now - 1000 }] };
  expect(render({ hub: view, windows: [advanced] })).toContain('class="aq-p0" title="friend ≈11.8%"');
  for (const change of [{ stale: true }, { end: now }, { source: "budget" as const }])
    expect(render({ hub: view, windows: [{ ...w, ...change }] })).not.toContain("Recorded activity");
});

it("keeps calibrated percentages when the independent estimates conflict, counting Hermes once", () => {
  const w: QuotaWindow = {
    ...pooled,
    split: "waiting",
    incomplete: true,
    gapCount: 3,
    personalUsed: null,
    used: null,
    source: "unknown",
    members: [
      { ...member, used: null, independent: 45 },
      { ...friend, used: null, independent: 25 },
    ],
    remoteUsage: { tokens: 17345678, unpriced: false, awaitingCalibration: false, estimate: 1.2 },
  };
  const page = render({
    hub: { ...hub, people: [{ member: "friend", name: "Alex", color: 0 }] },
    windows: [w],
    unassigned: 1001,
  });
  expect(plain(page)).toContain("Me ≈37.5% Hermes ≈1% Alex ≈21.4%");
  expect(page).not.toContain("17,345,678 tokens");
  expect(page).not.toMatch(/20,000 tokens|20K tok/);
  expect(plain(page)).not.toContain("Recorded activity");
  const pending = plain(
    render({
      hub,
      windows: [
        {
          ...w,
          incomplete: false,
          members: [
            { ...member, used: null },
            { ...friend, used: null },
          ],
        },
      ],
    }),
  );
  expect(pending).toContain("Hermes ≈1.2%");
  expect(pending).not.toContain("Recorded activity");
  expect(pending).not.toContain("Separate estimates");
  expect(page).toContain('aria-label="Usage details"');
  expect(plain(page)).not.toContain("3 BB records with gaps");
  expect(plain(page)).toContain("Unassigned activity");
  expect(page).toContain('class="aq-p0" title="Alex ≈21.4%"');
  expect(page).toContain('aria-valuetext="60%"');
  expect(plain(render({ hub, windows: [{ ...w, end: now }] }))).not.toContain("≈1.2%");
  const old = plain(
    render({
      hub,
      windows: [
        { ...w, members: [member, { ...friend, used: null, independent: 25, lastSeen: now - 180000 }] },
      ],
    }),
  );
  expect(old.split("Last reports")[0]).not.toContain("≈25%");
});

it("keeps an older agent price off a fully assigned meter and available on hover", () => {
  const w: QuotaWindow = {
    ...pooled, split: "waiting", total: 40, personalUsed: null, used: null,
    remoteUsage: { tokens: 100, unpriced: false, awaitingCalibration: true },
    members: [{ ...member, used: null, independent: 36 }, { ...friend, used: null, independent: 12 }],
    savedSplit: { at: now - 5000, total: 20, shares: [12, 8], apps: { bb: 11, desktop: 0, hermes: 1 } },
  };
  const page = render({ hub, windows: [w] });
  expect(plain(page)).toContain("Me ≈30% Hermes friend ≈10%");
  expect(plain(page)).not.toContain("≈1%");
  expect(page).toMatch(/title="Saved · [^"]+ · ≈1%"/);
});

it("applies one display scale to sessions, apps, peer amounts and the meter", () => {
  const row = { ...session, portion: 36 };
  const w: QuotaWindow = {
    ...pooled, modelEstimate: true, split: "waiting", total: 40, personalUsed: null, used: null,
    apps: { bb: 36, desktop: 0 }, sessions: [row], models: [row],
    members: [{ ...member, used: null, independent: 36 }, { ...friend, used: null, independent: 12 }],
  };
  const page = render({ hub, windows: [w] });
  expect(page).toContain('aria-valuenow="40"');
  expect(page).toContain('title="Me ≈30%" style="width:30%"');
  expect(page).toContain('title="friend ≈10%" style="width:10%"');
  expect(page).toContain('aria-label="Plan ≈30% · My usage 100%"');
  expect(plain(page)).not.toMatch(/≈36%|≈12%|120%/);
  expect(row.portion).toBe(36);
});

it("leads with additive plan percentages and keeps the shared personal quota in Details", () => {
  const row = { ...session, portion: 18.5 };
  const w: QuotaWindow = {
    ...pooled,
    source: "unknown",
    split: "waiting",
    modelEstimate: true,
    used: null,
    personalUsed: null,
    apps: { bb: 17, desktop: 1.5, hermes: 1.25 },
    total: 24,
    models: [row],
    sessions: [row],
    remoteUsage: { estimate: 1.25, tokens: 1100, unpriced: false, awaitingCalibration: false },
    members: [
      { ...member, used: null },
      { ...friend, used: null, tokens: 1500, independent: 2.775, models: [{ model: row.model, tokens: 1500 }] },
    ],
  };
  const view = plain(
    render({
      hub: { ...hub, selfName: "Sky", people: [{ member: "friend", name: "Alex", color: 0 }] },
      windows: [w],
    }),
  );
  const top = view.split("Hide")[0];
  expect(top).toContain("Sky ≈18.5% Hermes ≈1.25% Alex ≈2.78% Others ≈1.48%");
  expect(top).not.toMatch(/19.75%/i);
  expect(top).not.toContain("10K tokens");
  expect(view).toContain("Sky + Hermes · ≈19.75% of 50%");
  expect(view).toContain("Local model estimates");
  expect(view).toContain("Plan (My usage)");
  const delayed = plain(
    render({
      hub,
      windows: [
        {
          ...w,
          start: now - 300000,
          members: [w.members[0], { ...w.members[1], lastSeen: now - 120001 }],
        },
      ],
    }),
  );
  expect(delayed).toContain("Waiting for matching usage reports · Reports delayed");
});

it("retains the dated app split while marking new activity in the main and Details legends", () => {
  const w: QuotaWindow = {
    ...pooled,
    split: "waiting",
    source: "unknown",
    total: 15,
    used: null,
    personalUsed: null,
    start: now - 600000,
    members: [
      { ...member, used: null },
      { ...friend, used: null },
      { ...friend, member: "late", used: null, lastSeen: now - 121000 },
    ],
    savedSplit: {
      at: now - 200000,
      total: 10,
      shares: [6, 0, 3],
      counts: [10000, 0, 20000],
      apps: { bb: 2, desktop: 1, hermes: 3 },
    },
  };
  const page = render({ hub, windows: [w] });
  expect(page).toContain('title="Saved · ');
  expect(page).not.toContain("Last reading");
  expect(page).toContain('aria-valuenow="15"');
  expect(plain(page).match(/friend New activity/g)).toHaveLength(2);
  expect(plain(page)).not.toContain("friend 0%");
  expect(page).toContain('class="aq-unknown" style="width:5%"');
});

it("preserves only fresh independent prices without turning the rest into a price", () => {
  const w: QuotaWindow = {
    ...pooled,
    split: "waiting",
    source: "unknown",
    total: 40,
    used: null,
    personalUsed: null,
    start: now - 300000,
    deviceShare: 100,
    tokens: 60000,
    sessions: [{ ...session, last: now - 180000 }],
    members: [
      { ...member, used: null },
      { ...friend, tokens: 30000, used: null, independent: 5 },
    ],
  };
  const top = (asOf: number) => plain(render({ hub, windows: [{ ...w, asOf }] })).split("Hide")[0];
  expect(top(now)).not.toMatch(/Recorded activity|66.7%|33.3%/);
  expect(top(now)).toContain("friend ≈5% of 15%");
  expect(top(now)).not.toMatch(/≈13.33%|≈26.67%|Others/);
  expect(top(now - 179000)).not.toContain("Recorded activity");
  expect(top(now - 1)).not.toContain("Recorded activity");
  expect(top(now - 179000)).not.toContain("≈5%");
  expect(top(now - 179000)).toContain("friend — · cap 15%");
});
