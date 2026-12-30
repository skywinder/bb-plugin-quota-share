import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { Dashboard } from "../types.js";
import { RemoteUsage } from "../ui/Settings.js";

const now = Date.UTC(2027, 2, 8, 15);
const hub = { member: "owner", device: "mac", url: "https://quota.example.test", lastSync: now, error: null };
const data: Dashboard = { hub, now, error: null, paused: [], unassigned: 0, windows: [] };
type RemoteRow = NonNullable<NonNullable<Dashboard["hub"]>["remote"]>[number];
const row: RemoteRow = {
  pool: "shared",
  window: "7d",
  end: now + 60000,
  meter: 40,
  members: [
    { member: "owner", cap: 85, tokens: 3000, used: null, lastSeen: now },
    { member: "peer", cap: 15, tokens: 1000, used: null, lastSeen: now },
  ],
};
const render = (value: RemoteRow) => renderToStaticMarkup(<RemoteUsage rows={[value]} hub={hub} data={data} />);

it("keeps a reported zero distinct from an absent report on a read-only device", () => {
  const zero = { ...row.members[1], used: 0, tokens: 0 };
  const reported = render({ ...row, meter: 0, members: [zero] });
  expect(reported).toContain("0% of plan");
  expect(reported).not.toContain("No report");
  const missing = render({ ...row, meter: 0, members: [{ ...zero, lastSeen: null, used: null }] });
  expect(missing).toContain("No report this period");
  expect(missing).not.toMatch(/0% of plan|Not paired|Offline/);
});

it("reports uncalibrated activity independently of the provider reading", () => {
  const ui = render(row);
  expect(ui).toContain("40% used");
  expect(ui).toContain("75% of recorded activity");
  expect(ui).toContain("25% of recorded activity");
  expect(ui).not.toContain("10% of plan");

  const unavailable = render({ ...row, members: [row.members[1]] });
  expect(unavailable).toContain("Usage split unavailable");
  expect(unavailable).not.toMatch(/recorded activity|—/);

  const incompatible = render({ ...row, split: "incompatible" });
  expect(incompatible).toContain("Plan measurements are incompatible");
  expect(incompatible).toContain("40% used");
  expect(incompatible).not.toMatch(/recorded activity|of plan/);
});

it("clears ended measurements and keeps budget amounts out of remote period names", () => {
  const withEstimate = {
    ...row,
    members: [{ ...row.members[0], used: 28 }, { ...row.members[1], independent: 8 }],
    preview: { member: "peer", used: 10 },
  };
  expect(render(withEstimate)).toContain("≈8% of plan");
  const hidden = render({ ...withEstimate, window: "id-0123456789abcdef" });
  expect(hidden).toContain("Unknown plan or budget");
  expect(hidden).not.toMatch(/40% used|of budget|of plan|of recorded activity/);
  const ended = render({ ...withEstimate, end: now });
  expect(ended).toContain("Ended ");
  expect(ended).toContain("Last report ");
  expect(ended).not.toMatch(/40% used|of plan|of recorded activity/);

  for (const suffix of ["T100000", "W100000-0123456789abcdef"]) {
    const budget = render({ ...withEstimate, window: "7d · " + suffix });
    expect(budget).toContain("7d · Local budget");
    expect(budget).toContain("28% of budget");
    expect(budget).not.toMatch(/100000|40% used|of plan/);
  }
});
